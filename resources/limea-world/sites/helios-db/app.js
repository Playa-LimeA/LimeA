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

  $('#startBtn').addEventListener('click', () => toast('Sandbox project ready: db.heliosdb.world'));

  // SQL Studio
  const QUERIES = {
    stations: {
      file: 'harbor_stations.sql',
      sql: `SELECT id, zone, temp_c, wind_kt, status\nFROM public.stations\nWHERE status = 'online'\nORDER BY id ASC;`,
      cols: ['id', 'zone', 'temp_c', 'wind_kt', 'status'],
      rows: [
        ['CGW-01', 'Lighthouse Cape', '24.1', '8.2', 'online'],
        ['CGW-02', 'Lime Harbor', '24.4', '6.5', 'online'],
        ['CGW-03', 'Old Pier', '23.9', '9.1', 'online'],
        ['CGW-04', 'University Hill', '23.2', '5.0', 'online']
      ],
      ms: '1.4 ms'
    },
    latency: {
      file: 'edge_latency.sql',
      sql: `SELECT region, p50_ms, p95_ms, req_per_sec\nFROM public.edge_metrics\nORDER BY p95_ms ASC\nLIMIT 5;`,
      cols: ['region', 'p50_ms', 'p95_ms', 'req_per_sec'],
      rows: [
        ['cgw-1', '4.2', '11.1', '14,820'],
        ['tyo-2', '12.6', '28.4', '22,190'],
        ['sgp-1', '19.8', '42.0', '9,410'],
        ['fra-3', '41.3', '96.2', '18,650'],
        ['sfo-1', '54.0', '118.5', '12,040']
      ],
      ms: '2.1 ms'
    },
    deploys: {
      file: 'recent_deploys.sql',
      sql: `SELECT sha, service, region, boot_ms, state\nFROM public.deployments\nORDER BY created_at DESC\nLIMIT 4;`,
      cols: ['sha', 'service', 'region', 'boot_ms', 'state'],
      rows: [
        ['9f4a21', 'tidemind-gw', 'cgw-1', '172', 'READY'],
        ['3c88e0', 'kestrel-ingest', 'fra-3', '241', 'READY'],
        ['7ab102', 'patchnote-api', 'tyo-2', '198', 'READY'],
        ['1d55c9', 'harbor-sync', 'cgw-1', '165', 'READY']
      ],
      ms: '0.9 ms'
    }
  };
  let curQ = 'stations';
  function runQuery(key) {
    const q = QUERIES[key];
    $('#sqlMeta').textContent = `${q.file} · read-only`;
    $('#sqlCode').textContent = q.sql;
    $('#rowCount').textContent = `${q.rows.length} rows returned`;
    $('#execTime').textContent = q.ms;
    $('#resultTable').innerHTML =
      `<thead><tr>${q.cols.map(c => `<th>${c}</th>`).join('')}</tr></thead>` +
      `<tbody>${q.rows.map(r => `<tr>${r.map(v => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody>`;
  }
  $$('.q-btn').forEach(btn => btn.addEventListener('click', () => {
    curQ = btn.dataset.q;
    $$('.q-btn').forEach(b => b.classList.toggle('is-active', b === btn));
    runQuery(curQ);
  }));
  $('#runSqlBtn').addEventListener('click', () => {
    runQuery(curQ);
    toast(`Executed ${QUERIES[curQ].file} in ${QUERIES[curQ].ms}`);
  });
  runQuery(curQ);

  // Realtime stream
  const rtLog = $('#rtLog');
  let streaming = true;
  const SERVICES = ['tidemind-gw', 'kestrel-ingest', 'patchnote-api', 'harbor-sync'];
  function pushEvent() {
    const op = Math.random() > 0.45 ? 'INSERT' : 'UPDATE';
    const svc = SERVICES[Math.floor(Math.random() * SERVICES.length)];
    const boot = 150 + Math.floor(Math.random() * 90);
    const ts = new Date().toTimeString().slice(0, 8);
    const div = document.createElement('div');
    div.className = `rt-entry ${op === 'UPDATE' ? 'upd' : ''}`;
    div.textContent = `[${ts}] ${op} deployments { service: "${svc}", boot_ms: ${boot}, state: "READY" }`;
    rtLog.prepend(div);
    if (rtLog.children.length > 10) rtLog.lastChild.remove();
  }
  pushEvent(); pushEvent();
  setInterval(() => { if (streaming) pushEvent(); }, 2200);
  $('#rtToggle').addEventListener('click', () => {
    streaming = !streaming;
    $('#rtToggle').textContent = streaming ? 'Pause stream' : 'Resume stream';
    $('#rtDot').classList.toggle('is-paused', !streaming);
    $('#rtStatus').textContent = streaming ? 'SUBSCRIBED · public:deployments' : 'PAUSED · buffered';
  });
  $('#rtClear').addEventListener('click', () => { rtLog.innerHTML = ''; });

  // Branching switcher
  const BRANCHES = {
    main: { env: 'Production', host: 'pg-prod.heliosdb.world', size: '142 GB', status: 'Healthy · 0 lag' },
    staging: { env: 'Pre-release', host: 'pg-stg.heliosdb.world', size: '18 GB', status: 'Synced 4m ago' },
    pr42: { env: 'Preview PR #42', host: 'pg-pr42.heliosdb.world', size: '1.2 GB (CoW)', status: 'Active · TTL 7d' }
  };
  function renderBranch(key) {
    const b = BRANCHES[key];
    $('#branchCard').innerHTML = `
      <div><dt>ENVIRONMENT</dt><dd>${b.env}</dd></div>
      <div><dt>ENDPOINT</dt><dd style="color:var(--green)">${b.host}</dd></div>
      <div><dt>STORAGE</dt><dd>${b.size}</dd></div>
      <div><dt>STATUS</dt><dd>${b.status}</dd></div>`;
  }
  $$('.br-btn').forEach(btn => btn.addEventListener('click', () => {
    $$('.br-btn').forEach(b => b.classList.toggle('is-active', b === btn));
    renderBranch(btn.dataset.br);
  }));
  renderBranch('main');
})();
