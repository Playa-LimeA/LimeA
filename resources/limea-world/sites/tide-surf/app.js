(function () {
  'use strict';

  var docEl = document.documentElement;
  docEl.classList.add('js');

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 轻提示 ---------- */
  var toastEl = document.getElementById('toast');
  var toastTimer = null;

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toastEl.classList.remove('is-show');
    }, 2800);
  }

  /* ---------- 跨站传送门拦截 ---------- */
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host;
    var label = link.textContent.trim();
    document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host: host, label: label } }));
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
    }
    showToast('已拦截前往 ' + host + ' 的传送门');
  });

  /* ---------- 浪况预报 ---------- */
  var forecastData = {
    today: {
      wave: '1.2m',
      range: '预计 1.1–1.4 m',
      wind: '东南风 3 级 · 离岸风',
      water: '24°C · 长袖防晒衣刚好',
      tide: '涨潮 09:40 / 退潮 16:10',
      crowd: '新手友好 · 体验课正合适',
      status: '新手友好',
      tip: '浪型干净，白花浪推得稳。第一次下水别急着站，先趴稳、看教练手势。',
      level: 2
    },
    tomorrow: {
      wave: '1.8m',
      range: '预计 1.6–2.0 m',
      wind: '西南风 4 级 · 侧岸风',
      water: '23°C · 建议穿防磨衣',
      tide: '涨潮 10:25 / 退潮 16:55',
      crowd: '进阶玩家 · 建议有基础再下海',
      status: '进阶推荐',
      tip: '浪更有劲，起乘要果断。先热身 10 分钟，听教练口令再下海，别跟浪硬碰硬。',
      level: 4
    }
  };

  var forecastTabs = Array.prototype.slice.call(document.querySelectorAll('.forecast-tab'));
  var forecastPanel = document.getElementById('forecastPanel');
  var waveMeter = document.getElementById('waveMeter');
  var forecastFields = {
    wave: document.getElementById('forecastWave'),
    range: document.getElementById('forecastRange'),
    wind: document.getElementById('forecastWind'),
    water: document.getElementById('forecastWater'),
    tide: document.getElementById('forecastTide'),
    crowd: document.getElementById('forecastCrowd'),
    status: document.getElementById('forecastStatus'),
    tip: document.getElementById('forecastTip')
  };
  var currentDay = 'today';

  function selectForecast(key, focusTab) {
    var data = forecastData[key];
    if (!data) return;
    currentDay = key;
    Object.keys(forecastFields).forEach(function (field) {
      if (forecastFields[field]) forecastFields[field].textContent = data[field];
    });
    if (waveMeter) {
      Array.prototype.forEach.call(waveMeter.children, function (bar, index) {
        bar.classList.toggle('is-on', index < data.level);
      });
      waveMeter.setAttribute('aria-label', '浪况强度 ' + data.level + ' / 5');
    }
    forecastTabs.forEach(function (tab) {
      var active = tab.dataset.day === key;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (active && focusTab) tab.focus();
    });
    if (forecastPanel && !reduceMotion) {
      forecastPanel.classList.remove('is-anim');
      void forecastPanel.offsetWidth;
      forecastPanel.classList.add('is-anim');
    }
  }

  forecastTabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      selectForecast(tab.dataset.day);
    });
  });

  /* ---------- 课程预约 ---------- */
  var courseButtons = Array.prototype.slice.call(document.querySelectorAll('.course-btn'));
  courseButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      var course = button.dataset.course || '课程';
      showToast('已记下「' + course + '」的预约意向，教练会在晴天里联系你');
    });
  });

  /* ---------- 滚动显现 ---------- */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll('.reveal'));
  if (reduceMotion || !('IntersectionObserver' in window)) {
    revealEls.forEach(function (el) {
      el.classList.add('is-visible');
    });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.1, rootMargin: '0px 0px -36px 0px' });
    revealEls.forEach(function (el) {
      io.observe(el);
    });
  }
})();
