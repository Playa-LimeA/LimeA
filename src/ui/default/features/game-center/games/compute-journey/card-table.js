import { matchTable } from './match-table.js';
import { createCardRun } from './card-run.js';
import { companies, cards, sign, power, owns, fee } from './card-ledger.js';

const tones = { 增益: 'mint', 负面: 'rose', 取舍: 'lilac', 装机: 'lemon' };
const marks = {
  'C58-05': 'rice',
  'C43-08': 'thunder',
  'C70-06': 'web-permission',
  'C47-08': 'password',
  'C58-02': 'saved',
  'C58-03': 'search-chat',
  'C58-04': 'tools',
  'C58-07': 'schedule',
  'C58-08': 'dice',
  'C47-01': 'tools',
  'C47-03': 'checked-paper',
  'C70-02': 'tools',
  'C10-03': 'clapperboard',
  'C26-01': 'iced-coffee',
};
function prop(c) {
  if (marks[c.id]) return marks[c.id];
  if (c.effect.includes('判定签')) return 'dice';
  const i = Number(c.id.slice(-2)) - 1;
  return [
    'checked-paper',
    'memory-scope',
    'saved',
    'shooting-star',
    'iced-coffee',
    'task-failed',
    'flame',
    'schedule',
    'branch-chat',
    'about',
  ][i];
}

