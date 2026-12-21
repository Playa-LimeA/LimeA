(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  const toastEl = $('#toast');
  let toastTimer;
  const toast = (msg) => {
    toastEl.textContent = msg;
    toastEl.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2000);
  };

  // Star / Watch / Fork persisted toggles
  let starred = localStorage.getItem('ch:star') === '1';
  let stars = starred ? 4813 : 4812;
  const starBtn = $('#starBtn');
  const syncStar = () => {
    starBtn.classList.toggle('is-on', starred);
    starBtn.innerHTML = `${starred ? '&#9733;' : '&#9734;'} Star <b id="starCount">${stars}</b>`;
  };
  syncStar();
  starBtn.addEventListener('click', () => {
    starred = !starred;
    stars += starred ? 1 : -1;
    localStorage.setItem('ch:star', starred ? '1' : '0');
    syncStar();
    toast(starred ? 'Starred tidemind/harbor-runtime' : 'Removed star');
  });
  $('#watchBtn').addEventListener('click', () => toast('Watching release notifications'));
  $('#forkBtn').addEventListener('click', () => toast('Forked to your workspace (simulated)'));
  $('#cloneBtn').addEventListener('click', async () => {
    const cmd = 'git clone https://codeharbor.world/tidemind/harbor-runtime.git';
    try { await navigator.clipboard.writeText(cmd); } catch { /* noop */ }
    toast('Copied git clone URL');
  });

  // Tabs
  $$('.r-tab').forEach(btn => btn.addEventListener('click', () => {
    const t = btn.dataset.tab;
    $$('.r-tab').forEach(b => b.classList.toggle('is-active', b === btn));
    $$('.tab-pane').forEach(p => { p.hidden = p.id !== `pane-${t}`; });
  }));

  // Files
  const FILES = [
    {
      name: 'README.md', msg: 'docs: add CGW-1 benchmark numbers', time: '2h ago', type: 'md',
      content: `<h4>harbor-runtime</h4><p>A fast, deterministic sandbox runtime for running untrusted WebAssembly and Firecracker edge workers across the <strong>.world</strong> backbone.</p><pre>cargo install harbor-runtime\nharbor run ./worker.wasm --mem 64mb --region cgw-1</pre>`
    },
    {
      name: 'src/router.rs', msg: 'perf: prefetch delta slab pages', time: '5h ago', type: 'code',
      content: `pub fn select_pop(rtt_table: &[(String, u32)]) -> &str {\n    rtt_table\n        .iter()\n        .min_by_key(|(_, ms)| *ms)\n        .map(|(code, _)| code.as_str())\n        .unwrap_or("cgw-1")\n}`
    },
    {
      name: 'Cargo.toml', msg: 'chore: bump version to 2.8.0', time: '1d ago', type: 'code',
      content: `[package]\nname = "harbor-runtime"\nversion = "2.8.0"\nedition = "2024"\nlicense = "Apache-2.0"\n\n[dependencies]\ntokio = { version = "1.42", features = ["full"] }\nwasmtime = "28.0"`
    },
    {
      name: 'LICENSE', msg: 'Initial Apache-2.0 commit', time: '8m ago', type: 'code',
      content: `Apache License — Version 2.0\nCopyright 2026 TideMind Systems`
    }
  ];

  const fileList = $('#fileList');
  function openFile(idx) {
    const f = FILES[idx];
    $$('.file-row').forEach((r, i) => r.classList.toggle('is-active', i === idx));
    $('#viewerHead').textContent = f.name;
    $('#viewerBody').innerHTML = f.type === 'md' ? f.content : `<pre>${f.content.replace(/</g, '&lt;')}</pre>`;
  }
  fileList.innerHTML = FILES.map((f, i) => `
    <li class="file-row ${i === 0 ? 'is-active' : ''}" data-i="${i}">
      <strong>${f.name}</strong>
      <span>${f.msg}</span>
      <time class="muted">${f.time}</time>
    </li>`).join('');
  fileList.addEventListener('click', e => {
    const row = e.target.closest('.file-row');
    if (row) openFile(+row.dataset.i);
  });
  openFile(0);

  // Contribution heatmap (deterministic pseudo-random)
  const hm = $('#heatmap');
  let seed = 328;
  const cells = [];
  for (let i = 0; i < 42 * 7; i++) {
    seed = (seed * 16807) % 2147483647;
    const r = seed % 100;
    const lv = r < 38 ? 0 : r < 62 ? 1 : r < 80 ? 2 : r < 93 ? 3 : 4;
    cells.push(`<i class="lv${lv}" title="Level ${lv} activity"></i>`);
  }
  hm.innerHTML = cells.join('');

  // Issues, PRs, Releases
  $('#issuesBox').innerHTML = [
    ['#418 Add zero-copy snapshot streaming for H200 workers', 'perf', 'opened 3h ago by m.lindqvist · 4 comments'],
    ['#415 Fix clock skew warning when mTLS leaf rotates early', 'bug', 'opened 1d ago by sec_hannah · 7 comments'],
    ['#409 Expose optional LoRa relay hook for Kestrel pods', 'feat', 'opened 2d ago by t.sato · 2 comments']
  ].map(([t, cls, meta]) => `<div class="list-row"><div><strong>${t} <span class="lbl ${cls}">${cls}</span></strong><span class="muted">${meta}</span></div></div>`).join('');

  $('#pullsBox').innerHTML = [
    ['PR #421 Implement delta page prefetch bitmap cache', 'perf', 'ready to merge · +318 −94'],
    ['PR #419 Upgrade wasmtime runtime to 28.0', 'feat', 'checks passing · +42 −39']
  ].map(([t, cls, meta]) => `<div class="list-row"><div><strong>${t} <span class="lbl ${cls}">${cls}</span></strong><span class="muted">${meta}</span></div></div>`).join('');

  $('#releasesBox').innerHTML = [
    ['v2.8.0 — Delta Prefetch Engine', 'feat', 'Released Dec 2026 · 184ms p95 cold boot'],
    ['v2.7.4 — Hotfix for CGW-1 keepalive pool', 'bug', 'Released Nov 2026 · security patch']
  ].map(([t, cls, meta]) => `<div class="list-row"><div><strong>${t} <span class="lbl ${cls}">${cls}</span></strong><span class="muted">${meta}</span></div></div>`).join('');
})();
