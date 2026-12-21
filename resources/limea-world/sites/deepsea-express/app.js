/* 深海快递 DEEP SEA EXPRESS · 运单查询 / 运费估算 / 跨站传送门。纯原生 JS，无依赖、无网络请求。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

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

  /* 1. 运单查询 */
  var ORDERS = {
    DS3282026: {
      status: '运输中', tone: 'moving', to: '珊瑚岛', etaLabel: '预计送达', eta: '今天 15:00 前',
      item: '一箱白鲸汽水（玻璃瓶装）', courier: '深海小蓝',
      steps: [
        { state: 'done', title: '已揽收', time: '今天 08:12', place: '青柠港揽收点', desc: '深海小蓝已接单，气泡防震包装已就位。' },
        { state: 'done', title: '已发出', time: '今天 09:40', place: '澄湾总仓 → 旧码头分拣中心', desc: '经海底隧道专线转运，全程恒温。' },
        { state: 'done', title: '运输中', time: '今天 11:05', place: '深海航线 3 号艇', desc: '正在穿过珊瑚湾，预计 13:20 靠岸。' },
        { state: 'active', title: '派送中', time: '今天 13:20', place: '珊瑚岛配送站', desc: '快递员正在赶来的路上，请保持活人感接听电话。' }
      ]
    },
    DS0520328: {
      status: '已签收', tone: 'done', to: '灯塔岛', etaLabel: '签收时间', eta: '昨天 16:40',
      item: '两罐夜猫子冷酿咖啡豆', courier: '深海小蓝',
      steps: [
        { state: 'done', title: '已揽收', time: '昨天 09:05', place: '旧码头揽收点', desc: '包裹称重 1.2 kg，气泡膜裹了两层。' },
        { state: 'done', title: '已发出', time: '昨天 10:20', place: '旧码头分拣中心', desc: '搭上上午第一班深海快艇。' },
        { state: 'done', title: '运输中', time: '昨天 13:50', place: '灯塔岛码头', desc: '靠岸后由岛上的三轮车接力配送。' },
        { state: 'done', title: '已签收', time: '昨天 16:40', place: '灯塔岛 · 灯塔民宿前台', desc: '由民宿老板代签，已拍照留档。' }
      ]
    }
  };
  var trackForm = $('track-form'), trackInput = $('track-input'), trackSample = $('track-sample'), trackResult = $('track-result');

  function renderTrack(number, order) {
    var steps = order.steps.map(function (step) {
      return '<li class="step is-' + step.state + '">' +
        '<span class="step-dot" aria-hidden="true"></span>' +
        '<div class="step-body">' +
          '<div class="step-head"><strong>' + step.title + '</strong><time>' + step.time + '</time></div>' +
          '<p class="step-place">' + step.place + '</p>' +
          '<p class="step-desc">' + step.desc + '</p>' +
        '</div></li>';
    }).join('');
    trackResult.innerHTML =
      '<div class="track-summary">' +
        '<span class="track-status is-' + order.tone + '"><span class="pulse-dot" aria-hidden="true"></span>' + order.status + '</span>' +
        '<dl class="track-meta">' +
          '<div><dt>运单号</dt><dd>' + number + '</dd></div>' +
          '<div><dt>目的地</dt><dd>' + order.to + '</dd></div>' +
          '<div><dt>' + order.etaLabel + '</dt><dd>' + order.eta + '</dd></div>' +
        '</dl>' +
        '<p class="track-item">包裹内容：' + order.item + ' · 配送员：' + order.courier + '</p>' +
      '</div>' +
      '<ol class="timeline">' + steps + '</ol>';
    trackResult.classList.remove('is-empty', 'is-error');
    trackResult.classList.add('has-result');
  }

  function renderTrackError(raw) {
    var tip = raw
      ? '「' + escapeHtml(raw) + '」不在深海航线上。单号以 DS 开头、后接 7 位数字，可以试试 DS3282026 或 DS0520328。'
      : '先输入一个运单号，或者点一下“填入示例单号”。';
    trackResult.innerHTML = '<div class="track-error"><strong>没查到这个单号</strong><p>' + tip + '</p></div>';
    trackResult.classList.remove('is-empty', 'has-result', 'is-error');
    void trackResult.offsetWidth;
    trackResult.classList.add('is-error');
  }

  function queryTrack() {
    if (!trackInput || !trackResult) return;
    var raw = trackInput.value.trim().toUpperCase();
    if (ORDERS[raw]) renderTrack(raw, ORDERS[raw]);
    else renderTrackError(raw);
  }

  if (trackForm) {
    trackForm.addEventListener('submit', function (event) {
      event.preventDefault();
      queryTrack();
    });
  }
  if (trackSample) {
    trackSample.addEventListener('click', function () {
      if (!trackInput) return;
      trackInput.value = 'DS3282026';
      queryTrack();
      showToast('已填入示例单号 DS3282026，深海小蓝正在珊瑚湾上。');
    });
  }

  /* 2. 运费估算 */
  var ISLANDS = {
    '青柠港本岛': { km: 0, eta: '当日达（17:00 前下单）' },
    '旧码头': { km: 2, eta: '当日达（18:00 前下单）' },
    '灯塔岛': { km: 6, eta: '次日达' },
    '珊瑚岛': { km: 12, eta: '次日达' },
    '鲸鱼湾': { km: 20, eta: '1–2 天' },
    '云顶岛': { km: 28, eta: '2 天左右' }
  };
  var quoteForm = $('quote-form'), quoteIsland = $('quote-island'), quoteWeight = $('quote-weight');
  var quoteWeightOut = $('quote-weight-out'), quotePrice = $('quote-price'), quoteEta = $('quote-eta');
  var quoteBreakdown = $('quote-breakdown'), quoteTip = $('quote-tip');

  function quoteRow(label, value, isTotal) {
    return '<li' + (isTotal ? ' class="is-total"' : '') + '><span>' + label + '</span><strong>' + value + '</strong></li>';
  }

  function updateQuote(bump) {
    if (!quoteIsland || !quoteWeight) return;
    var island = ISLANDS[quoteIsland.value] || ISLANDS['青柠港本岛'];
    var weight = parseFloat(quoteWeight.value) || 1;
    var extraKg = Math.max(0, Math.ceil(weight) - 1);
    var base = 6, extra = extraKg * 1.5, distance = island.km * 0.8;
    var total = base + extra + distance;
    if (quoteWeightOut) quoteWeightOut.textContent = weight.toFixed(1) + ' kg';
    if (quoteEta) quoteEta.textContent = island.eta;
    if (quotePrice) {
      quotePrice.textContent = '¥' + total.toFixed(2);
      if (bump !== false) {
        quotePrice.classList.remove('is-bump');
        void quotePrice.offsetWidth;
        quotePrice.classList.add('is-bump');
      }
    }
    if (quoteBreakdown) {
      quoteBreakdown.innerHTML =
        quoteRow('首重（1 kg 内）', '¥' + base.toFixed(2)) +
        quoteRow('续重（' + extraKg + ' kg × ¥1.50）', '¥' + extra.toFixed(2)) +
        quoteRow('海岛里程费（' + island.km + ' km × ¥0.80）', '¥' + distance.toFixed(2)) +
        quoteRow('合计', '¥' + total.toFixed(2), true);
    }
    if (quoteTip) {
      if (island.km >= 20) quoteTip.textContent = '云顶岛和鲸鱼湾班次较少，建议提前一天下单，快递员会和你约好时段。';
      else if (weight > 10) quoteTip.textContent = '超过 10 kg 的大件，快递员出发前会先打电话确认上门时间。';
      else quoteTip.textContent = '气泡防震包装免费，玻璃瓶汽水也能安心上路。';
    }
  }

  if (quoteForm) {
    quoteForm.addEventListener('submit', function (event) { event.preventDefault(); });
    quoteForm.addEventListener('change', function () { updateQuote(true); });
    quoteForm.addEventListener('input', function () { updateQuote(true); });
    updateQuote(false);
  }

  /* 3. 页头滚动阴影 */
  var header = $('site-header');
  function onScroll() { if (header) header.classList.toggle('is-scrolled', window.scrollY > 8); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
})();
