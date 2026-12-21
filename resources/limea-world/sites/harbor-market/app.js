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

  /* ---------- 今日渔获筛选 ---------- */
  var filterButtons = Array.prototype.slice.call(document.querySelectorAll('[data-filter]'));
  var cards = Array.prototype.slice.call(document.querySelectorAll('#catchGrid [data-cat]'));
  var catchStatus = document.getElementById('catchStatus');
  var catNames = { all: '全部', fish: '鱼', shellfish: '虾蟹', shell: '贝类', seaweed: '海藻' };

  function applyFilter(cat) {
    var shown = 0;
    cards.forEach(function (card) {
      var match = cat === 'all' || card.dataset.cat === cat;
      card.hidden = !match;
      if (match) shown += 1;
    });
    filterButtons.forEach(function (btn) {
      var active = btn.dataset.filter === cat;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (catchStatus) {
      catchStatus.textContent = cat === 'all'
        ? '正在显示全部 ' + shown + ' 种渔获'
        : '正在显示「' + catNames[cat] + '」' + shown + ' 种渔获';
    }
  }

  filterButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      applyFilter(btn.dataset.filter);
    });
  });

  /* ---------- 拍卖实时状态 ---------- */
  var live = document.getElementById('auctionLive');
  var stages = [
    { from: 0, to: 240, text: '已收市 · 摊主们还在补觉，明早 04:00 再见' },
    { from: 240, to: 270, text: '开市卸货中 · 渔船刚靠岸，第一筐渔获落地' },
    { from: 270, to: 330, text: '上冰标价中 · 今日渔获正在摆上碎冰' },
    { from: 330, to: 420, text: '码头首拍进行中 · 想举牌的先学两句行话' },
    { from: 420, to: 480, text: '散市收摊中 · 捡漏要快，海鸥已经来了' },
    { from: 480, to: 1440, text: '已收市 · 海面只剩海鸥和空筐，明早 04:00 再见' }
  ];

  function updateAuction() {
    if (!live) return;
    var now = new Date();
    var minutes = now.getHours() * 60 + now.getMinutes();
    var hh = String(now.getHours()).padStart(2, '0');
    var mm = String(now.getMinutes()).padStart(2, '0');
    var stage = stages.find(function (s) {
      return minutes >= s.from && minutes < s.to;
    }) || stages[stages.length - 1];
    live.textContent = '此刻 ' + hh + ':' + mm + ' · ' + stage.text;
  }

  updateAuction();
  window.setInterval(updateAuction, 30000);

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
