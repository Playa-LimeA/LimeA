/* 蓝鲸剧场 · 交互脚本
   纯原生实现，无依赖、无网络请求，剧目与票价数据内联在页面中。 */
(function () {
  'use strict';

  function $(selector, scope) { return (scope || document).querySelector(selector); }
  function $$(selector, scope) { return Array.prototype.slice.call((scope || document).querySelectorAll(selector)); }

  /* ---------- 轻提示 ---------- */
  var toast = $('#toast');
  var toastTimer = null;

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { toast.classList.remove('is-visible'); }, 3400);
  }

  /* ---------- 跨站传送门拦截 ---------- */
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host;
    var label = link.textContent.trim();
    document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host: host, label: label } }));
    if (window.parent !== window) window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
    showToast('已拦截前往 ' + host + ' 的传送门');
  });

  /* ---------- 移动端导航 ---------- */
  var header = $('#siteHeader');
  var navToggle = $('#navToggle');
  var navOpen = false;

  function setNav(open) {
    if (!header || !navToggle) return;
    navOpen = Boolean(open);
    header.classList.toggle('nav-open', navOpen);
    navToggle.setAttribute('aria-expanded', String(navOpen));
  }

  if (header && navToggle) {
    navToggle.addEventListener('click', function () { setNav(!navOpen); });
    $$('.site-nav a', header).forEach(function (link) {
      link.addEventListener('click', function () { setNav(false); });
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && navOpen) { setNav(false); navToggle.focus(); }
    });
    window.addEventListener('resize', function () { if (window.innerWidth > 900 && navOpen) setNav(false); });
  }

  /* ---------- 演出季与购票状态 ---------- */
  var ZONES = { pool: '池座', balcony: '楼座', box: '包厢' };
  var MAX_QTY = 4;

  var tabs = $$('[data-prod-tab]');
  var panels = $$('.prod-panel');
  var zoneButtons = $$('[data-zone]');
  var priceLabels = $$('[data-zone-price]');
  var qtyMinus = $('#qtyMinus');
  var qtyPlus = $('#qtyPlus');
  var bookSubmit = $('#bookSubmit');
  var els = {
    title: $('#orderTitle'), next: $('#orderNext'), zone: $('#orderZone'),
    unit: $('#orderUnit'), qty: $('#qtyValue'), total: $('#orderTotal')
  };

  var state = { prod: 0, zone: 'pool', qty: 1 };

  function currentPanel() {
    return panels[state.prod] || panels[0];
  }

  function currentPrice() {
    var panel = currentPanel();
    return panel ? Number(panel.dataset[state.zone]) || 0 : 0;
  }

  function render() {
    var panel = currentPanel();
    if (!panel) return;
    var title = panel.dataset.title || '';
    var genre = panel.dataset.genre || '';
    var price = currentPrice();

    priceLabels.forEach(function (label) {
      var key = label.closest('[data-zone]') ? label.closest('[data-zone]').dataset.zone : '';
      label.textContent = panel.dataset[key] || '0';
    });

    if (els.title) els.title.textContent = genre + '《' + title + '》';
    if (els.next) els.next.textContent = panel.dataset.next || '';
    if (els.zone) els.zone.textContent = ZONES[state.zone] || '';
    if (els.unit) els.unit.textContent = '¥' + price;
    if (els.qty) els.qty.textContent = String(state.qty);
    if (els.total) els.total.textContent = '¥' + price * state.qty;
  }

  function activateProd(index) {
    if (!panels[index]) return;
    state.prod = index;
    tabs.forEach(function (tab, i) {
      var active = i === index;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    panels.forEach(function (panel, i) {
      var active = i === index;
      panel.classList.toggle('is-active', active);
      panel.hidden = !active;
    });
    render();
  }

  function selectZone(zone) {
    if (!ZONES[zone]) return;
    state.zone = zone;
    zoneButtons.forEach(function (button) {
      var active = button.dataset.zone === zone;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    render();
  }

  function changeQty(delta) {
    var next = state.qty + delta;
    if (next < 1) return;
    if (next > MAX_QTY) {
      showToast('一次最多预订 ' + MAX_QTY + ' 张，多了怕你数不过来');
      return;
    }
    state.qty = next;
    render();
  }

  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () { activateProd(parseInt(tab.dataset.prodTab, 10)); });
  });

  zoneButtons.forEach(function (button) {
    button.addEventListener('click', function () { selectZone(button.dataset.zone); });
  });

  if (qtyMinus) qtyMinus.addEventListener('click', function () { changeQty(-1); });
  if (qtyPlus) qtyPlus.addEventListener('click', function () { changeQty(1); });

  if (bookSubmit) {
    bookSubmit.addEventListener('click', function () {
      var panel = currentPanel();
      if (!panel) return;
      var title = panel.dataset.title || '';
      var genre = panel.dataset.genre || '';
      var price = currentPrice();
      var total = price * state.qty;
      showToast('已为你锁定：' + genre + '《' + title + '》' + ZONES[state.zone] + ' ' + state.qty + ' 张 · 共 ¥' + total + '，15 分钟内到东侧售票厅取票');
    });
  }

  if (panels.length) activateProd(0);
})();
