import { createTableComments } from './table-comments.js';
import { cards, fee, next, owns, power } from './card-ledger.js';

// Keep the UI deadline above the backend limit so the game can show the actual reason.
const fallbackMs = 135_000;
const failedDecision = {
  unavailable: '模型已不可用，请检查档案或网关',
  'idle-timeout': '连续 45 秒没收到新内容',
  deadline: '决策超过 2 分钟',
  'invalid-result': '模型没有返回有效选项',
  'output-limit': '模型输出超出长度限制',
  interrupted: '模型回复中断',
  'request-failed': '模型请求失败',
};
function requestFailure(error) {
  switch (error?.code ?? error?.message) {
    case 'game-model-unavailable':
      return failedDecision.unavailable;
    case 'game-conflict':
      return '上一条决策仍在处理';
    case 'game-invalid-request':
      return '对局请求校验失败';
    case 'game-rule':
      return failedDecision['invalid-result'];
    default:
      return '无法获取模型决策';
  }
}
function clearWait(job) {
  clearTimeout(job.timer);
  clearTimeout(job.slow);
}

const labels = {
  start: '起点',
  turn: '转角',
  speed: '加速',
  power: '电力补给 300 T',
  fund: '补给 500 T',
  luck: '全员补给 100 T',
};
function describeTile(s, distance) {
  const id = next(s, distance),
    tile = s.route[id];
  let text = labels[tile.kind] || tile.district;
  if (tile.company)
    text =
      tile.company.name +
      (tile.company.avatar === s.me.name ? '（主场）' : tile.company.avatar ? '' : '（设备厂商）');
  const lot = s.lots.find((l) => l.id === id);
  if (lot)
    text = lot.owner
      ? lot.owner.name + ' 的 ' + lot.level + ' 级节点，调用费 ' + fee[lot.level] + ' T'
      : '空地，可花 600 T 建站';
  return '第 ' + (id + 1) + ' 格 · ' + text;
}

function publicSnapshot(game) {
  const s = game.state;
  return {
    players: game.players.map((p) => ({
      name: p.name,
      position: p.pos + 1,
      balance: p.t,
      power: power(s, p),
      nodes: owns(s, p).length,
      gear: p.gear.map((c) => c.title + ' +' + c.output),
    })),
    events: game.history
      .slice(-4)
      .map((a) =>
        (
          a.name +
          ' 到 ' +
          a.place +
          '，' +
          (a.install ? '装了 ' + a.install : a.card ? '抽中 ' + a.card : a.lines.at(-1) || '路过')
        ).slice(0, 140),
      ),
  };
}

// The model can combine a paid exact roll and its distance. Both commands still pass the generator.
export function decisionFor(game, event) {
  const s = game.state;
  const actions = [];
  event.options.forEach((option, index) => {
    if (option.disabled) return;
    if (event.purpose === 'mode' && option.value === 'deep') {
      for (let step = 0; step < 6; step++)
        actions.push({ index, step, label: option.label + '，走 ' + (step + 1) + ' 格' });
    } else {
      const effect = event.hand?.[index]?.effect;
      actions.push({ index, label: (option.label + (effect ? ' · ' + effect : '')).slice(0, 220) });
    }
  });
  const board = {
    seat: game.index,
    round: game.round,
    limit: game.limit,
    ...publicSnapshot(game),
    ahead: Array.from({ length: 6 }, (_, i) => describeTile(s, i + 1)),
    effects: [...s.effects.values()]
      .slice(0, 20)
      .map((e) => (cards.get(e.id)?.title || e.id).slice(0, 60)),
    question: [
      event.title || (event.hand ? '选择一张公司卡' : '选择行动'),
      event.card?.title,
      event.card?.effect,
      event.hint,
    ]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 200),
    choices: actions.map((a) => a.label),
  };
  return { actions, board };
}