export function createCardTable({
  $,
  board,
  media,
  route,
  move,
  sync,
  buildSite,
  near,
  notice,
  restart,
  match,
  trip,
  home,
  sound,
  soundEnabled,
  signal,
  gameRequest,
  overview,
  manage,
}) {
  let run;
  const img = (key, cls = '') => '<img alt="" class="' + cls + '" src="' + media[key] + '">';
  const fmt = (n) => n.toLocaleString('en-US');
  const owner = (g) => img(g.avatar || g.key + '-mark');
  const hq = (g) => img(g.key + '-mark', 'ct-brand');
  const dialog = globalThis.document.createElement('dialog');
  dialog.id = 'cardTable';
  dialog.setAttribute('aria-labelledby', 'ct-title');
  dialog.tabIndex = -1;
  board.append(dialog);
  const tray = globalThis.document.createElement('div');
  tray.id = 'cardMoves';
  $('dock').append(tray);
  tray.innerHTML =
    '<button id="reason">' +
    img('card-memory-scope') +
    '推理</button><button id="visit">' +
    img('card-about') +
    '直达抽卡</button>';
  tray.insertBefore($('roll'), $('visit'));
  const ledger = globalThis.document.createElement('button');
  ledger.id = 'ledger';
  ledger.className = 'panel';
  ledger.title = '查看装备、效果和回合记录，或更换角色';
  board.append(ledger);
  const book = (title, body) =>
    '<section class="ct-book"><header><h2 id="ct-title">' +
    title +
    '</h2><button class="ct-close" aria-label="关闭">' +
    img('icon-close') +
    '</button></header>' +
    body +
    '</section>';
  function open(html, view) {
    dialog.className = view;
    dialog.innerHTML = html;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    dialog.focus({ preventScroll: true });
    const x = dialog.querySelector('.ct-close');
    if (x) x.onclick = () => dialog.close();
  }
  function update() {
    const s = run.state,
      p = s.me;
    ledger.innerHTML =
      img(p.name) +
      '<span><small>' +
      p.name +
      ' · ' +
      s.turn +
      ' 回合</small><strong>' +
      fmt(p.t) +
      ' T</strong><small>产出 +' +
      power(s) +
      ' / 回合</small></span>' +
      img('card-library', 'ct-log') +
      (s.limited || s.effects.size
        ? '<b>' + (s.limited ? '限流' : s.effects.size + ' 项效果') + '</b>'
        : '');
    for (const b of [...tray.children, ledger]) b.disabled = !!run.pending;
    if (!run.pending)
      $('roll').lastElementChild.textContent = s.limited
        ? '恢复额度'
        : s.effects.has('C47-08')
          ? '等待解封'
          : '抽 Token';
  }
  function entries(groups) {
    return groups
      .map(
        (g) =>
          '<button data-company="' +
          g.key +
          '">' +
          owner(g) +
          '<span>' +
          g.name +
          '<small>' +
          (g.hw
            ? '装机与事件'
            : g.avatar === run.state.me.name
              ? '主场 · 三选一'
              : '客场 · 抽一张') +
          '</small></span></button>',
      )
      .join('');
  }
  function locations(roles = false) {
    if (run.pending) return;
    const groups = [...companies.values()];
    open(
      book(
        (roles ? '选择新角色' : '直达公司') + img(roles ? 'card-shooting-star' : 'card-about'),
        '<p>' +
          (roles
            ? '点击角色重新开局，当前进度将清空。'
            : '快速试玩 · 直达占用一次行动，照常结算产出和状态，不领起点补给。') +
          '</p><div class="ct-companies">' +
          entries(roles ? groups.filter((g) => !g.hw) : groups) +
          '</div>',
      ),
      'ct-pages',
    );
    for (const el of dialog.querySelectorAll('[data-company]')) {
      const g = companies.get(el.dataset.company);
      if (g.avatar === run.state.me.name) el.className = 'ct-home';
      el.onclick = () => {
        dialog.close();
        if (roles) {
          restart(g.avatar);
          return;
        }
        start({ company: g.key });
      };
    }
  }
  function journal() {
    if (run.pending) return;
    const s = run.state;
    const gear = [0, 1]
      .map((i) => {
        const c = s.me.gear[i];
        return (
          '<div>' +
          (c
            ? img('card-gpu-' + c.company) + c.title + ' · +' + c.output
            : img('card-tools') + '空槽位 ' + (i + 1)) +
          '</div>'
        );
      })
      .join('');
    const list = [...s.effects.values()].map((e) => {
      const c = cards.get(e.id);
      return (
        '<p><strong>' +
        c.title +
        '</strong>　' +
        (e.label ||
          (e.ttl ? '剩 ' + e.ttl + ' 回合' : e.left > 1 ? '剩 ' + e.left + ' 次' : '待生效')) +
        '<br>' +
        c.effect +
        '</p>'
      );
    });
    for (const a of s.deferred)
      list.push('<p>第 ' + a.turn + ' 回合 · ' + a.reason + ' +' + a.amount + ' T</p>');
    const history = s.log
      .map(
        (a) =>
          '<p><strong>第 ' +
          a.turn +
          ' 回合　' +
          a.place +
          '</strong><br>' +
          a.lines.join('　·　') +
          '</p>',
      )
      .join('');
    open(
      book(
        '算力手账' + img('card-library'),
        '<div class="ct-players">' +
          [s.me, ...s.bots]
            .map(
              (p) =>
                '<div>' +
                img(p.name) +
                '<span>' +
                p.name +
                ' · ' +
                fmt(p.t) +
                ' T<small>' +
                owns(s, p).length +
                ' 座节点　+' +
                power(s, p) +
                ' / 回合</small></span></div>',
            )
            .join('') +
          '</div>' +
          '<div class="ct-gear">' +
          gear +
          '</div><button class="ct-button" id="switchRole">更换角色重开</button>' +
          '<h3>持续效果</h3>' +
          (s.limited ? '<p>限流中，下回合恢复额度并跳过行动。</p>' : '') +
          (list.join('') || '<p>暂无生效中的卡牌。</p>') +
          '<h3>回合记录</h3>' +
          (history || '<p>抽取行动 Token 开始，或点「直达抽卡」试试主场三选一。</p>'),
      ),
      'ct-pages',
    );
    $('switchRole').onclick = () => locations(true);
  }
  function face(card, select = false, index = 0) {
    const g = companies.get(card.company),
      tone = tones[card.type],
      tag = select ? 'button' : 'article';
    const model = card.type === '装机' ? 'card-gpu-' + g.key : g.avatar || g.key + '-mark';
    const quote = card.quote;
    return (
      '<' +
      tag +
      ' class="ct-card ' +
      tone +
      '" style="--i:' +
      index +
      '" data-id="' +
      card.id +
      '">' +
      '<span class="ct-picture">' +
      img('card-scape-' + tone, 'ct-scape') +
      img(model, 'ct-actor' + (g.hw ? ' ct-hardware' : '')) +
      (card.type === '装机' ? hq(g) : img('card-' + prop(card), 'ct-prop')) +
      '<b>' +
      card.type +
      '</b><small>' +
      card.id +
      '</small></span>' +
      '<strong class="ct-name">' +
      card.title +
      '</strong><span class="ct-quote">“' +
      quote +
      '”</span>' +
      '<span class="ct-text">' +
      card.effect +
      '</span>' +
      (select
        ? '<span class="ct-pick">选这张</span>'
        : '<span class="ct-sig">' + hq(g) + g.name + '　·　' + g.topic + '</span>') +
      '</' +
      tag +
      '>'
    );
  }
  function present(event, s = run.state, answer) {
    const g = event.group || companies.get(event.card?.company);
    const name = event.home || s.me.name === g?.avatar ? '主场' : g?.hw ? '算力厂商' : '客场';
    const stamp = g
      ? '<header class="ct-banner">' +
        hq(g) +
        '<div><small>第 ' +
        g.number +
        ' 格　/　' +
        name +
        '</small><h2 id="ct-title">' +
        g.name +
        ' · ' +
        (event.hand ? event.hand.length + ' 选 1' : g.hw ? '装机来信' : '公司来信') +
        '</h2></div>' +
        img('stars') +
        '</header>'
      : '';
    const receipt = event.kind === 'receipt';
    if (event.hand) {
      open(
        stamp +
          '<div class="ct-spread">' +
          event.hand.map((c) => face(c, true, event.hand.indexOf(c))).join('') +
          '</div><div class="ct-caption">' +
          img(s.me.name) +
          s.me.name +
          ' 娘　·　选择一张结算，其余放回卡池　|　' +
          fmt(s.me.t) +
          ' T</div>',
        'ct-show',
      );
    } else {
      const result = receipt
        ? '<strong class="ct-total">' +
          (event.delta ? sign(event.delta) + ' T' : '已记录') +
          '</strong><p class="ct-report">' +
          event.lines
            .filter(
              (line) =>
                ![
                  '卡牌奖励 ' + sign(event.delta) + ' T',
                  '消耗 ' + sign(event.delta) + ' T',
                ].includes(line),
            )
            .join('<br>') +
          '</p>'
        : '';
      const actions = receipt
        ? '<button class="ct-button ct-primary">' +
          (s.extra ? '继续移动' : '收进手账') +
          '</button>'
        : event.options
            .map(
              (o, i) =>
                '<button class="ct-button ' +
                (i === 0 ? 'ct-primary' : '') +
                '" ' +
                (o.disabled ? 'disabled' : '') +
                '>' +
                o.label +
                '</button>',
            )
            .join('');
      const title = receipt ? (s.limited ? '已限流' : '本次结算') : event.title;
      open(
        stamp +
          '<div class="ct-spread">' +
          (event.card ? face(event.card) : '') +
          '<section class="ct-sheet">' +
          '<h2 ' +
          (g ? '' : 'id="ct-title"') +
          '>' +
          img(receipt ? 'card-checked-paper' : 'card-branch-chat') +
          title +
          '</h2>' +
          '<div class="ct-funds">' +
          img(s.me.name) +
          s.me.name +
          ' 娘 <b>' +
          fmt(s.me.t) +
          ' T</b></div>' +
          result +
          (event.hint ? '<p>' + event.hint + '</p>' : '') +
          '<div class="ct-options">' +
          actions +
          '</div></section></div>',
        'ct-show' + (g ? ' ct-single' : ' ct-plain'),
      );
    }
    [...dialog.querySelectorAll('button')].forEach((b, i) => {
      b.onclick = () => {
        if (answer) {
          answer(i);
          return;
        }
        if (run.pending !== event) return;
        process(run.answer(event, i));
      };
    });
  }
  function process(event) {
    const s = run.state;
    update();
    if (event?.kind === 'move') {
      dialog.close();
      near();
      move(event);
      return;
    }
    sync(s);
    if (event) {
      present(event);
      return;
    }
    dialog.close();
    const last = s.log[0];
    if (last) notice(last.place + '　·　' + last.lines.slice(-1)[0], 3650);
  }
  function start(cmd = {}) {
    if (run.pending || dialog.open) return;
    near();
    notice('');
    process(run.start(cmd));
  }
  function arrive() {
    if (run.pending?.kind === 'move') process(run.answer(run.pending));
  }
  function reset(name = run?.state.me.name) {
    dialog.close();
    run = createCardRun(route, name);
    update();
    sync(run.state);
  }
  function detail(t, content) {
    if (t.company) {
      const visit = globalThis.document.createElement('button');
      visit.className = 'ct-button ct-primary';
      visit.id = 'visitHere';
      visit.textContent = '直达抽卡 · 1 回合';
      visit.onclick = () => start({ company: t.company.key });
      content.append(visit);
      return;
    }
    const lot = run.state.lots.find((a) => a.id === t.id);
    if (lot?.owner) {
      content.querySelector('p').textContent =
        lot.owner.name + ' 娘 · ' + lot.level + ' 级节点，调用费 ' + fee[lot.level] + ' T。';
      content.querySelector('.row').remove();
    } else
      content.querySelector('p').textContent = '未归属 · 此处只预览模型。走到该格可付费建造节点。';
  }
  function escape() {
    if (!run.pending) dialog.close();
    else if (run.pending.kind === 'receipt') process(run.answer(run.pending));
  }
  if (match)
    return matchTable({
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
      trip,
      home,
      sound,
      soundEnabled,
      signal,
      gameRequest,
      media,
      manage,
    });
  dialog.oncancel = (e) => e.preventDefault();
  ledger.onclick = journal;
  $('reason').onclick = () => start({ choose: true });
  $('visit').onclick = () => locations();
  $('guide').querySelector('h2').textContent = 'V11 · 公司抽卡试玩';
  const pages = $('guide').querySelectorAll('p');
  pages[0].textContent =
    '从 2,400 T 起步，每回合先收产出，再行动。与两名自动走格、建站的陪练一起试玩，退出后重置。';
  pages[3].innerHTML =
    '<b>建节点</b>　沿途建筑可免费预览。实际落在未归属地块时花 600 T 建站，升级需 900 / 1,200 T。走到对手节点支付调用费。';
  pages[4].innerHTML =
    '<b>抽公司卡</b>　按 R 抽行动 Token，或点「推理」选点。停在自家公司三选一，客场抽一张。硬件厂商可装机，最多两张。直达抽卡占一回合，跳过沿途奖励。<br><b>算力手账</b>　点击右下角查看装备、状态、记录或更换角色。额度上限 10,000 T，归零限流，下回合暂停行动并恢复到至少 800 T。';
  reset();
  return { start, arrive, escape, reset, detail };
}
