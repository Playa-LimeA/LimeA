/* 澄湾气象台 · 交互脚本（纯原生，无依赖、无网络请求） */
(function () {
  'use strict';

  var DAYS = [
    { name: '今天', day: 328, temp: 24, feel: 25, hi: 26, lo: 19, wind: '海风 3 级', humidity: '62%', uv: '中等', visibility: '18 km', note: '海面能见度极佳，适合下班后绕去海边走一圈。' },
    { name: '明天', day: 329, temp: 25, feel: 26, hi: 27, lo: 20, wind: '海风 2 级', humidity: '58%', uv: '较强', visibility: '20 km', note: '第 329 天，仍晴。洗晒、散步、发呆，统统适宜。' },
    { name: '周三', day: 330, temp: 26, feel: 27, hi: 28, lo: 21, wind: '东南风 2 级', humidity: '60%', uv: '较强', visibility: '19 km', note: '云量 5%，剩下的 95% 留给太阳。' },
    { name: '周四', day: 331, temp: 25, feel: 26, hi: 27, lo: 20, wind: '海风 3 级', humidity: '63%', uv: '中等', visibility: '17 km', note: '午后海风准时到岗，体感比数字更舒服。' },
    { name: '周五', day: 332, temp: 23, feel: 23, hi: 25, lo: 18, wind: '海风 4 级', humidity: '66%', uv: '中等', visibility: '16 km', note: '风稍大一点，外套可以带上，伞就不必了。' },
    { name: '周六', day: 333, temp: 24, feel: 25, hi: 26, lo: 19, wind: '海风 3 级', humidity: '61%', uv: '较强', visibility: '18 km', note: '周末晴，沙滩、冰汽水和好心情均已就位。' },
    { name: '周日', day: 334, temp: 25, feel: 26, hi: 27, lo: 20, wind: '南风 2 级', humidity: '59%', uv: '较强', visibility: '20 km', note: '下周天气正在审核中，目前意见高度一致：晴。' }
  ];

  var SUN_ICON = '<svg class="wx wx--sm" viewBox="0 0 64 64" aria-hidden="true">' +
    '<circle cx="32" cy="32" r="13" fill="#FFD166"/>' +
    '<g class="wx__rays" stroke="#FFD166" stroke-width="4.5" stroke-linecap="round" fill="none">' +
    '<path d="M32 6v8M32 50v8M6 32h8M50 32h8M13.6 13.6l5.7 5.7M44.7 44.7l5.7 5.7M50.4 13.6l-5.7 5.7M19.3 44.7l-5.7 5.7"/></g></svg>';

  function $(id) {
    return document.getElementById(id);
  }

  function setText(node, text) {
    if (node) node.textContent = text;
  }

  var reduceMotion = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };

  /* ---------- 轻提示与跨站链接拦截 ---------- */
  var toast = $('toast');
  var toastTimer = null;

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.classList.remove('is-visible');
    }, 3000);
  }

  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host;
    var label = (link.textContent || host).trim();
    document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host: host, label: label } }));
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
    }
    showToast('已拦截前往 ' + host + ' 的传送门');
  });

  /* ---------- 顶部详情 ---------- */
  var el = {
    card: $('nowCard'), day: $('detailDay'), streak: $('detailStreak'), temp: $('detailTemp'),
    feel: $('detailFeel'), range: $('detailRange'), wind: $('statWind'), humidity: $('statHumidity'),
    uv: $('statUv'), visibility: $('statVisibility'), note: $('detailNote')
  };
  var dayList = $('dayList');
  var chartBody = $('chartBody');
  var dayButtons = [], chartDots = [], chartLabels = [];
  var focusDot = null;
  var current = -1;

  function chartY(temp) {
    return 170 - (temp - 16) * 10.5;
  }

  function buildChart() {
    if (!chartBody) return;
    var high = [], low = [], html = '';

    DAYS.forEach(function (d, i) {
      var x = 50 + i * 100;
      high.push(x + ',' + chartY(d.hi).toFixed(1));
      low.push(x + ',' + chartY(d.lo).toFixed(1));
    });

    html += '<path class="chart__area" d="M' + high.join(' L') + ' L650 192 L50 192 Z"/>';
    html += '<polyline class="chart__line chart__line--low" points="' + low.join(' ') + '"/>';
    html += '<polyline class="chart__line chart__line--high" points="' + high.join(' ') + '"/>';

    DAYS.forEach(function (d, i) {
      var x = 50 + i * 100;
      var yh = chartY(d.hi).toFixed(1);
      var yl = chartY(d.lo).toFixed(1);
      html += '<circle class="chart__dot chart__dot--low" cx="' + x + '" cy="' + yl + '" r="4.5"/>';
      html += '<circle class="chart__dot" cx="' + x + '" cy="' + yh + '" r="5"/>';
      html += '<text class="chart__label" x="' + x + '" y="' + (chartY(d.hi) - 14).toFixed(1) + '">' + d.hi + '°</text>';
      html += '<text class="chart__day" x="' + x + '" y="213">' + d.name + '</text>';
    });

    html += '<circle class="chart__focus" cx="50" cy="' + chartY(DAYS[0].hi).toFixed(1) + '" r="8.5"/>';
    chartBody.innerHTML = html;
    chartDots = Array.prototype.slice.call(chartBody.querySelectorAll('.chart__dot:not(.chart__dot--low)'));
    chartLabels = Array.prototype.slice.call(chartBody.querySelectorAll('.chart__label'));
    focusDot = chartBody.querySelector('.chart__focus');
  }

  function buildDays() {
    if (!dayList) return;
    dayList.innerHTML = DAYS.map(function (d, i) {
      return '<button type="button" class="day" data-day="' + i + '" aria-pressed="false">' +
        '<span class="day__name">' + d.name + '</span><span class="day__streak">第 ' + d.day + ' 天</span>' + SUN_ICON +
        '<span class="day__temps"><strong>' + d.hi + '°</strong><span>' + d.lo + '°</span></span></button>';
    }).join('');
    dayButtons = Array.prototype.slice.call(dayList.querySelectorAll('.day'));
    dayList.addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('.day') : null;
      if (btn) selectDay(Number(btn.dataset.day));
    });
  }

  function selectDay(index) {
    var d = DAYS[index];
    if (!d || index === current) return;
    current = index;

    setText(el.day, d.name);
    setText(el.streak, '连续第 ' + d.day + ' 个晴天');
    setText(el.temp, String(d.temp));
    setText(el.feel, '体感 ' + d.feel + '°C');
    setText(el.range, '最高 ' + d.hi + '°C · 最低 ' + d.lo + '°C');
    setText(el.wind, d.wind);
    setText(el.humidity, d.humidity);
    setText(el.uv, d.uv);
    setText(el.visibility, d.visibility);
    setText(el.note, d.note);

    dayButtons.forEach(function (btn, i) {
      btn.classList.toggle('is-active', i === index);
      btn.setAttribute('aria-pressed', String(i === index));
    });
    chartDots.forEach(function (dot, i) {
      dot.classList.toggle('is-active', i === index);
    });
    chartLabels.forEach(function (label, i) {
      label.classList.toggle('is-active', i === index);
    });

    if (focusDot) {
      focusDot.setAttribute('cx', String(50 + index * 100));
      focusDot.setAttribute('cy', chartY(d.hi).toFixed(1));
    }
    if (el.card && !reduceMotion.matches) {
      el.card.classList.remove('is-switching');
      void el.card.offsetWidth;
      el.card.classList.add('is-switching');
    }
  }

  /* ---------- 连续晴天计数动画 ---------- */
  var streakCount = $('streakCount');
  var streakPlayed = false;

  function countUpStreak() {
    if (!streakCount || streakPlayed) return;
    streakPlayed = true;
    var target = 328;
    if (reduceMotion.matches) {
      streakCount.textContent = String(target);
      return;
    }
    var start = null;
    function step(now) {
      if (start === null) start = now;
      var progress = Math.min((now - start) / 1100, 1);
      var eased = 1 - Math.pow(1 - progress, 3);
      streakCount.textContent = String(Math.round(target * eased));
      if (progress < 1) window.requestAnimationFrame(step);
    }
    window.requestAnimationFrame(step);
  }

  buildChart();
  buildDays();
  selectDay(0);

  var airSection = $('air');
  if (airSection && 'IntersectionObserver' in window && !reduceMotion.matches) {
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        countUpStreak();
        observer.disconnect();
      });
    }, { threshold: 0.25 });
    observer.observe(airSection);
  } else {
    countUpStreak();
  }
})();
