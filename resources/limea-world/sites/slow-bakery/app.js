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
    toastTimer = window.setTimeout(function () { toastEl.classList.remove('is-show'); }, 2600);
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

  /* ---------- 出炉时刻表：高亮下一炉 ---------- */
  var bakeCards = Array.prototype.slice.call(document.querySelectorAll('#bakeGrid .bake-card'));
  var bakeHint = document.getElementById('bakeHint');
  var nextPill = document.getElementById('nextBakePill');

  function toMinutes(text) {
    var parts = text.split(':');
    return Number(parts[0]) * 60 + Number(parts[1]);
  }

  function formatLeft(mins) {
    if (mins >= 60) {
      var h = Math.floor(mins / 60);
      var m = mins % 60;
      return h + ' 小时' + (m ? ' ' + m + ' 分钟' : '');
    }
    return mins + ' 分钟';
  }

  function updateBakes() {
    if (!bakeCards.length) return;
    var now = new Date();
    var nowMins = now.getHours() * 60 + now.getMinutes();
    var nextIndex = -1;
    var nextDay = false;

    bakeCards.forEach(function (card, i) {
      if (nextIndex === -1 && toMinutes(card.dataset.time) > nowMins) {
        nextIndex = i;
      }
    });
    if (nextIndex === -1) {
      nextIndex = 0;
      nextDay = true;
    }

    bakeCards.forEach(function (card, i) {
      var flag = card.querySelector('.bake-card__flag');
      var done = i < nextIndex || (nextDay && i !== nextIndex);
      card.classList.toggle('is-next', i === nextIndex);
      card.classList.toggle('is-done', done);
      if (flag) flag.textContent = i === nextIndex ? '下一炉' : (done ? '已出炉' : '等待出炉');
    });

    var next = bakeCards[nextIndex];
    var nextTime = next.dataset.time;
    var nextName = next.dataset.name;
    var diff = toMinutes(nextTime) - nowMins;
    if (diff <= 0) diff += 1440;

    if (nextPill) nextPill.textContent = '下一炉 ' + nextTime + ' · ' + nextName;
    if (bakeHint) {
      bakeHint.textContent = '下一炉：' + (nextDay ? '明天 ' : '今天 ') + nextTime + ' ' + nextName + '，大约还有 ' + formatLeft(diff) + '。';
    }
  }

  updateBakes();
  window.setInterval(updateBakes, 30000);

  /* ---------- 面包图鉴 ---------- */
  var breads = {
    croissant: {
      index: '01 / 06',
      name: '黄油可颂',
      price: '¥14',
      time: '07:00',
      texture: '二十七层酥皮，咬下去会掉渣。奶香先到，黄油味慢慢跟上，最后一口最舍不得。',
      pair: '配一杯热美式，趁热吃，别顾着拍照。'
    },
    toast: {
      index: '02 / 06',
      name: '山形吐司',
      price: '¥22',
      time: '08:30',
      texture: '撕开有拉丝，内里像云朵一样软，边边烤得微焦。放凉了也软，是它的本事。',
      pair: '抹黄油、蘸热牛奶，或者夹一片芝士烤三分钟。'
    },
    bagel: {
      index: '03 / 06',
      name: '海盐贝果',
      price: '¥12',
      time: '10:00',
      texture: '外皮微韧，越嚼越香，海盐粒在舌尖轻轻炸开。不甜，但很耐吃。',
      pair: '切开夹奶油奶酪，配青柠气泡水，刚好。'
    },
    baguette: {
      index: '04 / 06',
      name: '乡村法棍',
      price: '¥18',
      time: '12:30',
      texture: '外壳脆得会唱歌，里面是大小不一的气孔，麦香很正，越嚼越有回甘。',
      pair: '撕着吃，或者蘸今天的蘑菇浓汤。'
    },
    cinnaroll: {
      index: '05 / 06',
      name: '肉桂卷',
      price: '¥16',
      time: '15:00',
      texture: '一圈一圈的肉桂糖霜，甜得刚刚好，不会腻。中间那口最软。',
      pair: '配下午三点的黑咖啡，幸福者退让一下。'
    },
    buns: {
      index: '06 / 06',
      name: '黄油小餐包',
      price: '¥10',
      time: '16:30',
      texture: '一袋四个，圆圆软软，底部煎得微微焦香。捏一下会回弹，活人感十足。',
      pair: '当早餐或夜宵，微波十秒更软。'
    }
  };

  var breadCards = Array.prototype.slice.call(document.querySelectorAll('.bread-card'));
  var breadPanel = document.getElementById('breadPanel');
  var breadFields = {
    index: document.getElementById('breadIndex'),
    name: document.getElementById('breadName'),
    price: document.getElementById('breadPrice'),
    time: document.getElementById('breadTime'),
    texture: document.getElementById('breadTexture'),
    pair: document.getElementById('breadPair')
  };

  function selectBread(key) {
    var bread = breads[key];
    if (!bread || !breadPanel) return;
    Object.keys(breadFields).forEach(function (name) {
      if (breadFields[name]) breadFields[name].textContent = bread[name];
    });
    breadCards.forEach(function (card) {
      var active = card.dataset.bread === key;
      var hint = card.querySelector('.bread-card__hint');
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (hint) hint.textContent = active ? '正在看这款' : '点一下看价格';
    });
    breadPanel.classList.remove('is-anim');
    void breadPanel.offsetWidth;
    breadPanel.classList.add('is-anim');
  }

  breadCards.forEach(function (card) {
    card.addEventListener('click', function () {
      selectBread(card.dataset.bread);
    });
  });

  /* ---------- 滚动显现 ---------- */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll('.reveal'));
  if (reduceMotion || !('IntersectionObserver' in window)) {
    revealEls.forEach(function (el) { el.classList.add('is-visible'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealEls.forEach(function (el) { io.observe(el); });
  }
})();
