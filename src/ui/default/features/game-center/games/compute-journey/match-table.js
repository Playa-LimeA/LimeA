import { commitChoice } from './assembly.js';
import { roleColors } from './role-colors.ts';
import { createWorkshop } from './workshop.js';
import { createFeedback } from './table-feedback.js';
import { mountTableChat } from './table-chat.js';
import { computerChoice, standings } from './card-match.js';
import { openTrip, loadSlot } from './journey-save.js';
import { cards, fee, power } from './card-ledger.js';

export function matchTable({
  $,
  board,
  dialog,
  open,
  book,
  present,
  img,
  route,
  move,
  sync,
  buildSite,
  near,
  notice,
  overview,
  manage,
  trip,
  home,
  sound,
  soundEnabled,
  signal,
  gameRequest,
  media,
}) {
  const journalTrip = openTrip(route, trip);
  const { game, record } = journalTrip;
  let auto = record.auto,
    speed = record.pace,
    delay = 450,
    driving = journalTrip.driving;
  const rounds = game.limit;
  const feedback = createFeedback({ board, dialog, open, img, sound, signal });
  const workshop = createWorkshop({ dialog, open, img, sound, signal, buildSite });
  let change;
  let dealtTurn = -1;
  const companions = mountTableChat({
    board,
    game,
    record,
    signal,
    gameRequest,
    checkpoint,
    media,
    message: () => {
      if (speed === 1) sound('message');
    },
  });
  const menuButton = $('head');
  menuButton.title = '打开旅行手账 · 保存或返回封面 (Esc)';
  menuButton.querySelector('strong').textContent = '旅行手账';
  menuButton.onclick = () => menu();
  const saveWarning = globalThis.document.createElement('div');
  saveWarning.id = 'saveWarning';
  saveWarning.setAttribute('role', 'alert');
  saveWarning.hidden = true;
  saveWarning.textContent = '无法自动存档，请检查本机存储';
  board.append(saveWarning);
  function checkpoint() {
    record.auto = auto;
    record.pace = speed;
    saveWarning.hidden = journalTrip.save();
    return saveWarning.hidden;
  }
  function ready() {
    checkpoint();
    syncBoard();
    near();
    hud();
    if (game.result) results();
    else if (game.pending) resolve(game.pending, true);
    else
      notice(
        record.commands.length
          ? '已续上第 ' + game.round + ' 轮'
          : auto
            ? '全员托管 · 可随时接管'
            : '你先行动 · 选「推理」可指定步数',
        2300,
      );
  }
  function closeMenu() {
    if (!driving && game.pending && game.pending.kind !== 'move') resolve(game.pending, true);
    else dialog.close();
  }
  function menu(message = '', overwrite = 0) {
    if (!message && !overwrite) sound('page');
    const slots = [1, 2, 3]
      .map((i) => {
        const slot = loadSlot(route, i);
        const label =
          slot && slot.record
            ? slot.record.names[0] + ' · ' + (slot.finished ? '已完赛' : '第 ' + slot.round + ' 轮')
            : slot?.error || '空白';
        return (
          '<button class="ct-button" data-save="' +
          i +
          '">手动 0' +
          i +
          '<small>' +
          label +
          '</small></button>'
        );
      })
      .join('');
    const body = overwrite
      ? '<h3>覆盖手动存档 0' +
        overwrite +
        '？</h3><footer><button class="ct-button" id="cancelSave">取消</button><button class="ct-button ct-primary" id="overwriteSave">确认覆盖</button></footer>'
      : '<h3>' +
        game.players[0].name +
        ' 娘 · 第 ' +
        game.round +
        ' / ' +
        rounds +
        ' 轮</h3><p role="status">' +
        (message ||
          (saveWarning.hidden
            ? '已自动保存。选择下方档位可以另外留一份。'
            : '自动保存失败，请检查本机存储。')) +
        '</p><div class="mt-slots">' +
        slots +
        '</div><footer><button class="ct-button" title="与游戏中心共用" id="gameSound"></button><button class="ct-button" id="gamePack">管理游戏包</button><button class="ct-button" id="tripHome">保存并返回封面</button><button class="ct-button ct-primary" id="backToTrip">继续对局</button></footer>';
    open(
      book('旅行手账' + img('card-library'), '<div class="mt-menu">' + body + '</div>'),
      'ct-pages',
    );
    dialog.querySelector('.ct-close').onclick = closeMenu;
    function write(i) {
      const ok = journalTrip.save(i);
      sound(ok ? 'ready' : 'loss');
      menu(ok ? '已写入手动存档 0' + i : '写入失败，请检查本机存储。');
    }
    if (overwrite) {
      $('cancelSave').onclick = () => menu();
      $('overwriteSave').onclick = () => write(overwrite);
      return;
    }
    for (const button of dialog.querySelectorAll('[data-save]'))
      button.onclick = () => {
        const i = Number(button.dataset.save);
        if (loadSlot(route, i)) menu('', i);
        else write(i);
      };
    const mute = $('gameSound');
    function soundLabel(on) {
      mute.textContent = on ? '音效开' : '音效关';
      mute.setAttribute('aria-pressed', String(on));
    }
    soundLabel(soundEnabled());
    mute.onclick = () => soundLabel(soundEnabled(true));
    $('backToTrip').onclick = closeMenu;
    $('gamePack').onclick = () => {
      closeMenu();
      manage();
    };
    $('tripHome').onclick = () => {
      if (!checkpoint()) {
        menu('保存失败，尚未离开对局。请检查本机存储。');
        return;
      }
      sound('close');
      home();
    };
  }
  const ledger = $('ledger'),
    roll = $('roll'),
    reason = $('reason'),
    watch = $('visit');
  const colors = game.players.map((player) => roleColors(player.name).ink);
  const playerTitle = (p) => p.name + (p === game.players[0] ? ' · 我' : '');
  const num = (n) => n.toLocaleString('en-US');
  const quick = globalThis.document.createElement('button');
  quick.id = 'pace';
  quick.title = '电脑行动速度，快进将略过动画';
  $('cardMoves').append(quick);
  const summary = globalThis.document.createElement('div');
  summary.id = 'turnNews';
  summary.hidden = true;
  summary.setAttribute('role', 'status');
  board.append(summary);
  board.classList.add('match');
  ledger.title = '查看四人排名、设备和逐轮记录';
  function syncBoard() {
    sync({ players: game.players, lots: game.lots, active: game.result ? 0 : game.index });
  }
  function hud() {
    const done = !!game?.result;
    ledger.hidden = !game;
    watch.hidden = quick.hidden = reason.hidden = !game || done;
    roll.disabled = !!game && !done && (!!game.pending || game.index !== 0 || auto);
    reason.disabled = roll.disabled;
    ledger.disabled = !!game?.pending;

    const human = game.contexts.get(game.players[0]);
    watch.innerHTML = img(auto ? 'icon-pause' : 'icon-go') + (auto ? '接管' : '托管');
    watch.setAttribute('aria-pressed', auto);
    quick.textContent = speed === 12 ? '快进' : speed + '×';
    roll.lastElementChild.textContent = done
      ? '查看结算'
      : roll.disabled
        ? game.state.me.name + ' 行动'
        : human.limited
          ? '恢复额度'
          : human.effects.has('C47-08')
            ? '等待解封'
            : '抽 Token';
    ledger.dataset.turns = game.history.length;
    ledger.innerHTML =
      `<header>${img('card-library')}第 ${game.round} / ${rounds} 轮<small>算力 · 余额</small></header>` +
      game.players
        .map(
          (p, i) =>
            `<div data-player="${p.name}" class="${i === game.index && !done ? 'mt-acting' : ''}" style="--seat:${colors[i]}">${img(p.name)}<b>${playerTitle(p)}</b><strong>${power(game.state, p)}</strong><small>${num(p.t)} T</small></div>`,
        )
        .join('');
  }
  function results() {
    const winners = game.result.filter((r) => r.rank === 1);
    const win = winners.map((p) => p.name + ' 娘').join('、');
    open(
      `<section class="ct-book mt-results"><header>${img('match-cup')}<div><small>硅谷街区\u3000/\u3000${rounds} 轮完赛</small><h2 id="ct-title">${win}${winners.length === 1 ? ' 获胜' : ' 共享胜利'}</h2></div></header>
  <div class="mt-ranking">${game.result.map((r) => `<div data-rank="${r.rank}" style="--seat:${colors[r.seat]}"><b>${r.rank}</b>${img(r.name)}<span>${playerTitle(game.players[r.seat])}<small>${r.nodes} 座节点\u3000·\u3000${r.gear.join(' / ') || '未装机'}</small></span><span>${num(r.power)}<small>常驻算力</small></span><span>${num(r.t)} T<small>剩余额度</small></span></div>`).join('')}</div>
  <div class="mt-tally">共 ${game.history.length} 次行动\u3000·\u3000抽卡 ${game.history.filter((a) => a.card).length} 次\u3000·\u3000建造与升级 ${game.history.reduce((n, a) => n + a.builds, 0)} 次\u3000·\u3000装机 ${game.history.filter((a) => a.install).length} 次</div>
  <footer><button class="ct-button" id="matchBoard">查看地图</button><button class="ct-button" id="matchHistory">对局战报</button><button class="ct-button ct-primary" id="playAgain">再来一局</button></footer></section>`,
      'ct-pages',
    );
    $('matchBoard').onclick = () => {
      dialog.close();
      overview();
    };
    $('matchHistory').onclick = journal;
    $('playAgain').onclick = reset;
  }
  function journal() {
    sound('page');
    if (!game || game.pending) return;
    const rows = standings(game.state, game.players);
    const body = rows
      .map((r) => {
        const s = game.contexts.get(game.players[r.seat]);
        const effects = [...s.effects.values()].map(
          (e) =>
            cards.get(e.id).title + ' · ' + (e.label || (e.ttl ? e.ttl + ' 回合' : e.left + ' 次')),
        );
        if (s.limited) effects.push('限流');
        for (const a of s.deferred) effects.push('第 ' + a.turn + ' 回合 +' + a.amount + ' T');
        return `<div>${img(r.name)}<span>${playerTitle(s.me)}\u3000·\u3000${r.power} 算力\u3000·\u3000${num(r.t)} T<small>${r.nodes} 座节点 · ${r.gear.join(' / ') || '未装机'}</small><small>${effects.join('，') || '暂无持续效果'}</small></span></div>`;
      })
      .join('');
    open(
      book(
        '对局战报' + img('card-library'),
        `<div class="mt-records">${body}</div>
  <h3>第 ${game.round} / ${rounds} 轮\u3000·\u3000已完成 ${game.history.length} 次行动</h3>
  <div class="mt-history">${
    game.history
      .slice()
      .reverse()
      .map(
        (a) =>
          `<p data-turn="${a.turn}" data-name="${a.name}"><b>第 ${a.turn} 轮\u3000${a.name}\u3000·\u3000${a.place}\u3000·\u3000${a.power} 算力 / ${a.t} T</b><br>${a.lines.join('\u3000·\u3000')}</p>`,
      )
      .join('') || '还没有行动记录'
  }</div>`,
      ),
      'ct-pages',
    );
    dialog.querySelector('.ct-close').onclick = () => (game.result ? results() : dialog.close());
  }
  function showLast() {
    const a = game.history.at(-1);
    const action = a.install
      ? '装入「' + a.install + '」'
      : a.card
        ? '抽到「' + a.card + '」'
        : a.lines.at(-1);
    summary.innerHTML =
      img(a.name) +
      '<span><b>' +
      a.name +
      ' · ' +
      a.place +
      '</b><small>' +
      action +
      '</small></span>';
    summary.hidden = false;
  }
  function answer(index) {
    const result = commitChoice(journalTrip, index);
    change = result.change;
    return result.next;
  }
  function resolve(event, restoring = false, resumed = false) {
    if (!restoring && !resumed) checkpoint();
    while (event || change) {
      if (change) {
        const plan = change;
        change = null;
        if (workshop.enabled(driving, speed)) {
          syncBoard();
          hud();
          notice('');
          if (workshop.play(plan, driving, speed, () => resolve(event, false, true))) return;
        } else if (!driving) sound('ready');
        if (!event) break;
      }
      if (event.kind === 'move' && !(driving && speed === 12)) {
        dialog.close();
        syncBoard();
        near();
        hud();
        move({ ...event, cpu: driving, rate: driving ? speed : 1 });
        return;
      }
      if (!driving) {
        syncBoard();
        if ((event.hand || event.card) && dealtTurn !== game.history.length) {
          dealtTurn = game.history.length;
          if (!restoring) {
            feedback.deal(event, game.state.me.name, () => {
              if (game.pending === event) resolve(event, false, true);
            });
            return;
          }
        }
        hud();
        // A receipt immediately after assembly already has a completion cue.
        // A revealed card is sounded once, independently of later options.
        if (!restoring && event.kind === 'receipt' && !game.state.installed && !game.state.built) {
          sound(event.delta < 0 ? 'loss' : event.delta > 0 ? 'tokens' : 'tap');
        } else if (!restoring && resumed && event.kind !== 'receipt') {
          sound(event.card?.type === '负面' ? 'loss' : 'bonus');
        } else if (!restoring && ['mode', 'steps', 'boost'].includes(event.purpose)) sound('pick');
        present(event, game.state, (i) => {
          if (game?.pending !== event) return;
          const choice = event.options?.[i];
          if (event.purpose === 'gear' && choice?.value >= 0 && !choice.disabled) {
            // Keep the offer pending until the player seats the card. Save/load
            // therefore needs no new command for picking up or returning a card.
            const { me } = game.state;
            const slot = choice.value;
            workshop.prepare(
              { name: me.name, card: event.card, slot, previous: me.gear[slot] },
              (accepted) => {
                if (game.pending !== event || signal.aborted) return;
                if (accepted) resolve(answer(i));
                else resolve(event, true);
              },
            );
            return;
          }
          resolve(answer(i));
        });
        const save = globalThis.document.createElement('button');
        save.className = 'ct-button mt-save';
        save.id = 'promptSave';
        save.innerHTML = img('card-saved') + '存档';
        save.onclick = () => menu();
        dialog.append(save);
        return;
      }
      if (companions?.begin(event)) {
        syncBoard();
        hud();
        return;
      }
      event = answer(computerChoice({ ...game.state, random: Math.random }, event));
      checkpoint();
    }
    dialog.close();
    syncBoard();
    hud();
    showLast();
    const last = game.history.at(-1);
    if (last.transfer && (!driving || speed !== 12)) {
      notice('');
      feedback.showFee(last, driving ? speed : 1, game.players[0].name);
    }
    companions?.completed();
    companions?.refresh();
    if (game.result) {
      sound(game.result.some((r) => r.seat === 0 && r.rank === 1) ? 'power' : 'close');
      results();
      return;
    }
    delay =
      speed === 12 ? 90 : (last.install || last.builds ? 500 : last.card ? 1500 : 960) / speed;
    if (!game.index && !auto) {
      near();
      sound('turn');
      notice('第 ' + game.round + ' 轮 · 轮到你了', 2000);
    }
  }
  function play(cpu, choose) {
    driving = cpu;
    notice('');
    resolve(journalTrip.start(cpu, choose));
  }
  function start(cmd = {}) {
    if (dialog.open) return;
    if (game.result) {
      results();
      return;
    }
    if (auto || game.index !== 0 || game.pending) return;
    near();
    play(false, !!cmd.choose);
  }
  function tick(dt) {
    if (workshop.tick(dt)) return;
    companions?.pump();
    if (companions && game.pending && !board.querySelector('dialog[open]') && $('detail').hidden) {
      const result = companions.take();
      if (result) {
        const { action, event } = result;
        let next = answer(
          action ? action.index : computerChoice({ ...game.state, random: Math.random }, event),
        );
        if (
          action?.step !== undefined &&
          next?.purpose === 'steps' &&
          next.options[action.step] &&
          !next.options[action.step].disabled
        ) {
          next = answer(action.step);
        }
        resolve(next);
        return;
      }
    }
    if (
      !game ||
      game.result ||
      game.pending ||
      (!game.index && !auto) ||
      board.querySelector('dialog[open]') ||
      !$('detail').hidden
    )
      return;
    // At low frame rates fast-forward may consume a few seats per frame.
    // Stop immediately at the next human prompt, animation or end of match.
    while (dt >= delay) {
      dt -= delay;
      play(true, true);
      if (speed !== 12 || game.result || game.pending || (!game.index && !auto)) return;
    }
    delay -= dt;
  }
  function arrive() {
    if (game?.pending?.kind === 'move') resolve(answer());
  }
  function reset() {
    home(!!game.result);
  }
  function escape() {
    if (workshop.skip() || feedback.skip()) return;
    if (dialog.querySelector('.mt-menu')) {
      closeMenu();
      return;
    }
    if (game.pending?.kind === 'receipt') resolve(answer());
    else if (!game.pending) dialog.close();
  }
  function detail(t, content) {
    if (t.company) return;
    const lot = game?.lots.find((a) => a.id === t.id);
    content.querySelector('.row').remove();
    content.querySelector('p').textContent = lot?.owner
      ? lot.owner.name + ' 娘 · ' + lot.level + ' 级节点，调用费 ' + fee[lot.level] + ' T。'
      : '未归属 · 停靠时可花 600 T 建造计算机房。';
  }
  dialog.oncancel = (e) => e.preventDefault();
  watch.onclick = () => {
    auto = !auto;
    checkpoint();
    sound('pick');
    hud();
    notice(auto ? '已托管 · 四人自动行动' : '已接管 · 下次轮到你时手动行动', 1850);
  };
  quick.onclick = () => {
    speed = speed === 1 ? 3 : speed === 3 ? 12 : 1;
    delay = Math.min(delay, 220);
    checkpoint();
    sound('key');
    hud();
    if (speed === 12) overview();
  };
  reason.onclick = () => start({ choose: true });
  ledger.onclick = journal;
  $('guide').querySelector('h2').textContent = '旅行手账 · 四人算力赛';
  const pages = $('guide').querySelectorAll('p');
  pages[0].textContent =
    '每轮你先行动，三名电脑依次行动。第 ' +
    rounds +
    ' 轮后比较常驻算力，再比剩余 T。行动自动存档，点左上角旅行手账或按 Esc 可手动保存。';
  pages[3].textContent =
    '每次行动先收产出。按 R 抽普通签，思考消耗 100 T 二选一，深度思考消耗 500 T 指定步数。停靠空地可花 600 T 建站，升级花 900 / 1,200 T。建站后格面印上业主头像。停在对手节点会显示实付与实收调用费。';
  if (companions)
    pages[0].textContent +=
      ' 模型按座位依次行动。桌聊仅带最近六句。可点「这次代打」跳过等待或「本局转电脑」停止后续请求。';
  pages[4].textContent =
    '停在公司点卡背抽牌，按 Esc 可直接翻开。主场三选一，客场默认一张。硬件厂商可装机两张。拖卡到插槽，亮起后松手，也可点「一键插入」。插入前按 Esc 返回报价。常驻算力为 200 加节点和设备产出。点击排名查看战报，托管后可随时接管，倍速按钮可快进。';
  $('reset').textContent = '返回手账封面';
  return { ready, menu, start, reset, arrive, detail, escape, tick };
}
