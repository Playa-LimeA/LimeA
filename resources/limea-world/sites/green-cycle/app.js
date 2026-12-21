/* 青柠单车 LIME CYCLE · 站点地图 / 扫码开锁模拟 / 跨站传送门。纯原生 JS，无依赖、无网络请求。 */
(function () {
  'use strict';

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function $(id) { return document.getElementById(id); }

  /* 轻提示 */
  var toastEl = $('toast'), toastTimer = null;
  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('is-visible'); }, 2800);
  }

  /* 跨站传送门：拦截点击，交给宿主处理 */
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host;
    document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host: host, label: link.textContent.trim() } }));
    if (window.parent !== window) window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
    showToast('已拦截前往 ' + host + ' 的传送门');
  });

  /* 1. 站点地图 */
  var STATIONS = {
    '青柠港': { bikes: 8, meters: 120, tags: ['刚补过车', '下船就能骑'], note: '下船抬头就能看见，沿着滨海路一路向北，海风管够。' },
    '海风广场': { bikes: 14, meters: 350, tags: ['潮汐调度点', '车况很夯'], note: '广场东侧遮阳棚下，车况最整齐的一排，新手友好。' },
    '澄湾大学': { bikes: 6, meters: 800, tags: ['学生优惠', '下课就抢光'], note: '下课铃一响就被扫走一半，建议错峰，或者跑快一点。' },
    '旧码头': { bikes: 9, meters: 1200, tags: ['渔市旁边', '车筐能装'], note: '买完海鲜顺一辆，车筐刚好放得下一袋蛤蜊和两把小葱。' },
    '灯塔景区': { bikes: 5, meters: 2400, tags: ['观景路线', '周末热门'], note: '骑上灯塔坡的最后一段，海风会从背后替你推一把。' }
  };
  var stationCard = $('station-card'), rideStation = $('ride-station'), currentStation = '海风广场';
  var pins = Array.prototype.slice.call(document.querySelectorAll('.pin'));

  function formatDistance(m) { return m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m'; }

  function renderStation(name) {
    var st = STATIONS[name];
    if (!st || !stationCard) return;
    var walk = Math.max(1, Math.round(st.meters / 75));
    var tags = st.tags.map(function (t) { return '<span class="tag">' + t + '</span>'; }).join('');
    stationCard.innerHTML =
      '<p class="card-kicker">STATION · ' + name + '站</p>' +
      '<h3 class="station-name">' + name + '<span>站</span></h3>' +
      '<div class="station-count"><strong>' + st.bikes + '</strong><span>辆可用<br>青柠单车</span></div>' +
      '<p class="station-note">' + st.note + '</p>' +
      '<div class="tag-row">' + tags + '</div>' +
      '<dl class="station-facts">' +
        '<div><dt>距你</dt><dd>' + formatDistance(st.meters) + '</dd></div>' +
        '<div><dt>步行约</dt><dd>' + walk + ' 分钟</dd></div>' +
        '<div><dt>车况</dt><dd>' + (st.bikes >= 8 ? '很夯' : '够骑') + '</dd></div>' +
      '</dl>' +
      '<button class="btn btn-primary btn-wide" type="button" data-ride-station="' + name + '">在这里开锁</button>';
    if (rideStation) rideStation.textContent = name + '站 · ' + st.bikes + ' 辆可用';
  }

  function selectStation(name) {
    if (!STATIONS[name]) return;
    currentStation = name;
    pins.forEach(function (pin) {
      var active = pin.getAttribute('data-station') === name;
      pin.classList.toggle('is-active', active);
      pin.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    renderStation(name);
  }

  pins.forEach(function (pin) {
    pin.addEventListener('click', function () { selectStation(pin.getAttribute('data-station')); });
  });

  if (stationCard) {
    stationCard.addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('[data-ride-station]') : null;
      if (!btn) return;
      selectStation(btn.getAttribute('data-ride-station'));
      showToast('已选定「' + currentStation + '站」，扫码开锁就能出发。');
      var scan = $('scan');
      if (scan) scan.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    });
  }
  selectStation(currentStation);

  /* 2. 扫码开锁与计时计费 */
  var scanner = $('scanner'), scanBtn = $('scan-btn'), scanStatus = $('scan-status'), scanProgress = $('scan-progress');
  var endBtn = $('end-ride'), resetBtn = $('reset-ride'), timerEl = $('ride-timer'), feeEl = $('ride-fee');
  var stateEl = $('ride-state'), noteEl = $('ride-note');

  var BASE_FEE = 1.5, FREE_SECONDS = 30 * 60, BLOCK_SECONDS = 15 * 60, BLOCK_FEE = 0.5;
  var STATE_LABELS = { idle: '等待扫码', scanning: '正在开锁', riding: '骑行中', done: '行程结束' };
  var state = 'idle', elapsed = 0, scanTimers = [], tickTimer = null;

  function calcFee(seconds) {
    if (seconds <= FREE_SECONDS) return BASE_FEE;
    return BASE_FEE + Math.ceil((seconds - FREE_SECONDS) / BLOCK_SECONDS) * BLOCK_FEE;
  }

  function formatTime(total) {
    var h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    var mm = String(m).padStart(2, '0'), ss = String(s).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  function formatYuan(value) { return '¥' + value.toFixed(2); }

  function updateRideDisplay() {
    if (timerEl) timerEl.textContent = formatTime(elapsed);
    if (feeEl) feeEl.textContent = formatYuan(calcFee(elapsed));
  }

  function setState(next) {
    state = next;
    if (stateEl) stateEl.textContent = STATE_LABELS[next];
    if (scanBtn) {
      scanBtn.disabled = next !== 'idle';
      scanBtn.textContent = next === 'scanning' ? '正在识别…' : next === 'riding' ? '已开锁 · 骑行中' : '扫码开锁';
    }
    if (endBtn) endBtn.disabled = next !== 'riding';
    if (resetBtn) resetBtn.hidden = next !== 'done';
    if (scanner) {
      scanner.classList.toggle('is-scanning', next === 'scanning');
      scanner.classList.toggle('is-unlocked', next === 'riding' || next === 'done');
    }
  }

  function stopTick() { if (tickTimer) { clearInterval(tickTimer); tickTimer = null; } }

  function startRide() {
    elapsed = 0;
    setState('riding');
    if (scanStatus) scanStatus.textContent = '咔哒——开锁成功，出发！';
    if (noteEl) noteEl.textContent = '已开始计时，30 分钟内都是 ¥1.50。骑慢一点，看看海。';
    updateRideDisplay();
    stopTick();
    tickTimer = setInterval(function () { elapsed += 1; updateRideDisplay(); }, 1000);
  }

  function startScan() {
    if (state !== 'idle') return;
    scanTimers.forEach(clearTimeout);
    scanTimers = [];
    elapsed = 0;
    setState('scanning');
    if (feeEl) feeEl.textContent = '—';
    if (noteEl) noteEl.textContent = '正在和车锁对暗号，请稍等两三秒。';
    if (scanProgress) {
      scanProgress.style.width = '0%';
      void scanProgress.offsetWidth;
      scanProgress.style.width = '100%';
    }
    if (scanStatus) scanStatus.textContent = '正在识别青柠码…';
    if (!reduceMotion) {
      [{ at: 800, text: '正在唤醒车锁…' }, { at: 1600, text: '咔哒，正在开锁…' }].forEach(function (stage) {
        scanTimers.push(setTimeout(function () { if (scanStatus) scanStatus.textContent = stage.text; }, stage.at));
      });
    }
    scanTimers.push(setTimeout(startRide, reduceMotion ? 500 : 2400));
  }

  function endRide() {
    if (state !== 'riding') return;
    stopTick();
    var fee = calcFee(elapsed);
    setState('done');
    if (scanStatus) scanStatus.textContent = '行程已结束，车锁已合上，下次再吹海风。';
    if (noteEl) noteEl.textContent = '本次骑行 ' + formatTime(elapsed) + '，费用 ' + formatYuan(fee) + '，已从青柠信用免押扣款。';
    if (feeEl) feeEl.textContent = formatYuan(fee);
    showToast('行程结束：骑行 ' + formatTime(elapsed) + '，本次 ' + formatYuan(fee) + '。');
  }

  function resetRide() {
    stopTick();
    scanTimers.forEach(clearTimeout);
    scanTimers = [];
    elapsed = 0;
    setState('idle');
    if (scanProgress) scanProgress.style.width = '0%';
    if (scanStatus) scanStatus.textContent = '把青柠码放进取景框，然后点下面的按钮。';
    if (noteEl) noteEl.textContent = '扫码开锁后开始计时，30 分钟内都是 ¥1.50。';
    if (timerEl) timerEl.textContent = '00:00';
    if (feeEl) feeEl.textContent = '¥0.00';
  }

  if (scanBtn) scanBtn.addEventListener('click', startScan);
  if (endBtn) endBtn.addEventListener('click', endRide);
  if (resetBtn) resetBtn.addEventListener('click', resetRide);

  /* 3. 页头滚动阴影 */
  var header = $('site-header');
  function onScroll() { if (header) header.classList.toggle('is-scrolled', window.scrollY > 8); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
})();
