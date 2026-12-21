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

  const PAPERS = [
    {
      id: 'p1', cat: 'Safety', date: 'Dec 2026', authors: 'L. Meyer, S. Watanabe, K. Osei',
      title: 'Sparse Circuits Behind Honest Refusals in Reasoning Models',
      abstract: 'We isolate a compact family of mid-layer attention heads that separate genuine uncertainty from sycophantic compliance across 14 multilingual evaluation suites.',
      bib: `@article{meyer2026honest,\n  title={Sparse Circuits Behind Honest Refusals},\n  author={Meyer, L. and Watanabe, S. and Osei, K.},\n  journal={Arc Foundry Technical Reports},\n  year={2026}\n}`
    },
    {
      id: 'p2', cat: 'Models', date: 'Nov 2026', authors: 'Arc-4 Pretraining Team',
      title: 'Arc-4: Adaptive Test-Time Compute Without Verbose Drift',
      abstract: 'By penalizing redundant scratchpad loops during RL post-training, Arc-4 Core reaches higher math and coding accuracy while using 38% fewer output tokens.',
      bib: `@article{arc2026core,\n  title={Arc-4: Adaptive Test-Time Compute},\n  author={Arc Foundry Team},\n  year={2026}\n}`
    },
    {
      id: 'p3', cat: 'Systems', date: 'Oct 2026', authors: 'D. Kowalski, R. Patel',
      title: 'Deterministic KV-Cache Sharing Across Multi-Region Edge Hubs',
      abstract: 'A content-addressed prefix store that cuts prompt prefill latency by 61% when agent loops share long repository contexts.',
      bib: `@inproceedings{kowalski2026kv,\n  title={Deterministic KV-Cache Sharing},\n  author={Kowalski, D. and Patel, R.},\n  year={2026}\n}`
    },
    {
      id: 'p4', cat: 'Safety', date: 'Sep 2026', authors: 'E. Holm, Y. Lin',
      title: 'Sandboxed Tool-Use Benchmarks for Autonomous Code Agents',
      abstract: 'Introducing HarborEval: 420 reproducible Linux container tasks measuring boundary respect, secret hygiene, and recovery after unexpected command failures.',
      bib: `@article{holm2026harboreval,\n  title={HarborEval: Sandboxed Tool-Use Benchmarks},\n  author={Holm, E. and Lin, Y.},\n  year={2026}\n}`
    }
  ];

  function renderPapers(filter) {
    const list = PAPERS.filter(p => filter === 'all' || p.cat === filter);
    $('#paperGrid').innerHTML = list.map(p => `
      <article class="paper-card" data-id="${p.id}">
        <div class="paper-card__top mono"><span>${p.cat}</span><span>${p.date}</span></div>
        <h3>${p.title}</h3>
        <p>${p.abstract}</p>
        <span class="read">Read brief &rarr;</span>
      </article>`).join('');
  }
  $$('#paperFilter .chip').forEach(btn => btn.addEventListener('click', () => {
    $$('#paperFilter .chip').forEach(b => b.classList.toggle('is-active', b === btn));
    renderPapers(btn.dataset.f);
  }));
  renderPapers('all');

  const modal = $('#paperModal');
  let curBib = '';
  $('#paperGrid').addEventListener('click', e => {
    const card = e.target.closest('.paper-card');
    if (!card) return;
    const p = PAPERS.find(x => x.id === card.dataset.id);
    $('#pmCat').textContent = `${p.cat} · ${p.date}`;
    $('#pmTitle').textContent = p.title;
    $('#pmMeta').textContent = p.authors;
    $('#pmAbstract').textContent = p.abstract;
    $('#pmBib').textContent = p.bib;
    curBib = p.bib;
    modal.hidden = false;
  });
  $$('[data-close]', modal).forEach(el => el.addEventListener('click', () => { modal.hidden = true; }));
  $('#copyBibBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(curBib); } catch { /* noop */ }
    toast('BibTeX citation copied');
  });

  // Safety eval bars
  const EVALS = [
    ['Prompt-Injection Resistance', '96.4%', 96.4],
    ['Citation Grounding Score', '94.1%', 94.1],
    ['HarborEval Secret Hygiene', '99.2%', 99.2],
    ['Refusal Calibration (No False Blocks)', '91.8%', 91.8]
  ];
  $('#evalCard').innerHTML = EVALS.map(([label, val, pct]) => `
    <div class="eval-row">
      <div class="eval-row__top"><span>${label}</span><strong class="mono">${val}</strong></div>
      <div class="eval-bar"><i style="width:${pct}%"></i></div>
    </div>`).join('');
})();
