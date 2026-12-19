export function mount(root, context) {
  const displayOnly = context.windowId.endsWith('.display');
  const zh = context.language === 'zh-CN';
  root.innerHTML = `<style>
 #app {display:grid;place-content:center;justify-items:center;gap:20px;
 font:15px system-ui;color:light-dark(#21312c,#ecf5ef);background:light-dark(#f5f8f6,#15201b)}
 header,footer{display:flex;align-items:center;gap:9px}
 header{font-weight:500;color:light-dark(#50645a,#afc6b8)}
 header::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
 #app[data-running=true] header::before{background:#35b47d}
 time{font-size:clamp(38px,12vw,80px);line-height:1;font-weight:550;font-variant-numeric:tabular-nums}
 button{border:0;padding:9px 23px;font:inherit;border-radius:9px;cursor:pointer;background:light-dark(#e3ece6,#2e4036);color:inherit}
 button:first-child{background:light-dark(#146447,#98ebc4);color:light-dark(white,#0e3121)}
 button:hover{filter:brightness(1.1)}
 </style><header></header><time>00:00:00.0</time>`;
  const header = root.querySelector('header');
  const time = root.querySelector('time');
  let state = { elapsed: 0, running: false },
    received = performance.now(),
    timer,
    revision = 0;
  const toggle = document.createElement('button');
  if (!displayOnly) {
    const actions = document.createElement('footer');
    const reset = document.createElement('button');
    reset.textContent = zh ? '归零' : 'Reset';
    toggle.onclick = () => refresh('toggle');
    reset.onclick = () => refresh('reset');
    actions.append(toggle, reset);
    root.append(actions);
  }
  function draw() {
    const ms = state.elapsed + (state.running ? performance.now() - received : 0);
    const pad = (n) => String(Math.floor(n)).padStart(2, '0');
    time.textContent =
      [ms / 3600000, (ms / 60000) % 60, (ms / 1000) % 60].map(pad).join(':') +
      '.' +
      Math.floor((ms / 100) % 10);
  }
  async function refresh(method) {
    const request = ++revision;
    try {
      const current = await context.command(method);
      if (context.signal.aborted || request !== revision) return;
      state = current;
      received = performance.now();
      root.dataset.running = String(state.running);
      header.textContent = state.running ? (zh ? '计时中' : 'Running') : zh ? '已暂停' : 'Paused';
      toggle.textContent = state.running ? (zh ? '暂停' : 'Pause') : zh ? '开始' : 'Start';
      draw();
    } catch {
      if (!context.signal.aborted) header.textContent = zh ? '计时器暂不可用' : 'Timer unavailable';
    }
  }
  const off = context.onVisibilityChange((visible) => {
    clearInterval(timer);
    if (!visible) return;
    refresh('read');
    let ticks = 0;
    timer = setInterval(() => {
      if (++ticks % 10 === 0) refresh('read');
      else if (state.running) draw();
    }, 100);
  });
  return () => {
    off();
    clearInterval(timer);
    root.replaceChildren();
  };
}
