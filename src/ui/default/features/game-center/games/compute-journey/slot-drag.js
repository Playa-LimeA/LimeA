// Aiming is relative to the edge connector, not the point where the
// player grabbed the card. Also accept pulling the pointer to the slot.
export function socketHit(dx, dy, pointerY, socket, pins, width) {
  if (width <= 0) return false;
  const gap = socket.y + socket.height / 2 - (pins.y + pins.height / 2 + dy);
  const offset = pins.x + pins.width / 2 + dx - (socket.x + socket.width / 2);
  return (
    Math.abs(offset) <= width * 0.09 &&
    gap <= width * 0.055 &&
    pointerY <= socket.y + socket.height + width * 0.045
  );
}

export function bindSlot(bench, status, confirm, sound) {
  const gpu = bench.querySelector('.ws-new');
  const socket = bench.querySelector('.ws-socket');
  const pins = gpu.querySelector('.ws-pins');
  const controls = new globalThis.AbortController();
  const options = { signal: controls.signal };
  let drag;
  const hint = '把算力卡拖到插槽';
  status.textContent = hint;

  function release() {
    if (!drag) return;
    const { id } = drag;
    drag = null;
    bench.classList.remove('ws-dragging', 'ws-target');
    gpu.style.removeProperty('--pull-x');
    gpu.style.removeProperty('--pull-y');
    if (gpu.hasPointerCapture(id)) gpu.releasePointerCapture(id);
  }
  function reset() {
    if (!drag) return;
    release();
    status.textContent = hint;
  }
  function down(e) {
    if (drag || !e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    gpu.setPointerCapture(e.pointerId);
    bench.classList.add('ws-dragging');
    drag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      width: bench.getBoundingClientRect().width,
      socket: socket.getBoundingClientRect(),
      pins: pins.getBoundingClientRect(),
      aligned: false,
    };
    status.textContent = '对准下方插槽';
  }
  function move(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    const aligned = socketHit(dx, dy, e.clientY, drag.socket, drag.pins, drag.width);
    if (aligned !== drag.aligned) {
      drag.aligned = aligned;
      bench.classList.toggle('ws-target', aligned);
      status.textContent = aligned ? '松手插入' : '对准下方插槽';
      if (aligned) sound('pick');
    }
    // Magnetic alignment stops short of the latch until release.
    const unit = drag.width / 100;
    gpu.style.setProperty(
      '--pull-x',
      (aligned ? 0 : Math.max(-17, Math.min(17, dx / unit))) + 'cqw',
    );
    gpu.style.setProperty(
      '--pull-y',
      (aligned ? 17 : Math.max(-1.8, Math.min(17, dy / unit))) + 'cqw',
    );
  }
  function up(e) {
    if (!drag || drag.id !== e.pointerId) return;
    move(e);
    const accepted = drag.aligned;
    release();
    if (accepted) confirm();
    else {
      status.textContent = '没对准，再拖一次';
      sound('tap');
    }
  }
  function cancel(e) {
    if (drag?.id === e.pointerId) reset();
  }
  gpu.addEventListener('pointerdown', down, options);
  gpu.addEventListener('pointermove', move, options);
  gpu.addEventListener('pointerup', up, options);
  gpu.addEventListener('pointercancel', cancel, options);
  gpu.addEventListener('lostpointercapture', cancel, options);
  globalThis.addEventListener('blur', reset, options);
  globalThis.addEventListener('resize', reset, options);
  return () => {
    controls.abort();
    release();
  };
}
