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
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2200);
  };

  // Hardware Catalog
  const UNITS = {
    k01: {
      code: 'K-01', name: 'K-01 Field Deck', price: '$649', stock: '14 slots remaining',
      desc: 'Linux-native portable workstation with mechanical low-profile switches, e-ink secondary strip, and 18-hour removable LiFePO4 pack.',
      specs: [
        ['Chassis', '6061-T6 Raw Anodized'], ['SoC', '8-Core ARMv9 @ 2.8 GHz'],
        ['Display', '7.2" OLED + 2" E-Ink'], ['Battery', '6200 mAh Removable'],
        ['I/O', 'Dual USB4, 3.5mm Balanced'], ['Weight', '610 g']
      ]
    },
    k02: {
      code: 'K-02', name: 'K-02 Pocket Synth', price: '$299', stock: '38 slots remaining',
      desc: 'Dual-oscillator FM & wavetable synthesizer with optical encoders, internal condenser mic, and 6-track step sequencer.',
      specs: [
        ['Engine', '48 kHz / 24-bit Floating DSP'], ['Polyphony', '12 Voices Stereo'],
        ['Encoders', '2x Detented Optical'], ['Connectivity', 'MIDI TRS-A, Line In/Out'],
        ['Battery', '22 hrs via USB-C PD'], ['Weight', '240 g']
      ]
    },
    k03: {
      code: 'K-03', name: 'K-03 Sensor Pod', price: '$189', stock: '62 slots remaining',
      desc: 'IP67 solar-charged environmental node measuring wind, barometric pressure, air particulates, and ambient dB with LoRaWAN uplink.',
      specs: [
        ['Ingress', 'IP67 Gasket Sealed'], ['Radio', 'LoRa 915 MHz + BLE 5.4'],
        ['Sensors', 'Temp, Baro, PM2.5, Wind'], ['Power', 'Mono-Si Solar + Supercap'],
        ['Firmware', 'Open Rust / No-std'], ['Weight', '195 g']
      ]
    }
  };

  function renderUnit(key) {
    const u = UNITS[key];
    $('#unitCode').textContent = u.code;
    $('#unitName').textContent = u.name;
    $('#unitPrice').textContent = u.price;
    $('#unitDesc').textContent = u.desc;
    $('#unitStock').textContent = u.stock;
    $('#specsTable').innerHTML = u.specs.map(([k, v]) => `
      <dl class="spec-cell"><dt>${k}</dt><dd>${v}</dd></dl>`).join('');
    $('#resModel').value = u.name;
  }
  $$('#unitTabs .unit-tab').forEach(btn => btn.addEventListener('click', () => {
    $$('#unitTabs .unit-tab').forEach(b => b.classList.toggle('is-active', b === btn));
    renderUnit(btn.dataset.unit);
  }));
  renderUnit('k01');

  // Web Audio Synth + Canvas Scope
  const NOTES = [
    { label: 'C4', freq: 261.63 }, { label: 'D4', freq: 293.66 },
    { label: 'E4', freq: 329.63 }, { label: 'G4', freq: 392.00 },
    { label: 'A4', freq: 440.00 }, { label: 'C5', freq: 523.25 },
    { label: 'D5', freq: 587.33 }, { label: 'E5', freq: 659.25 }
  ];
  let wave = 'sine';
  let audioCtx = null;
  let activeFreq = 0;
  let activeAmp = 0;
  let phase = 0;

  $$('.wave-btn').forEach(btn => btn.addEventListener('click', () => {
    wave = btn.dataset.wave;
    $$('.wave-btn').forEach(b => b.classList.toggle('is-active', b === btn));
  }));

  const padGrid = $('#padGrid');
  padGrid.innerHTML = NOTES.map(n => `
    <button class="pad" type="button" data-freq="${n.freq}" data-label="${n.label}">
      <strong>${n.label}</strong>
      <span>${Math.round(n.freq)}Hz</span>
    </button>`).join('');

  function playTone(freq, label, btn) {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.56);
    } catch { /* audio blocked fallback */ }
    activeFreq = freq;
    activeAmp = 1;
    $('#lastNote').textContent = `TRIG ${label} · ${Math.round(freq)} Hz · ${wave.toUpperCase()}`;
    btn.classList.add('is-hit');
    setTimeout(() => btn.classList.remove('is-hit'), 160);
  }
  padGrid.addEventListener('click', e => {
    const b = e.target.closest('.pad');
    if (b) playTone(+b.dataset.freq, b.dataset.label, b);
  });

  // Oscilloscope loop
  const canvas = $('#scopeCanvas');
  const ctx = canvas.getContext('2d');
  function drawScope() {
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#0D0D0D';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#1F1F1F';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2);
    ctx.stroke();

    ctx.strokeStyle = '#FF4D00';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    const cycles = activeFreq ? (activeFreq / 110) : 1.5;
    const amp = (h * 0.34) * Math.max(activeAmp, 0.04);
    for (let x = 0; x < w; x++) {
      const t = (x / w) * Math.PI * 2 * cycles + phase;
      let sample = Math.sin(t);
      if (wave === 'square') sample = sample >= 0 ? 0.85 : -0.85;
      else if (wave === 'triangle') sample = (2 / Math.PI) * Math.asin(sample);
      const y = h / 2 - sample * amp;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    phase += activeFreq ? 0.14 : 0.03;
    activeAmp *= 0.96;
    requestAnimationFrame(drawScope);
  }
  drawScope();

  // Firmware Releases
  const RELEASES = [
    { ver: 'v2.4.1', type: 'stable', date: '2026-12-14', title: 'K-01 E-Ink Partial Refresh & Battery Telemetry', desc: 'Reduced idle panel power draw by 28% and exposed charge cycles cleanly over sysfs.' },
    { ver: 'v2.5.0-rc2', type: 'beta', date: '2026-12-09', title: 'K-02 Granular Tape Delay Engine', desc: 'Adds stereo ping-pong delay with encoder-mapped wow & flutter modulation.' },
    { ver: 'v1.9.0', type: 'stable', date: '2026-11-28', title: 'K-03 Sub-GHz Mesh Forwarding', desc: 'Enables multi-hop LoRaWAN relay between coastal sensor pods up to 6.2 km apart.' },
    { ver: 'v2.4.0', type: 'stable', date: '2026-11-12', title: 'Zero-Copy USB Audio Class 2.0', desc: 'Stream 8 discrete channels directly into any DAW without proprietary drivers.' }
  ];
  function renderFw(filter) {
    const list = RELEASES.filter(r => filter === 'all' || r.type === filter);
    $('#fwList').innerHTML = list.map(r => `
      <article class="fw-item">
        <div class="fw-ver mono">${r.ver}<br><small class="muted">${r.date}</small></div>
        <span class="fw-tag mono ${r.type}">${r.type}</span>
        <div class="fw-body"><h3>${r.title}</h3><p>${r.desc}</p></div>
      </article>`).join('');
  }
  $$('#fwFilter .unit-tab').forEach(btn => btn.addEventListener('click', () => {
    $$('#fwFilter .unit-tab').forEach(b => b.classList.toggle('is-active', b === btn));
    renderFw(btn.dataset.fw);
  }));
  renderFw('all');

  // Reservation modal
  const modal = $('#resModal');
  const openModal = (on) => { modal.hidden = !on; };
  $('#reserveTopBtn').addEventListener('click', () => openModal(true));
  $('#reserveUnitBtn').addEventListener('click', () => openModal(true));
  $$('[data-close]', modal).forEach(el => el.addEventListener('click', () => openModal(false)));
  $('#resForm').addEventListener('submit', e => {
    e.preventDefault();
    const id = 'KSL-' + Math.floor(10000 + Math.random() * 89999);
    const model = $('#resModel').value;
    const out = $('#resTicket');
    out.hidden = false;
    out.textContent = `TICKET ${id} · Reserved: ${model}`;
    toast(`Queue ticket ${id} issued`);
  });
})();
