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
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2100);
  };

  // Theme toggle
  const savedTheme = localStorage.getItem('patchnote:theme');
  if (savedTheme === 'dark') document.body.classList.add('dark');
  $('#themeBtn').addEventListener('click', () => {
    const dark = document.body.classList.toggle('dark');
    localStorage.setItem('patchnote:theme', dark ? 'dark' : 'light');
  });

  // Initial stories
  const DEFAULT_STORIES = [
    {
      id: 's1', cat: 'Systems', domain: 'orbitalgrid.world', author: 'm.lindqvist', age: '2h ago', ts: 100,
      title: 'Cutting Firecracker Snapshot Restore from 420ms to 184ms with Delta Page Prefetching',
      excerpt: 'How we redesigned our edge memory loader across 38 PoPs without sacrificing strict tenant isolation.',
      votes: 312,
      body: [
        'When we moved inference gateways onto ephemeral microVMs, p95 cold start hovered around 420ms. Profiling showed most of that delay was random 4KB page faults hitting remote NVMe caches.',
        'By recording working-set access bitmaps during image warmup and streaming compressed 2MB delta slabs ahead of vCPU resume, we brought p95 boot time down to 184ms across CGW-1 and TYO-2.'
      ],
      code: `og snapshot warm --profile inference\n# working-set bitmap: 1,420 pages (44.3 MB zstd)\n# p95 restore: 184.2ms (down from 419.6ms)`,
      bench: [['Old NVMe Lazy Fault', 100, '420ms'], ['Block Prefetch v1', 64, '268ms'], ['Delta Slab v2 (Prod)', 44, '184ms']],
      comments: [
        { user: 'kernel_duck', time: '1h ago', text: 'Did you see any memory pressure spikes on multi-tenant hosts when pinning the warm bitmap?' },
        { user: 'm.lindqvist', time: '48m ago', text: 'Good catch — we cap pinned slabs at 12% of host RAM and evict LRU cold apps first.' }
      ]
    },
    {
      id: 's2', cat: 'Hardware', domain: 'kestrel.world', author: 't.sato', age: '4h ago', ts: 95,
      title: 'Why We Dropped Bluetooth Audio in Favor of Open-Schematic TRS & USB Class 2.0',
      excerpt: 'Teardown notes and latency measurements from our K-02 Pocket Synth DSP board.',
      votes: 248,
      body: [
        'Wireless convenience looks great on a spec sheet until a musician hits a percussive pad and hears it 38 milliseconds later. Our field testers immediately rejected every Bluetooth codec.',
        'Switching the K-02 back to balanced analog TRS and driverless USB Audio Class 2.0 dropped round-trip jitter below 1.2ms and saved $4.80 per BOM.'
      ],
      code: `dsp_buf_frames = 64  # @ 48kHz -> 1.33ms nominal\nround_trip_jitter_ms = 0.18`,
      bench: [['SBC Wireless', 100, '142ms'], ['aptX Low Latency', 28, '39ms'], ['USB Class 2.0 / TRS', 3, '1.3ms']],
      comments: [
        { user: 'modular_kai', time: '2h ago', text: 'Thank you. Tired of buying tiny synths that need an app just to stay in sync.' }
      ]
    },
    {
      id: 's3', cat: 'AI / ML', domain: 'tidemind.world', author: 'r.chen', age: '6h ago', ts: 89,
      title: 'Quantizing TideMind T1 Tool Calls to FP8 Without Breaking Strict JSON Schemas',
      excerpt: 'Grammar-constrained decoding tricks that eliminated 99.4% of malformed function arguments.',
      votes: 194,
      body: [
        'Naive FP8 quantization sped up token generation by 1.7x, but subtle logit drift occasionally dropped closing braces in deeply nested tool payloads.',
        'Pairing FP8 matmuls with a compiled byte-level FSM mask in our runtime sampler brought schema compliance back to 99.98% at near-zero CPU overhead.'
      ],
      code: `{"tool":"tide_weather","args":{"station":"CGW-HARBOR","hours":24}}`,
      bench: [['BF16 Baseline', 100, '82 tok/s'], ['FP8 Raw', 171, '140 tok/s'], ['FP8 + FSM Mask', 165, '135 tok/s']],
      comments: []
    },
    {
      id: 's4', cat: 'Security', domain: 'netaudit.world', author: 'sec_hannah', age: '9h ago', ts: 72,
      title: 'Lessons from Rotating 120,000 Short-Lived mTLS Leaf Certificates Every 24 Hours',
      excerpt: 'Clock skew bugs, stale connection pools, and why graceful reload metrics lied to us.',
      votes: 163,
      body: [
        'Rotating leaf certs daily sounds straightforward until a single forgotten edge node runs 9 minutes behind NTP and drops half of its upstream handshakes.',
        'We now enforce monotonic overlap windows of 6 hours and fail readiness probes whenever clock drift exceeds 500ms.'
      ],
      code: `openssl x509 -enddate -noout -in /run/mtls/leaf.crt\n# overlap window: 6h minimum`,
      bench: null,
      comments: [
        { user: 'ops_brent', time: '5h ago', text: 'NTP drift alerts should honestly be page-level in every distributed mesh.' }
      ]
    },
    {
      id: 's5', cat: 'Open Source', domain: 'sqlite-edge.world', author: 'dev_nina', age: '1d ago', ts: 60,
      title: 'Show Patchnote: A Single-Binary SQLite Replicator That Streams WAL Over WebSockets',
      excerpt: 'Written in Rust, zero external brokers, compiles to 4.1 MB static musl binary.',
      votes: 421,
      body: [
        'Most small apps do not need a distributed consensus cluster — they need one reliable primary and fast read replicas near users.',
        'sqlite-edge tails the WAL file, compresses frames with zstd, and pushes incremental chunks to subscribed edge nodes over multiplexed WebSocket streams.'
      ],
      code: `cargo install sqlite-edge\nsqlite-edge watch ./app.db --replicate wss://cgw.edge.internal`,
      bench: null,
      comments: [
        { user: 'rusty_ben', time: '14h ago', text: 'Starred immediately. How do you handle WAL checkpoints during long reads?' }
      ]
    }
  ];

  let stories = JSON.parse(localStorage.getItem('patchnote:stories') || 'null') || DEFAULT_STORIES;
  let voted = new Set(JSON.parse(localStorage.getItem('patchnote:voted') || '[]'));
  let activeCat = 'all';
  let activeSort = 'trending';
  let query = '';
  let activeStoryId = null;

  const save = () => {
    localStorage.setItem('patchnote:stories', JSON.stringify(stories));
    localStorage.setItem('patchnote:voted', JSON.stringify([...voted]));
  };

  function renderFeed() {
    let list = stories.filter(s => {
      if (activeCat !== 'all' && s.cat !== activeCat) return false;
      if (query) {
        const hay = `${s.title} ${s.excerpt} ${s.domain} ${s.cat}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
    if (activeSort === 'trending') list.sort((a, b) => b.votes - a.votes);
    else if (activeSort === 'newest') list.sort((a, b) => b.ts - a.ts);
    else list.sort((a, b) => b.comments.length - a.comments.length);

    $('#emptyState').hidden = list.length > 0;
    $('#storyList').innerHTML = list.map(s => `
      <article class="story" data-id="${s.id}">
        <button class="upvote ${voted.has(s.id) ? 'is-voted' : ''}" data-vote="${s.id}" type="button" aria-label="Upvote">
          <span>&#9650;</span>
          <b>${s.votes}</b>
        </button>
        <div>
          <div class="story__top">
            <span class="cat-badge mono">${s.cat}</span>
            <span class="story__domain mono">${s.domain}</span>
          </div>
          <h3 data-open="${s.id}">${s.title}</h3>
          <p class="story__excerpt">${s.excerpt}</p>
          <div class="story__meta mono">
            <span>by ${s.author}</span>
            <span>${s.age}</span>
            <button data-open="${s.id}" type="button">${s.comments.length} ${s.comments.length === 1 ? 'comment' : 'comments'}</button>
          </div>
        </div>
      </article>`).join('');
  }

  $('#storyList').addEventListener('click', e => {
    const vBtn = e.target.closest('[data-vote]');
    if (vBtn) {
      const id = vBtn.dataset.vote;
      const st = stories.find(x => x.id === id);
      if (voted.has(id)) { voted.delete(id); st.votes -= 1; }
      else { voted.add(id); st.votes += 1; }
      save(); renderFeed();
      return;
    }
    const oEl = e.target.closest('[data-open]');
    if (oEl) openReader(oEl.dataset.open);
  });

  $$('#catChips .chip').forEach(btn => btn.addEventListener('click', () => {
    activeCat = btn.dataset.cat;
    $$('#catChips .chip').forEach(b => b.classList.toggle('is-active', b === btn));
    renderFeed();
  }));
  $('#sortSelect').addEventListener('change', e => { activeSort = e.target.value; renderFeed(); });
  $('#searchInput').addEventListener('input', e => { query = e.target.value.trim().toLowerCase(); renderFeed(); });

  // Reader drawer
  const drawer = $('#readerDrawer');
  function openReader(id) {
    activeStoryId = id;
    const s = stories.find(x => x.id === id);
    $('#readerCat').textContent = s.cat;
    $('#readerTitle').textContent = s.title;
    $('#readerMeta').textContent = `${s.domain} · posted by ${s.author} · ${s.age}`;
    let html = s.body.map(p => `<p>${p}</p>`).join('');
    if (s.code) html += `<pre>${s.code.replace(/</g, '&lt;')}</pre>`;
    if (s.bench) {
      const max = Math.max(...s.bench.map(b => b[1]));
      html += `<div class="bench-box"><div class="mono" style="font-size:11px;margin-bottom:10px;color:var(--muted)">BENCHMARK SNAPSHOT</div>` +
        s.bench.map(([label, val, txt]) => `
          <div class="bench-row">
            <div class="bench-label"><span>${label}</span><strong class="mono">${txt}</strong></div>
            <div class="bench-bar"><i style="width:${Math.round(val / max * 100)}%"></i></div>
          </div>`).join('') + `</div>`;
    }
    $('#readerBody').innerHTML = html;
    renderComments(s);
    drawer.hidden = false;
  }
  function renderComments(s) {
    $('#commentHeading').textContent = `Discussion (${s.comments.length})`;
    $('#commentList').innerHTML = s.comments.length
      ? s.comments.map(c => `<li class="comment"><header class="mono"><strong>${c.user}</strong> · ${c.time}</header><div>${c.text}</div></li>`).join('')
      : `<li class="comment" style="color:var(--muted)">No comments yet. Start the thread below.</li>`;
  }
  $$('[data-close]', drawer).forEach(el => el.addEventListener('click', () => { drawer.hidden = true; }));
  $('#commentForm').addEventListener('submit', e => {
    e.preventDefault();
    const txt = $('#commentInput').value.trim();
    if (!txt || !activeStoryId) return;
    const s = stories.find(x => x.id === activeStoryId);
    s.comments.push({ user: 'you', time: 'just now', text: txt });
    $('#commentInput').value = '';
    save(); renderComments(s); renderFeed();
    toast('Comment posted');
  });

  // Submit modal
  const subModal = $('#submitModal');
  $('#submitBtn').addEventListener('click', () => { subModal.hidden = false; });
  $$('[data-close-sub]', subModal).forEach(el => el.addEventListener('click', () => { subModal.hidden = true; }));
  $('#submitForm').addEventListener('submit', e => {
    e.preventDefault();
    const id = 's' + Date.now();
    stories.unshift({
      id,
      cat: $('#subCat').value,
      domain: $('#subDomain').value.trim(),
      author: 'you',
      age: 'just now',
      ts: Date.now(),
      title: $('#subHeadline').value.trim(),
      excerpt: $('#subSummary').value.trim(),
      votes: 1,
      body: [$('#subSummary').value.trim()],
      code: null,
      bench: null,
      comments: []
    });
    voted.add(id);
    save(); renderFeed();
    e.target.reset();
    subModal.hidden = true;
    toast('Story published to local feed');
  });

  $('#digestForm').addEventListener('submit', e => {
    e.preventDefault();
    e.target.reset();
    toast('Subscribed to Friday Digest');
  });

  renderFeed();
})();
