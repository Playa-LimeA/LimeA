import { createCompanionTurns } from './companion-turns.js';

export function mountTableChat({
  board,
  game,
  record,
  signal,
  gameRequest,
  checkpoint,
  media,
  message,
}) {
  const table = record.table;
  if (!table || !table.models.some(Boolean) || (!table.talk && !table.modes.includes('auto')))
    return;
  const doc = board.ownerDocument;
  const panel = doc.createElement('aside');
  panel.id = 'tableChat';
  panel.className = 'panel';
  panel.setAttribute('aria-label', '同桌动态');
  panel.innerHTML =
    '<button id="tableFold" aria-expanded="true"><img alt=""><b></b><span></span><strong>−</strong></button>' +
    '<div class="tm-body"><div id="tableLines" role="log"></div><div id="tableState" role="status"></div>' +
    '<div class="tm-controls"><button id="skipDecision">这次代打</button><button id="stopModels">本局转电脑</button></div>' +
    '<form id="tableForm"><input id="tableInput" aria-label="桌边发言" maxlength="80" placeholder="跟同桌说一句…" autocomplete="off"><button aria-label="发送"><img alt=""></button></form></div>';
  board.append(panel);
  const get = (id) => panel.querySelector('#' + id);
  const fold = get('tableFold'),
    list = get('tableLines'),
    state = get('tableState'),
    form = get('tableForm'),
    field = get('tableInput');
  fold.querySelector('img').src = media['table-chat-history'] || media['card-branch-chat'];
  fold.querySelector('b').textContent = table.talk ? '桌边聊天' : '同桌动态';
  form.querySelector('img').src = media['table-send-message'] || media['icon-go'];
  fold.onclick = () => {
    const closed = panel.classList.toggle('tm-folded');
    fold.setAttribute('aria-expanded', String(!closed));
    fold.querySelector('strong').textContent = closed ? '+' : '−';
    list.scrollTop = list.scrollHeight;
  };
  let bubbleTimer;
  function hideBubble() {
    clearTimeout(bubbleTimer);
    for (const bubble of board.querySelectorAll('.tm-bubble[data-live]')) {
      bubble.hidden = true;
      bubbleTimer = undefined;
      delete bubble.dataset.live;
      board.dispatchEvent(new Event('bubblechange'));
    }
  }
  signal.addEventListener('abort', hideBubble, { once: true });
  function showBubble(line) {
    hideBubble();
    const bubble = board.querySelector('.tm-bubble[data-seat="' + line.seat + '"]');
    if (!bubble) return;
    if (line.seat !== 0) message();
    bubble.dataset.speaker = record.names[line.seat];
    bubble.textContent = line.text;
    bubble.dataset.live = '1';
    board.dispatchEvent(new Event('bubblechange'));
    bubbleTimer = setTimeout(hideBubble, 5400);
  }
  let lastLine,
    lastCount = -1;
  function update({ waiting, status, speaker }) {
    if ((game.result || table.offline) && bubbleTimer) hideBubble();
    const count = table.calls.reduce((a, b) => a + b, 0);
    fold.querySelector('span').textContent = table.offline
      ? '已转电脑'
      : (waiting ? '思考中 · ' : '') + count + ' 次请求';
    fold.title = table.models
      .map((m, i) => record.names[i + 1] + ' · ' + (m ? table.calls[i] + ' 次请求' : '本地电脑'))
      .join('　');
    state.textContent = game.result
      ? '对局结束 · 共 ' + count + ' 次请求'
      : (!waiting && speaker ? record.names[speaker] + ' 在接话 · 可继续行动' : '') ||
        status ||
        (table.offline
          ? '本局由电脑代打，不再请求模型'
          : table.talk
            ? '轮到同桌时，会看到最新桌聊。'
            : '模型正在安静决策');
    get('skipDecision').hidden = !waiting;
    get('stopModels').hidden = table.offline || !!game.result;
    form.hidden = !table.talk || table.offline || !!game.result;
    if (lastLine === table.lines.at(-1) && lastCount === table.lines.length) return;
    const pin =
      list.scrollHeight - list.scrollTop - list.clientHeight < 32 ||
      lastCount < 0 ||
      table.lines.at(-1)?.seat === 0;
    const incoming = table.lines.at(-1);
    if (
      lastCount >= 0 &&
      incoming &&
      !incoming.system &&
      incoming !== lastLine &&
      !game.result &&
      !table.offline
    )
      showBubble(incoming);
    lastCount = table.lines.length;
    lastLine = incoming;
    list.replaceChildren();
    list.hidden = !lastCount;
    for (const line of table.lines) {
      const row = doc.createElement('div'),
        avatar = doc.createElement('img'),
        body = doc.createElement('div'),
        name = doc.createElement('b'),
        text = doc.createElement('span');
      row.className =
        'tm-line' + (line.seat === 0 ? ' tm-me' : '') + (line.system ? ' tm-note' : '');
      avatar.alt = '';
      avatar.src = media[record.names[line.seat]];
      name.textContent =
        (line.seat === 0 ? '我' : record.names[line.seat]) + ' · 第 ' + line.round + ' 轮';
      text.textContent = line.text;
      body.append(name, text);
      row.append(avatar, body);
      list.append(row);
    }
    if (pin) list.scrollTop = list.scrollHeight;
  }
  const turns = createCompanionTurns({
    game,
    record,
    request: gameRequest,
    signal,
    checkpoint,
    update,
    canSpeak: () =>
      !doc.hidden &&
      !board.querySelector('dialog[open]') &&
      !board.getRootNode().host?.closest('[inert]'),
  });
  get('skipDecision').onclick = turns.skip;
  get('stopModels').onclick = turns.offline;
  form.onsubmit = (e) => {
    e.preventDefault();
    if (turns.send(field.value)) field.value = '';
  };
  turns.refresh();
  return turns;
}
