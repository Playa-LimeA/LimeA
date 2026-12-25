import { standings } from './card-match.js';

// Only settled turns enter this queue. No job holds a reference to a live command.
export function createTableComments({
  game,
  record,
  request,
  signal,
  checkpoint,
  append,
  changed,
  canSpeak,
  snapshot,
}) {
  const { table } = record;
  let running = null;
  let seen = game.history.length;
  const queue = [];
  const expired = (job) => game.history.length - job.turn >= 4 || Date.now() - job.at >= 40_000;
  function cancel() {
    const job = running;
    if (!job) return;
    running = null;
    clearTimeout(job.timer);
    void request({ op: 'journey-cancel', requestId: job.requestId }).catch(() => {});
  }
  function stop() {
    queue.length = 0;
    cancel();
  }
  signal.addEventListener('abort', stop, { once: true });
  function pump() {
    if (!running && !queue.length) return;
    if (!table.talk || signal.aborted || table.offline || game.result) return stop();
    if (running && expired(running)) {
      cancel();
      changed();
    }
    if (running || !queue.length || !canSpeak()) return;
    while (queue.length && expired(queue[0])) queue.shift();
    const job = queue.shift();
    if (!job) return;
    const { seat, round } = job.board;
    const index = seat - 1;
    if (table.calls[index] >= game.limit) return;
    // Persist before sending. A restored game never rebuilds the transient queue.
    table.calls[index]++;
    if (!checkpoint()) {
      table.calls[index]--;
      queue.length = 0;
      return;
    }
    const requestId = globalThis.crypto.randomUUID();
    job.requestId = requestId;
    running = job;
    const input = {
      op: 'journey-comment',
      requestId,
      selection: table.models[index],
      ...job.board,
      chat: table.lines
        .filter((l) => !l.system)
        .slice(-6)
        .map(({ seat, text }) => ({ seat, text })),
    };
    job.timer = setTimeout(
      () => {
        if (running === job) {
          cancel();
          changed();
        }
      },
      Math.max(0, 40_000 - (Date.now() - job.at)),
    );
    changed();
    void Promise.resolve()
      .then(() => {
        if (running === job && !signal.aborted && !table.offline) return request(input);
      })
      .then((reply) => {
        if (running !== job || signal.aborted || game.result || table.offline || expired(job))
          return;
        if (
          reply?.op !== 'journey-comment' ||
          reply.requestId !== requestId ||
          typeof reply.say !== 'string'
        )
          return;
        const text = reply.say.trim();
        if (!text || text.length > 80) return;
        append(seat, text, false, round);
        checkpoint();
      })
      .catch(() => {})
      .finally(() => {
        if (running !== job) return;
        clearTimeout(job.timer);
        running = null;
        changed();
        // The board clock starts the next comment after menus close and the window is visible.
      });
  }
  function completed() {
    if (game.result || table.offline || signal.aborted) return stop();
    if (seen === game.history.length) return;
    seen = game.history.length;
    const a = game.history.at(-1);
    if (!table.talk || !a || table.modes[a.seat - 1] !== 'chat') return;
    // Quiet landings can pass without a call, but the first round and recent player chat get a reply.
    if (
      a.turn > 1 &&
      a.mode === 'normal' &&
      !a.card &&
      !a.builds &&
      !a.install &&
      !a.lines.some((line) => /限流|封禁|补给|调用费|经过起点/.test(line)) &&
      !table.lines.some((l) => l.seat === 0 && l.round === a.turn)
    )
      return;
    const { players, events } = snapshot(game);
    const rank = standings(game.state, game.players).find((p) => p.seat === a.seat).rank;
    const mode = { deep: '深度思考', think: '思考', normal: '普通' }[a.mode] || '暂停行动';
    const outcome = [
      a.place,
      mode + '，移动 ' + a.steps + ' 格',
      a.card && '抽到「' + a.card + '」',
      a.install && '已装机「' + a.install + '」',
      ...a.lines.slice(-9),
    ]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 520);
    // Keep at most the newest turn per seat. The fourth seat still belongs to the previous round.
    const old = queue.findIndex((j) => j.board.seat === a.seat);
    if (old >= 0) queue.splice(old, 1);
    queue.push({
      turn: seen,
      at: Date.now(),
      board: { seat: a.seat, round: a.turn, limit: game.limit, rank, players, events, outcome },
    });
    pump();
  }
  return { completed, pump, stop, speaker: () => running?.board.seat };
}
