(function () {
  'use strict';

  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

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
    }, 2600);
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

  /* ---------- 频道切换 ---------- */
  var screen = document.getElementById('tvScreen');
  var scenes = document.querySelectorAll('.scene');
  var chBtns = document.querySelectorAll('.ch-btn');
  var nowChannel = document.getElementById('nowChannel');
  var nowTitle = document.getElementById('nowTitle');
  var nowDesc = document.getElementById('nowDesc');
  var nowTime = document.getElementById('nowTime');
  var onairText = document.getElementById('onairText');
  var tvClock = document.getElementById('tvClock');

  var CHANNELS = [
    {
      ch: 'CWTV-1',
      title: '澄湾新闻',
      desc: '晚间版：连续第 328 个晴天，城市一切正常，老街的灯比平时早亮了十分钟。',
      time: '18:30 · 正在播出'
    },
    {
      ch: 'CWTV-2',
      title: '海风天气',
      desc: '晴，24°C，海风 3 级。连续第 328 个晴天，气象台说明天继续保持。',
      time: '12:00 · 正在播出'
    },
    {
      ch: 'CWTV-3',
      title: '晚间剧场',
      desc: '《海边的第 328 天》第 12 集：他数到第 328 次日落，发现潮水每天退得一模一样。',
      time: '20:00 · 正在播出'
    }
  ];

  var current = 0;
  var switchTimer = null;

  function paint(index) {
    var data = CHANNELS[index];
    if (!data) return;
    var i;
    for (i = 0; i < scenes.length; i += 1) {
      scenes[i].classList.toggle('is-active', i === index);
    }
    for (i = 0; i < chBtns.length; i += 1) {
      var active = i === index;
      chBtns[i].classList.toggle('is-active', active);
      chBtns[i].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (screen) screen.dataset.channel = String(index);
    if (nowChannel) nowChannel.textContent = data.ch;
    if (nowTitle) nowTitle.textContent = data.title;
    if (nowDesc) nowDesc.textContent = data.desc;
    if (nowTime) nowTime.textContent = data.time;
    if (onairText) onairText.textContent = '正在播出 · ' + data.ch + ' ' + data.title;
  }

  function setChannel(index) {
    if (isNaN(index) || index < 0 || index >= CHANNELS.length || index === current) return;
    current = index;
    if (!screen || reduceMotion) {
      paint(index);
      return;
    }
    screen.classList.add('is-switching');
    window.clearTimeout(switchTimer);
    switchTimer = window.setTimeout(function () {
      paint(current);
      screen.classList.remove('is-switching');
    }, 420);
  }

  for (var b = 0; b < chBtns.length; b += 1) {
    chBtns[b].addEventListener('click', function () {
      setChannel(Number(this.dataset.channel));
    });
  }

  paint(0);

  /* ---------- 机身时钟 ---------- */
  function updateClock() {
    if (!tvClock) return;
    var now = new Date();
    var hh = String(now.getHours()).padStart(2, '0');
    var mm = String(now.getMinutes()).padStart(2, '0');
    tvClock.textContent = hh + ':' + mm;
  }
  updateClock();
  window.setInterval(updateClock, 20000);
})();
