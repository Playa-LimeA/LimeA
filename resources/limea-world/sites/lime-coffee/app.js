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

  /* ---------- 页头营业状态 ---------- */
  var openState = document.getElementById('openState');

  function updateOpen() {
    if (!openState) return;
    var now = new Date();
    var weekend = now.getDay() === 0 || now.getDay() === 6;
    var openHour = weekend ? 9 : 8;
    var closeHour = weekend ? 20 : 19;
    var time = now.getHours() + now.getMinutes() / 60;
    var isOpen = time >= openHour && time < closeHour;
    var openText = String(openHour).padStart(2, '0') + ':00';
    var hoursText = openText + '–' + closeHour + ':00';
    openState.textContent = isOpen
      ? '营业中 · 今日 ' + hoursText
      : (time < openHour ? '已打烊 · 今日 ' + openText + ' 开门' : '已打烊 · 明早 ' + openText + ' 见');
    openState.classList.toggle('is-open', isOpen);
  }

  updateOpen();
  window.setInterval(updateOpen, 60000);

  /* ---------- 手冲豆单切换 ---------- */
  var beans = {
    mist: {
      index: '01 / 03',
      name: '晨雾拼配',
      en: 'MORNING MIST BLEND',
      origin: '哥伦比亚 慧兰 · 巴西 喜拉多',
      process: '水洗',
      roast: '中浅烘',
      drip: '¥12 / 袋 · 一盒 8 袋',
      price: '¥32',
      flavors: ['青柠皮', '白花', '蜂蜜'],
      desc: '酸质明亮，像清晨推开窗那一口带海味的空气。适合什么都不赶的上午。'
    },
    sun: {
      index: '02 / 03',
      name: '海风日晒',
      en: 'SEA BREEZE NATURAL',
      origin: '埃塞俄比亚 耶加雪菲',
      process: '日晒',
      roast: '浅烘',
      drip: '¥15 / 袋 · 一盒 8 袋',
      price: '¥38',
      flavors: ['青柠', '茉莉', '乌龙茶'],
      desc: '果香更张扬，尾韵像放凉了的乌龙茶。加一颗冰，夏天就提前到了。'
    },
    dusk: {
      index: '03 / 03',
      name: '夕照蜜处理',
      en: 'SUNSET HONEY',
      origin: '哥斯达黎加 塔拉珠',
      process: '蜜处理',
      roast: '中烘',
      drip: '¥14 / 袋 · 一盒 8 袋',
      price: '¥36',
      flavors: ['焦糖', '青苹果', '可可'],
      desc: '甜感厚实，适合傍晚靠窗坐一会儿，看海面一点点变成橘色。'
    }
  };

  var beanTabs = Array.prototype.slice.call(document.querySelectorAll('.bean-tab'));
  var beanPanel = document.getElementById('beanPanel');
  var flavorList = document.getElementById('beanFlavors');
  var fields = {
    index: document.getElementById('beanIndex'),
    name: document.getElementById('beanName'),
    en: document.getElementById('beanEn'),
    origin: document.getElementById('beanOrigin'),
    process: document.getElementById('beanProcess'),
    roast: document.getElementById('beanRoast'),
    drip: document.getElementById('beanDrip'),
    price: document.getElementById('beanPrice'),
    desc: document.getElementById('beanDesc')
  };

  function selectBean(key, focusTab) {
    var bean = beans[key];
    if (!bean || !beanPanel) return;
    Object.keys(fields).forEach(function (name) {
      if (fields[name]) fields[name].textContent = bean[name];
    });
    if (flavorList) {
      flavorList.innerHTML = '';
      bean.flavors.forEach(function (flavor) {
        var li = document.createElement('li');
        li.textContent = flavor;
        flavorList.appendChild(li);
      });
    }
    beanTabs.forEach(function (tab) {
      var active = tab.dataset.bean === key;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
      if (active) {
        beanPanel.setAttribute('aria-labelledby', tab.id);
        if (focusTab) tab.focus();
      }
    });
    beanPanel.classList.remove('is-anim');
    void beanPanel.offsetWidth;
    beanPanel.classList.add('is-anim');
  }

  beanTabs.forEach(function (tab, index) {
    tab.addEventListener('click', function () {
      selectBean(tab.dataset.bean);
    });
    tab.addEventListener('keydown', function (event) {
      var dir = 0;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') dir = 1;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') dir = -1;
      if (!dir) return;
      event.preventDefault();
      var next = beanTabs[(index + dir + beanTabs.length) % beanTabs.length];
      selectBean(next.dataset.bean, true);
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
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealEls.forEach(function (el) {
      io.observe(el);
    });
  }
})();
