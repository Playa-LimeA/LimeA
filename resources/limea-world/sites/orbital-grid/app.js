(() => {
  'use strict';

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  // Toast helper
  const toastEl = $('#toast');
  let toastTimer;
  const toast = (msg) => {
    toastEl.textContent = msg;
    toastEl.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2200);
  };

  // Mobile nav
  const navToggle = $('#navToggle');
  const primaryNav = $('#primaryNav');
  navToggle.addEventListener('click', () => {
    const open = navToggle.getAttribute('aria-expanded') !== 'true';
    navToggle.setAttribute('aria-expanded', String(open));
    primaryNav.classList.toggle('is-open', open);
  });
  $$('a', primaryNav).forEach(a => a.addEventListener('click', () => {
    navToggle.setAttribute('aria-expanded', 'false');
    primaryNav.classList.remove('is-open');
  }));

  // Live container counter shimmer
  const activeCount = $('#activeCount');
  let containers = 142890;
  setInterval(() => {
    containers += Math.floor(Math.random() * 19) - 8;
    activeCount.textContent = containers.toLocaleString('en-US');
  }, 2600);

  // Copy CLI hero
  $('#copyCliHero').addEventListener('click', async () => {
    const cmd = 'curl -fsSL orbitalgrid.world/cli | sh';
    try { await navigator.clipboard.writeText(cmd); } catch { /* offline fallback */ }
    $('#copyHeroTag').textContent = 'COPIED';
    toast('Copied installer command');
    setTimeout(() => { $('#copyHeroTag').textContent = 'COPY'; }, 1800);
  });

  // Simulate redeploy stream
  const heroTerm = $('#heroTerm');
  let deploying = false;
  $('#rerunDeploy').addEventListener('click', () => {
    if (deploying) return;
    deploying = true;
    const hash = Math.random().toString(16).slice(2, 6);
    const lines = [
      `<p><span class="t-prompt">$</span> og deploy ./model-gateway --gpu h200 --regions cgw,tyo,fra</p>`,
      `<p class="t-dim">&rsaquo; Packing OCI image (sha256:${hash}&hellip;9c4f) &mdash; 408 MB</p>`,
      `<p class="t-dim">&rsaquo; Pushing snapshot diff to 3 edge hubs&hellip;</p>`,
      `<p class="t-ok">&check; CGW-1 booted in ${160 + Math.floor(Math.random() * 28)}ms &middot; 11ms RTT</p>`,
      `<p class="t-ok">&check; TYO-2 booted in ${190 + Math.floor(Math.random() * 35)}ms &middot; 28ms RTT</p>`,
      `<p class="t-ok">&check; FRA-3 booted in ${230 + Math.floor(Math.random() * 40)}ms &middot; 96ms RTT</p>`,
      `<p><span class="t-cyan">URL</span> https://gateway-${hash}.orbitalgrid.world</p>`
    ];
    heroTerm.innerHTML = '';
    lines.forEach((html, i) => {
      setTimeout(() => {
        heroTerm.insertAdjacentHTML('beforeend', html);
        if (i === lines.length - 1) {
          deploying = false;
          toast('Simulated deployment complete');
        }
      }, i * 320);
    });
  });

  // Edge Network SVG Map
  const REGIONS = [
    { code: 'CGW-1', name: 'Chengwan Harbor', x: 635, y: 155, ping: '11 ms', gpu: '64%', stock: '48 nodes', power: 'Tidal + Solar', health: 'HEALTHY', desc: 'Primary coastal GPU & low-latency gateway cluster serving East Asia & TideMind inference traffic.' },
    { code: 'TYO-2', name: 'Tokyo Bay', x: 682, y: 132, ping: '28 ms', gpu: '79%', stock: '22 nodes', power: 'Hydro Grid', health: 'HEALTHY', desc: 'High-frequency inference hub linked directly to Pacific subsea trunk cables.' },
    { code: 'SGP-1', name: 'Singapore Core', x: 590, y: 205, ping: '42 ms', gpu: '58%', stock: '36 nodes', power: 'Solar Offset', health: 'HEALTHY', desc: 'Southeast Asia peering exchange with multi-AZ Postgres read replicas.' },
    { code: 'FRA-3', name: 'Frankfurt West', x: 422, y: 108, ping: '96 ms', gpu: '71%', stock: '31 nodes', power: '100% Wind', health: 'HEALTHY', desc: 'EU data-sovereign microVM zone featuring hardware-attested confidential compute.' },
    { code: 'SFO-1', name: 'San Francisco', x: 112, y: 128, ping: '118 ms', gpu: '84%', stock: '14 nodes', power: 'Geothermal', health: 'BUSY', desc: 'West Coast ML research zone serving batch fine-tuning and vector index workloads.' },
    { code: 'IAD-2', name: 'Ashburn East', x: 206, y: 124, ping: '136 ms', gpu: '52%', stock: '60 nodes', power: 'Nuclear + Solar', health: 'HEALTHY', desc: 'Redundant transatlantic ingress hub paired directly with FRA-3.' }
  ];

  const arcsEl = $('#mapArcs');
  const nodesEl = $('#mapNodes');
  let selectedCode = 'CGW-1';

  const arcPairs = [
    ['CGW-1', 'TYO-2'], ['CGW-1', 'SGP-1'], ['CGW-1', 'FRA-3'],
    ['TYO-2', 'SFO-1'], ['SFO-1', 'IAD-2'], ['IAD-2', 'FRA-3'], ['FRA-3', 'SGP-1']
  ];
  arcsEl.innerHTML = arcPairs.map(([a, b]) => {
    const r1 = REGIONS.find(r => r.code === a);
    const r2 = REGIONS.find(r => r.code === b);
    const mx = (r1.x + r2.x) / 2;
    const my = Math.min(r1.y, r2.y) - 34;
    return `<path d="M${r1.x} ${r1.y} Q${mx} ${my} ${r2.x} ${r2.y}"/>`;
  }).join('');

  function renderMap() {
    nodesEl.innerHTML = REGIONS.map(r => {
      const sel = r.code === selectedCode;
      const color = sel ? '#A3E635' : '#38BDF8';
      return `<g class="map-node" data-code="${r.code}" tabindex="0" role="button" aria-label="${r.name} (${r.code})">
        <circle cx="${r.x}" cy="${r.y}" r="${sel ? 16 : 10}" fill="${color}" fill-opacity="0.16"/>
        <circle class="core" cx="${r.x}" cy="${r.y}" r="${sel ? 6.5 : 4.5}" fill="${color}"/>
        <text x="${r.x}" y="${r.y + 22}" text-anchor="middle" fill="#CBD5E1" font-size="10" font-family="monospace">${r.code}</text>
      </g>`;
    }).join('');
    const cur = REGIONS.find(r => r.code === selectedCode);
    $('#regCode').textContent = cur.code;
    $('#regName').textContent = cur.name;
    $('#regDesc').textContent = cur.desc;
    $('#regPing').textContent = cur.ping;
    $('#regGpu').textContent = cur.gpu;
    $('#regStock').textContent = cur.stock;
    $('#regPower').textContent = cur.power;
    $('#regHealth').textContent = cur.health;
  }

  nodesEl.addEventListener('click', e => {
    const g = e.target.closest('.map-node');
    if (!g) return;
    selectedCode = g.dataset.code;
    renderMap();
  });
  $('#pinRegion').addEventListener('click', () => {
    toast(`Pinned ${selectedCode} as default deploy region`);
  });
  renderMap();

  // Code snippet tabs
  const SNIPPETS = {
    cli: `# Authenticate & deploy from current directory
og auth login
og apps create edge-reranker --region cgw-1
og deploy --gpu l40s --min-machines 0 --max-machines 16

# Stream live metrics
og logs --follow --region cgw-1`,
    docker: `# orbital.toml
app = "edge-reranker"
primary_region = "cgw-1"

[build]
  dockerfile = "Dockerfile.cuda"

[compute]
  gpu = "l40s"
  memory = "32gb"
  auto_stop = "suspend"

[[services]]
  internal_port = 8080
  protocol = "tcp"`,
    sdk: `import { Orbital } from "@orbitalgrid/sdk";

const og = new Orbital({ token: process.env.ORBITAL_TOKEN });

const deployment = await og.deployments.create({
  app: "edge-reranker",
  image: "ghcr.io/tidemind/reranker:v2.4",
  regions: ["cgw-1", "tyo-2", "fra-3"],
  gpu: { type: "h200", count: 2 },
});

console.log(deployment.url);`
  };
  let curTab = 'cli';
  const codeEl = $('#codeSnippet');
  codeEl.textContent = SNIPPETS[curTab];
  $$('.code-tab').forEach(btn => btn.addEventListener('click', () => {
    curTab = btn.dataset.tab;
    $$('.code-tab').forEach(b => b.classList.toggle('is-active', b === btn));
    codeEl.textContent = SNIPPETS[curTab];
  }));
  $('#copyCodeBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(SNIPPETS[curTab]); } catch { /* noop */ }
    toast('Snippet copied to clipboard');
  });

  // Pricing Calculator
  const PROFILES = {
    cpu: { price: 29, spec: '4 vCPU / 8 GB / NVMe 80 GB', tflops: 0.02 },
    l40s: { price: 189, spec: '8 vCPU / 32 GB / 1x L40S', tflops: 0.35 },
    h200: { price: 620, spec: '16 vCPU / 128 GB / 1x H200', tflops: 1.98 }
  };
  let billing = 'monthly';
  const updateCalc = () => {
    const prof = PROFILES[$('#gpuSelect').value];
    const nodes = +$('#nodeRange').value;
    const egress = +$('#egressRange').value;
    const extraEgressCost = Math.max(0, egress - 10) * 40;
    const mult = billing === 'reserved' ? 0.7 : 1;
    const total = Math.round(prof.price * nodes * mult + extraEgressCost);
    $('#profileSpec').textContent = prof.spec;
    $('#nodeVal').textContent = `${nodes} ${nodes === 1 ? 'node' : 'nodes'}`;
    $('#egressVal').textContent = `${egress} TB`;
    $('#totalPrice').textContent = total.toLocaleString('en-US');
    $('#estTflops').textContent = `${(prof.tflops * nodes).toFixed(2)} PFLOPS`;
    $('#savingNote').textContent = billing === 'reserved'
      ? 'Reserved 1-year commitment applied (-30% compute rate).'
      : 'First 10 TB egress included free every month.';
  };
  $('#gpuSelect').addEventListener('change', updateCalc);
  $('#nodeRange').addEventListener('input', updateCalc);
  $('#egressRange').addEventListener('input', updateCalc);
  $$('.bt-btn').forEach(btn => btn.addEventListener('click', () => {
    billing = btn.dataset.bill;
    $$('.bt-btn').forEach(b => b.classList.toggle('is-active', b === btn));
    updateCalc();
  }));
  updateCalc();
  $('#requestQuote').addEventListener('click', () => toast(`Draft plan saved: $${$('#totalPrice').textContent}/mo`));

  // System status cards
  const SERVICES = [
    { name: 'Anycast Edge Ingress', uptime: '99.999%', ok: true, deg: [] },
    { name: 'Firecracker Control Plane', uptime: '99.994%', ok: true, deg: [18] },
    { name: 'H200 Weight Cache Mesh', uptime: '99.981%', ok: true, deg: [9, 10] },
    { name: 'Global Postgres Replicas', uptime: '99.997%', ok: true, deg: [] }
  ];
  $('#statusGrid').innerHTML = SERVICES.map(s => `
    <article class="svc-row">
      <div class="svc-row__top">
        <strong>${s.name}</strong>
        <span class="${s.ok ? 'svc-ok' : 'svc-warn'}">OPERATIONAL</span>
      </div>
      <div class="spark" aria-hidden="true">
        ${Array.from({ length: 30 }, (_, i) => `<i class="${s.deg.includes(i) ? 'deg' : ''}"></i>`).join('')}
      </div>
      <div class="svc-row__foot mono"><span>30 days ago</span><span>${s.uptime} uptime</span><span>Today</span></div>
    </article>`).join('');

  // Modal
  const modal = $('#consoleModal');
  const openModal = (on) => { modal.hidden = !on; };
  $('#launchBtn').addEventListener('click', () => openModal(true));
  $$('[data-close]', modal).forEach(el => el.addEventListener('click', () => openModal(false)));
  $('#tokenForm').addEventListener('submit', e => {
    e.preventDefault();
    const ws = $('#wsInput').value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const rand = Math.random().toString(36).slice(2, 18);
    const out = $('#tokenOut');
    out.hidden = false;
    out.textContent = `OG_TOKEN=og_live_${ws}_${rand}`;
    toast('Mock token generated');
  });
})();
