import { companies } from './card-ledger.js';

// The engine has already dealt this hand. Picking backs only reveals it;
// it never consumes another random number or sends a game command.
export function createFeedback({ board, dialog, open, img, sound, signal }) {
  const calm = globalThis.matchMedia('(prefers-reduced-motion: reduce)');
  let finish, drawTimer, feeTimer, balanceTimer;
  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(drawTimer);
      clearTimeout(feeTimer);
      clearTimeout(balanceTimer);
      finish = null;
    },
    { once: true },
  );

  function deal(event, player, reveal) {
    const group = event.group || companies.get(event.card.company);
    const home = group.avatar === player;
    const count = event.hand?.length ?? 1;
    const type = home ? '主场' : group.hw ? '算力厂商' : '客场';
    const mark = group.key + '-mark';
    const art = group.avatar || 'card-gpu-' + group.key;
    const backs = [-2, -1, 0, 1, 2]
      .map(
        (offset, index) =>
          `<button class="draw-back" style="--slot:${offset};--depth:${offset * offset}" aria-label="抽第 ${index + 1} 张">
        <span class="draw-print">
          ${img(mark, 'draw-mark')}
          ${img('stars', 'draw-glints')}
          <span class="draw-photo">${img('card-scape-' + (group.hw ? 'lemon' : 'mint'), 'draw-view')}${img(art, 'draw-actor')}</span>
          <b>${group.name}</b>
          <small>算力之旅</small>
        </span>
      </button>`,
      )
      .join('');
    open(
      `<header class="ct-banner">${img(mark)}<div><small>第 ${group.number} 格 / ${type}</small>
        <h2 id="ct-title">${group.name} · ${group.hw ? '算力卡包' : '公司卡包'}</h2></div>${img('stars')}</header>
       <div class="draw-fan">${backs}</div>
       <div class="draw-guide">${img(player)}<b>${count > 1 ? '抽 ' + count + ' 张，翻开后选 1 张' : '点一张，看看手气'}</b><output>0 / ${count}</output></div>
       <button class="draw-skip">直接翻开 · Esc</button>`,
      'draw-table' + (group.hw ? ' draw-hardware' : ''),
    );
    const fan = dialog.querySelector('.draw-fan');
    sound('fan');
    const cards = [...fan.children];
    const tally = dialog.querySelector('output');
    let picked = 0;
    function done() {
      if (finish !== done) return;
      finish = null;
      clearTimeout(drawTimer);
      reveal();
    }
    finish = done;
    dialog.querySelector('.draw-skip').onclick = done;
    cards.forEach((back) => {
      back.onclick = (e) => {
        if (finish !== done || picked === count || back.disabled) return;
        back.disabled = true;
        back.classList.add('draw-picked');
        tally.textContent = ++picked + ' / ' + count;
        sound('flip');
        if (picked < count) {
          if (!e.detail) cards.find((b) => !b.disabled).focus({ preventScroll: true });
          return;
        }
        fan.classList.add('draw-open');
        if (calm.matches) done();
        else drawTimer = setTimeout(done, 460);
      };
    });
    cards[2].focus({ preventScroll: true });
  }

  function showFee({ name, transfer }, speed, human) {
    const { tile, owner, paid, received } = transfer;
    const slip = globalThis.document.createElement('div');
    slip.id = 'nodeFee';
    slip.dataset.tile = tile;
    slip.setAttribute('role', 'status');
    const coins = paid && received ? '<i>T</i><i>T</i><i>T</i>' : '';
    slip.innerHTML = `<div class="fee-slip">
      <strong>第 ${tile + 1} 格 · 调用费</strong>
      <span>${img(name)}<span>${name}<b>${paid ? '−' + paid + ' T' : '免付'}</b></span></span>
      <span class="fee-path" aria-hidden="true">${coins}</span>
      <span><span>${owner}<b>+${received} T</b></span>${img(owner)}</span>
    </div>`;
    clearTimeout(feeTimer);
    board.querySelector('#nodeFee')?.remove();
    board.append(slip);
    for (const row of board.querySelectorAll('#ledger [data-player]')) {
      if (paid && row.dataset.player === name) row.classList.add('fee-out');
      if (received && row.dataset.player === owner) row.classList.add('fee-in');
    }
    clearTimeout(balanceTimer);
    if (speed === 1) {
      if (name === human && paid) {
        sound('tokens');
        balanceTimer = setTimeout(() => {
          if (!dialog.open && !board.ownerDocument.hidden) sound('loss');
        }, 590);
      } else if (owner === human && received) sound('bonus');
      else if (name === human) sound('pick');
      else sound('opponent');
    }
    feeTimer = setTimeout(() => slip.remove(), speed === 1 ? 1920 : 1000);
  }

  return {
    deal,
    showFee,
    skip() {
      if (!finish) return false;
      finish();
      return true;
    },
  };
}
