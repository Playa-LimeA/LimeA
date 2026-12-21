/* 老街租房 OLD TOWN RENT · 官网交互
   纯原生脚本，无依赖、无网络请求；所有数据内联。 */
(() => {
  'use strict';

  const $ = (selector, scope) => (scope || document).querySelector(selector);
  const $$ = (selector, scope) => Array.from((scope || document).querySelectorAll(selector));
  const reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  /* ---------- 轻提示 ---------- */
  const toast = $('#worldToast');
  let toastTimer = null;

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2800);
  }
  /* ---------- 跨站传送门拦截 ---------- */
  document.addEventListener('click', (event) => {
    const link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    const host = link.dataset.host;
    document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host, label: link.textContent.trim() } }));
    if (window.parent !== window) window.parent.postMessage({ type: 'limea-world:navigate', host }, '*');
    showToast('已拦截前往 ' + host + ' 的传送门');
  });
  /* ---------- 租金与户型筛选 ---------- */
  const PRICE_LABELS = { all: '全部租金', low: '2000 元以下', mid: '2000–3000 元', high: '3000 元以上' };
  const TYPE_LABELS = { all: '不限户型', '1': '一室', '2': '两室' };
  const HOUSE_NAMES = { arcade: '骑楼一室', loft: '老街阁楼', sea: '临海两室' };

  const state = { price: 'all', type: 'all', house: 'arcade', slot: '' };
  const cards = $$('.listing');
  const grid = $('#listingGrid');
  const empty = $('#emptyState');
  const countEl = $('#resultCount');
  const summaryEl = $('#filterSummary');
  const priceBtns = $$('#priceFilters .filter-pill');
  const typeBtns = $$('#typeFilters .filter-pill');

  function matchesPrice(price, filter) {
    if (filter === 'low') return price < 2000;
    if (filter === 'mid') return price >= 2000 && price <= 3000;
    if (filter === 'high') return price > 3000;
    return true;
  }

  function applyFilters() {
    let shown = 0;
    cards.forEach((card) => {
      const match = matchesPrice(Number(card.dataset.price), state.price) &&
        (state.type === 'all' || card.dataset.type === state.type);
      card.hidden = !match;
      if (match) shown += 1;
    });
    priceBtns.forEach((btn) => {
      const active = btn.dataset.price === state.price;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    typeBtns.forEach((btn) => {
      const active = btn.dataset.type === state.type;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (countEl) countEl.textContent = shown > 0 ? '为你找到 ' + shown + ' 套房源' : '暂时没有匹配的房源';
    if (summaryEl) summaryEl.textContent = '当前：' + PRICE_LABELS[state.price] + ' · ' + TYPE_LABELS[state.type];
    if (grid) grid.hidden = shown === 0;
    if (empty) empty.hidden = shown !== 0;
  }

  function resetFilters() {
    state.price = 'all';
    state.type = 'all';
    applyFilters();
  }

  priceBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!PRICE_LABELS[btn.dataset.price]) return;
      state.price = btn.dataset.price;
      applyFilters();
    });
  });

  typeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!TYPE_LABELS[btn.dataset.type]) return;
      state.type = btn.dataset.type;
      applyFilters();
    });
  });

  const resetBtn = $('#resetFilters');
  if (resetBtn) resetBtn.addEventListener('click', resetFilters);
  const emptyReset = $('#emptyReset');
  if (emptyReset) emptyReset.addEventListener('click', resetFilters);

  /* ---------- 房源详情展开 ---------- */
  $$('[data-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.listing');
      if (!card) return;
      const detail = $('.listing__detail', card);
      if (!detail) return;
      const open = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', String(open));
      detail.hidden = !open;
      card.classList.toggle('is-open', open);
      const label = $('.listing__toggle-text', btn);
      const icon = $('.listing__toggle-icon', btn);
      if (label) label.textContent = open ? '收起详情' : '展开详情';
      if (icon) icon.textContent = open ? '－' : '＋';
    });
  });

  /* ---------- 预约看房 ---------- */
  const houseBtns = $$('.booking-house');
  const slotBtns = $$('.slot');
  const bookingSummary = $('#bookingSummary');
  const bookingSubmit = $('#bookingSubmit');
  const booking = $('#booking');
  let submitTimer = null;

  function syncHouseButtons() {
    houseBtns.forEach((btn) => {
      const active = btn.dataset.house === state.house;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function syncSlotButtons() {
    slotBtns.forEach((btn) => {
      const active = btn.dataset.slot === state.slot;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function updateBookingSummary() {
    if (!bookingSummary) return;
    bookingSummary.textContent = state.slot
      ? '已选：' + HOUSE_NAMES[state.house] + ' · ' + state.slot + '。点下面按钮确认，阿婆会留门。'
      : '已选「' + HOUSE_NAMES[state.house] + '」 · 还没选时间段。选一个吧，阿婆好提前泡茶。';
  }

  houseBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!HOUSE_NAMES[btn.dataset.house]) return;
      state.house = btn.dataset.house;
      syncHouseButtons();
      updateBookingSummary();
    });
  });

  slotBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.slot = btn.dataset.slot || '';
      syncSlotButtons();
      updateBookingSummary();
    });
  });

  $$('[data-book]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.book;
      if (!HOUSE_NAMES[id]) return;
      state.house = id;
      syncHouseButtons();
      updateBookingSummary();
      if (booking) booking.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' });
      showToast('已选好「' + HOUSE_NAMES[id] + '」，再挑个看房时间吧。');
    });
  });

  if (bookingSubmit) {
    bookingSubmit.addEventListener('click', () => {
      if (!state.slot) {
        showToast('先选一个看房时间段吧，阿婆好提前泡茶。');
        return;
      }
      showToast('已为你预约：' + HOUSE_NAMES[state.house] + ' · ' + state.slot + '，老街 27 号糖水铺门口见。');
      bookingSubmit.textContent = '已提交预约 ✓';
      window.clearTimeout(submitTimer);
      submitTimer = window.setTimeout(() => {
        bookingSubmit.textContent = '预约这个时间段';
      }, 2200);
    });
  }

  applyFilters();
})();
