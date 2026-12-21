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

  /* ---------- 今日花束 ---------- */
  var bouquets = {
    daisy: {
      no: '01 / 晴天小雏菊',
      name: '晴天小雏菊',
      price: '¥68',
      language: '藏在日常里的喜欢',
      forWho: '自己、老朋友，或需要被哄一下的人',
      materials: '洋甘菊、雏菊、尤加利叶',
      note: '不隆重，但放在窗台上，屋子会亮一点。'
    },
    rose: {
      no: '02 / 海边粉玫瑰',
      name: '海边粉玫瑰',
      price: '¥128',
      language: '温柔地认真',
      forWho: '恋人、纪念日，或想好好说一声谢谢的人',
      materials: '粉玫瑰、满天星、鼠尾草',
      note: '包花纸选了浅米色，系一条鼠尾草绿丝带，像海风轻轻碰了一下。'
    },
    sage: {
      no: '03 / 鼠尾草与尤加利',
      name: '鼠尾草与尤加利',
      price: '¥88',
      language: '慢慢来，比较快',
      forWho: '刚搬新家、加班很多，或需要一点活人感的人',
      materials: '鼠尾草、尤加利、洋甘菊',
      note: '不抢眼，但放在书桌边很耐看。适合什么都不想说的时候。'
    },
    sun: {
      no: '04 / 一小片晴天',
      name: '一小片晴天',
      price: '¥98',
      language: '今天也要从从容容',
      forWho: '生日、康复，或任何普通但值得庆祝的日子',
      materials: '向日葵、洋甘菊、橙色小玫瑰',
      note: '把澄湾的太阳包小一点。收到的人大概会笑一下。'
    }
  };

  var bouquetCards = Array.prototype.slice.call(document.querySelectorAll('.bouquet-card'));
  var bouquetArts = Array.prototype.slice.call(document.querySelectorAll('.bouquet-art'));
  var bouquetPanel = document.getElementById('bouquetPanel');
  var bouquetFields = {
    no: document.getElementById('bouquetNo'),
    name: document.getElementById('bouquetName'),
    price: document.getElementById('bouquetPrice'),
    language: document.getElementById('bouquetLanguage'),
    forWho: document.getElementById('bouquetFor'),
    materials: document.getElementById('bouquetMaterials'),
    note: document.getElementById('bouquetNote')
  };
  var orderSummary = document.getElementById('orderSummary');
  var orderBtn = document.getElementById('orderBtn');
  var askBtn = document.getElementById('askBtn');
  var currentBouquet = 'daisy';

  function selectBouquet(key, focusCard) {
    var bouquet = bouquets[key];
    if (!bouquet) return;
    currentBouquet = key;

    Object.keys(bouquetFields).forEach(function (field) {
      if (bouquetFields[field]) bouquetFields[field].textContent = bouquet[field];
    });
    bouquetArts.forEach(function (art) {
      art.classList.toggle('is-active', art.dataset.bouquetArt === key);
    });
    bouquetCards.forEach(function (card) {
      var active = card.dataset.bouquet === key;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (active && focusCard) card.focus();
    });
    if (orderSummary) orderSummary.textContent = bouquet.name + ' · ' + bouquet.price;
    if (orderBtn) orderBtn.textContent = '预订「' + bouquet.name + '」';
    if (bouquetPanel && !reduceMotion) {
      bouquetPanel.classList.remove('is-anim');
      void bouquetPanel.offsetWidth;
      bouquetPanel.classList.add('is-anim');
    }
  }

  bouquetCards.forEach(function (card) {
    card.addEventListener('click', function () {
      selectBouquet(card.dataset.bouquet);
    });
  });

  if (orderBtn) {
    orderBtn.addEventListener('click', function () {
      var bouquet = bouquets[currentBouquet] || bouquets.daisy;
      showToast('已记下「' + bouquet.name + '」×1，花艺师小汐会在包完手里的花后联系你');
    });
  }

  if (askBtn) {
    askBtn.addEventListener('click', function () {
      showToast('花艺师小汐正在包花，稍后回你。今日晴，别急。');
    });
  }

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
