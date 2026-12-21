/* 澄湾海洋馆 · 交互脚本 */
(function () {
  'use strict';

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var toastEl = document.getElementById('toast');
  var toastTimer = null;

  function $(id) {
    return document.getElementById(id);
  }

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-visible');
    }, 3600);
  }

  /* 1. 明星展区数据 */
  var ICONS = {
    beluga: '<svg viewBox="0 0 240 200" aria-hidden="true"><circle cx="120" cy="100" r="78" fill="rgba(53,196,216,.12)" stroke="rgba(155,230,240,.35)" stroke-width="1.5"/><path d="M58 118c0-38 28-66 68-66 30 0 54 18 62 42 8 22-4 42-28 50-22 8-52 6-72-6-18-10-30-12-30-20Z" fill="#EAF9FC"/><path d="M180 96c14-10 28-16 42-18-8 14-18 24-30 32 10 10 18 22 22 36-16-4-28-12-38-22" fill="#35C4D8"/><circle cx="104" cy="96" r="5" fill="#0A2E4A"/><path d="M82 112c8 8 20 10 30 6" fill="none" stroke="#0A2E4A" stroke-width="4" stroke-linecap="round"/><path d="M132 66c10-8 22-8 30 0" fill="none" stroke="#9BE6F0" stroke-width="3" stroke-linecap="round"/><circle cx="58" cy="58" r="5" fill="#35C4D8" opacity=".7"/><circle cx="42" cy="78" r="3" fill="#35C4D8" opacity=".5"/></svg>',
    shark: '<svg viewBox="0 0 240 200" aria-hidden="true"><circle cx="120" cy="100" r="78" fill="rgba(53,196,216,.1)" stroke="rgba(155,230,240,.3)" stroke-width="1.5"/><path d="M30 112c20-34 58-50 100-46 34 4 58 20 78 42-22 24-52 38-90 38-40 0-70-12-88-34Z" fill="#35C4D8"/><path d="M130 62c8-16 18-26 30-32-4 14-4 26 0 38" fill="#35C4D8"/><path d="M118 146c6 12 10 22 10 32-12-4-22-12-30-24" fill="#35C4D8"/><path d="M48 112c18-10 40-12 62-8M70 128c18-6 38-6 56-2M98 86c16-4 34-2 48 4" fill="none" stroke="#EAF9FC" stroke-width="4" stroke-linecap="round" opacity=".75"/><circle cx="70" cy="100" r="4" fill="#0A2E4A"/><circle cx="64" cy="96" r="7" fill="none" stroke="#EAF9FC" stroke-width="2"/></svg>',
    jelly: '<svg viewBox="0 0 240 200" aria-hidden="true"><circle cx="120" cy="100" r="78" fill="rgba(53,196,216,.1)" stroke="rgba(155,230,240,.3)" stroke-width="1.5"/><path d="M62 108c0-36 26-62 58-62s58 26 58 62c-12 8-24-2-36 4-14 6-26-4-40 0-14 4-26 6-40-4Z" fill="#9BE6F0"/><path d="M88 112c0 20-6 36-14 48M110 114c2 22 0 40-6 54M132 114c-2 22 2 40 8 52M154 112c6 20 10 34 16 44" fill="none" stroke="#35C4D8" stroke-width="5" stroke-linecap="round"/><circle cx="102" cy="88" r="4" fill="#0A2E4A"/><circle cx="138" cy="88" r="4" fill="#0A2E4A"/><path d="M112 102c5 4 11 4 16 0" fill="none" stroke="#0A2E4A" stroke-width="3" stroke-linecap="round"/></svg>'
  };

  var EXHIBITS = {
    beluga: {
      kicker: 'STAR 01 · 极地湾',
      name: '白鲸白白',
      en: 'BELUGA · BAIBAI',
      depth: '1F · 极地湾',
      desc: '白白是海洋馆的活人感担当，每天 10:30 准时到隧道口巡场，喜欢隔着玻璃看小朋友，也喜欢看自己的倒影。心情好的时候会吐一串泡泡，像在说“今天也是晴天”。',
      size: '4.2 m',
      weight: '1.3 t',
      mood: '社牛 · 爱贴玻璃',
      zone: '1F 极地湾',
      tags: ['会吐泡泡', '固定巡场 10:30', '最爱小朋友']
    },
    shark: {
      kicker: 'STAR 02 · 深海隧道',
      name: '鲸鲨阿蓝',
      en: 'WHALE SHARK · ALAN',
      depth: 'B1 · 海底隧道',
      desc: '12.4 米的温柔巨人，游一圈要 6 分钟。它从不赶时间，银白色斑点像把星空穿在了身上。每天下午会贴着隧道顶慢慢经过，抬头就能和它对视。',
      size: '12.4 m',
      weight: '18 t',
      mood: '慢悠悠 · 不烧心',
      zone: 'B1 海底隧道',
      tags: ['星空斑点', '一圈 6 分钟', '脾气很好']
    },
    jelly: {
      kicker: 'STAR 03 · 浮光水母宫',
      name: '水母小满',
      en: 'JELLYFISH · XIAOMAN',
      depth: '2F · 浮光水母宫',
      desc: '没有大脑，也没有烦恼。小满和它的 328 位室友住在环形水母缸里，灯光每 40 秒换一次颜色，它们就跟着光慢慢往上飘。看五分钟，心跳会跟着慢下来。',
      size: '伞径 35 cm',
      weight: '约 0.9 kg',
      mood: '佛系 · 随波逐流',
      zone: '2F 浮光水母宫',
      tags: ['灯光每 40 秒换色', '已老实漂浮', '治愈系']
    }
  };

  var exhibitTabs = Array.prototype.slice.call(document.querySelectorAll('.exhibit-tab[data-exhibit]'));
  var exhibitPanel = $('exhibit-panel');
  var exhibitIcon = $('exhibit-icon');
  var iconTimer = null;

  function setExhibitText(key) {
    var item = EXHIBITS[key];
    if (!item) return;
    $('exhibit-kicker').textContent = item.kicker;
    $('exhibit-name').textContent = item.name;
    $('exhibit-en').textContent = item.en;
    $('exhibit-desc').textContent = item.desc;
    $('exhibit-depth').textContent = item.depth;
    $('exhibit-size').textContent = item.size;
    $('exhibit-weight').textContent = item.weight;
    $('exhibit-mood').textContent = item.mood;
    $('exhibit-zone').textContent = item.zone;
    $('exhibit-tags').innerHTML = item.tags.map(function (tag) {
      return '<li>' + tag + '</li>';
    }).join('');
  }

  function renderExhibit(key, animate) {
    var item = EXHIBITS[key];
    if (!item) return;

    exhibitTabs.forEach(function (tab) {
      var active = tab.dataset.exhibit === key;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active && exhibitPanel) exhibitPanel.setAttribute('aria-labelledby', tab.id);
    });

    clearTimeout(iconTimer);
    if (animate && !reduceMotion && exhibitIcon) {
      exhibitIcon.classList.add('is-switching');
      iconTimer = setTimeout(function () {
        exhibitIcon.innerHTML = ICONS[key];
        exhibitIcon.classList.remove('is-switching');
      }, 140);
    } else if (exhibitIcon) {
      exhibitIcon.innerHTML = ICONS[key];
      exhibitIcon.classList.remove('is-switching');
    }
    setExhibitText(key);
  }

  exhibitTabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      renderExhibit(tab.dataset.exhibit, true);
    });
  });

  renderExhibit('beluga', false);

  /* 2. 表演时间表：标出下一场 */
  var showRows = Array.prototype.slice.call(document.querySelectorAll('.show-row[data-time]'));

  function updateNextShow() {
    if (!showRows.length) return;
    var now = new Date();
    var nowMinutes = now.getHours() * 60 + now.getMinutes();
    var nextRow = null;

    showRows.forEach(function (row) {
      var tag = row.querySelector('.show-tag');
      if (tag && !tag.dataset.label) tag.dataset.label = tag.textContent;
      if (tag) tag.textContent = tag.dataset.label;
      row.classList.remove('is-next');
    });

    for (var i = 0; i < showRows.length; i++) {
      var parts = (showRows[i].dataset.time || '00:00').split(':');
      var minutes = parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
      if (minutes >= nowMinutes) {
        nextRow = showRows[i];
        break;
      }
    }
    var isTomorrow = false;
    if (!nextRow) {
      nextRow = showRows[0];
      isTomorrow = true;
    }

    nextRow.classList.add('is-next');
    var nextTag = nextRow.querySelector('.show-tag');
    if (nextTag) nextTag.textContent = isTomorrow ? '明日首场' : '下一场';
    var nextTitle = nextRow.querySelector('.show-info strong');
    if ($('next-show')) {
      var titleText = nextTitle ? nextTitle.textContent : '';
      $('next-show').textContent = isTomorrow
        ? '今日表演已结束，明天 ' + nextRow.dataset.time + ' ' + titleText
        : '下一场：' + nextRow.dataset.time + ' ' + titleText;
    }
  }

  updateNextShow();
  setInterval(updateNextShow, 60000);

  /* 3. 门票按钮 */
  Array.prototype.forEach.call(document.querySelectorAll('[data-ticket]'), function (btn) {
    btn.addEventListener('click', function () {
      var ticket = btn.getAttribute('data-ticket');
      var price = btn.getAttribute('data-price');
      showToast('已选' + ticket + '（¥' + price + '），请到 1F 售票窗口报暗号「328」取票。演示购票，不会真实扣款。');
    });
  });

  /* 4. 跨站传送门拦截 */
  document.addEventListener('click', function (event) {
    const link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    const host = link.dataset.host;
    document.dispatchEvent(new CustomEvent('limea:navigate', {
      detail: { host, label: link.textContent.trim() }
    }));
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'limea-world:navigate', host }, '*');
    }
    showToast('已拦截前往 ' + host + ' 的传送门');
  });
})();