export function createCompanionTurns({
  game,
  record,
  request,
  signal,
  checkpoint,
  update,
  canSpeak = () => true,
}) {
  const table = record.table;
  let active = null;
  let status = '';
  const changed = () =>
    update({ waiting: !!active && !active.ready, status, speaker: comments.speaker() });
  const comments = createTableComments({
    game,
    record,
    request,
    signal,
    checkpoint,
    append,
    changed,
    canSpeak,
    snapshot: publicSnapshot,
  });
  function append(seat, text, system = false, round = game.round) {
    table.lines.push({ seat, round, text, system });
    if (table.lines.length > 48) table.lines.shift();
  }
  function finish(job, response, why) {
    if (signal.aborted || job !== active || job.ready || game.pending !== job.event) return;
    clearWait(job);
    if (
      response?.op === 'journey-decision-failed' &&
      response.requestId === job.id &&
      Object.hasOwn(failedDecision, response.reason)
    )
      why = failedDecision[response.reason];
    const valid =
      response?.op === 'journey-decision' &&
      response.requestId === job.id &&
      Number.isInteger(response.choice) &&
      typeof response.say === 'string' &&
      response.say.length <= 80;
    const action = valid && job.actions[response.choice - 1];
    job.ready = action
      ? { action, say: job.talk ? response.say.trim() : '' }
      : { why: why || '回答无效' };
    changed();
  }
  function cancel(why) {
    const job = active;
    if (!job) return;
    clearWait(job);
    if (!job.ready) void request({ op: 'journey-cancel', requestId: job.id }).catch(() => {});
    if (signal.aborted) {
      active = null;
      return;
    }
    job.ready = { why };
    changed();
  }
  signal.addEventListener('abort', () => cancel('已离开'), { once: true });
  function begin(event) {
    const index = game.index - 1;
    if (!event.options || index < 0 || !table) return false;
    if (table.pending !== -1) {
      // There was already a request for this unanswered command when the app closed.
      table.pending = -1;
      append(game.index, '上次决策中断，本次由电脑代打', true);
      changed();
      return false;
    }
    const selection = table.models[index];
    if (table.modes[index] !== 'auto' || !selection || table.offline || signal.aborted)
      return false;
    if (table.turn !== game.history.length) {
      table.turn = game.history.length;
      table.spent = 0;
    }
    const { actions, board } = decisionFor(game, event);
    if (actions.length < 2) return false;
    if (table.spent >= 3 || table.calls[index] >= 3 * record.limit) {
      status = '本轮请求已达上限，电脑代打';
      changed();
      return false;
    }
    const talk =
      table.talk &&
      !table.lines.some((l) => !l.system && l.round === game.round && l.seat === game.index);
    const chat = talk
      ? table.lines
          .filter((l) => !l.system)
          .slice(-6)
          .map(({ seat, text }) => ({ seat, text }))
      : [];
    const id = globalThis.crypto.randomUUID();
    const job = { id, event, actions, talk, ready: null };
    active = job;
    table.pending = record.commands.length;
    table.calls[index]++;
    table.spent++;
    status =
      game.state.me.name +
      ' 正在' +
      (event.purpose === 'build'
        ? '考虑建站'
        : event.purpose === 'gear'
          ? '挑选设备'
          : event.hand
            ? '选牌'
            : '思考');
    if (!checkpoint()) {
      table.pending = -1;
      table.calls[index]--;
      table.spent--;
      active = null;
      table.offline = true;
      status = '无法保存进度，已转为本地电脑';
      changed();
      return false;
    }
    changed();
    job.slow = setTimeout(() => {
      if (active !== job || job.ready || signal.aborted) return;
      status = game.state.me.name + ' 已等待 15 秒，可代打';
      changed();
    }, 15_000);
    job.timer = setTimeout(() => {
      if (active === job && !job.ready) cancel('等待游戏后台超时');
    }, fallbackMs);
    void Promise.resolve()
      .then(() => {
        if (job !== active || job.ready || signal.aborted) return;
        return request({ op: 'journey-decision', requestId: id, selection, ...board, talk, chat });
      })
      .then((reply) => finish(job, reply))
      .catch((error) => finish(job, null, requestFailure(error)));
    return true;
  }
  // Commit from the board clock so a reply cannot advance an open menu or a hidden window.
  function take() {
    if (!active?.ready || signal.aborted || active.event !== game.pending) return;
    const { ready, event } = active;
    active = null;
    table.pending = -1;
    const name = game.state.me.name;
    if (ready.action) {
      status = name + ' · ' + ready.action.label;
      if (ready.say) append(game.index, ready.say);
    } else {
      status = name + ' · ' + ready.why + '，电脑代打';
      append(game.index, ready.why + '，电脑代打', true);
    }
    changed();
    return { event, action: ready.action };
  }
  return {
    begin,
    take,
    refresh: changed,
    completed() {
      if (!table.offline && !active) status = '';
      comments.completed();
    },
    pump: comments.pump,
    skip: () => cancel('已跳过'),
    offline() {
      table.offline = true;
      comments.stop();
      cancel('本局改用电脑');
      status = '本局已切换为本地电脑';
      checkpoint();
      changed();
    },
    send(text) {
      const message = text.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!message || !table?.talk || table.offline || game.result) return false;
      append(0, message);
      checkpoint();
      changed();
      return true;
    },
  };
}
