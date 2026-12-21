/* 澄湾电影院 · 交互脚本
   纯原生实现，无依赖、无网络请求，影片与座位数据内联在脚本中。 */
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
    toastTimer = window.setTimeout(function () { toast.classList.remove('is-visible'); }, 3200);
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

  /* ---------- 影片座位数据（每部影片的已售座位） ---------- */
  var FILMS = [
    { sold: ['A3', 'A4', 'B6', 'C1', 'C2', 'D7', 'E4', 'F2', 'F5'] },
    { sold: ['A1', 'A2', 'B4', 'C7', 'C8', 'D3', 'E6', 'F1'] },
    { sold: ['A6', 'B2', 'B3', 'C5', 'D1', 'D8', 'E2', 'E3', 'F7'] }
  ];
  var ROWS = ['A', 'B', 'C', 'D', 'E', 'F'];
  var COLS = 8;
  var MAX_SEATS = 8;

  var state = { film: 0, time: '', price: 0, selected: [], extraSold: [] };
  var tabs = $$('[data-film-tab]');
  var panels = $$('.film-panel');
  var seatLayer = $('#seatLayer');
  var submitBtn = $('#orderSubmit');
  var els = { filmLabel: $('#seatFilmLabel'), film: $('#orderFilm'), time: $('#orderTime'), price: $('#orderPrice'), seats: $('#orderSeats'), total: $('#orderTotal') };

  function formatSeat(id) { return id.charAt(0) + ' 排 ' + id.slice(1) + ' 座'; }

  /* 6 排 × 8 座，中间留一条过道；A 排最靠近银幕 */
  function seatMarkup() {
    var film = FILMS[state.film] || FILMS[0];
    var sold = film.sold.concat(state.extraSold);
    var html = '';

    ROWS.forEach(function (row, r) {
      var y = 98 + r * 46;
      html += '<text class="row-label" x="50" y="' + (y + 20) + '" text-anchor="middle">' + row + '</text>';
      for (var c = 0; c < COLS; c += 1) {
        var x = c < 4 ? 79 + c * 50 : 291 + (c - 4) * 50;
        var id = row + (c + 1);
        var cls = 'seat';
        var pressed = 'false';
        var tab = '0';
        if (sold.indexOf(id) !== -1) { cls += ' is-sold'; tab = '-1'; }
        else if (state.selected.indexOf(id) !== -1) { cls += ' is-selected'; pressed = 'true'; }
        html += '<g class="' + cls + '" data-seat="' + id + '" tabindex="' + tab + '" role="button" aria-label="' +
          row + ' 排 ' + (c + 1) + ' 座" aria-pressed="' + pressed + '" transform="translate(' + x + ',' + y + ')">';
        html += '<rect class="seat-back" width="40" height="28" rx="7"/><rect class="seat-leg" x="6" y="28" width="28" height="5" rx="2.5"/>';
        html += '<text class="seat-no" x="20" y="19" text-anchor="middle">' + (c + 1) + '</text></g>';
      }
    });
    return html;
  }

  function renderSummary() {
    var panel = panels[state.film];
    var title = panel ? panel.dataset.filmTitle : '';
    var count = state.selected.length;
    if (els.film) els.film.textContent = title;
    if (els.time) els.time.textContent = state.time;
    if (els.price) els.price.textContent = '¥' + state.price;
    if (els.seats) els.seats.textContent = count ? state.selected.map(formatSeat).join('、') : '还没选座';
    if (els.total) els.total.textContent = '¥' + count * state.price;
    if (els.filmLabel) els.filmLabel.textContent = title + ' · ' + state.time + ' · ¥' + state.price;
    if (submitBtn) { submitBtn.disabled = count === 0; submitBtn.textContent = count ? '确认购票 · ' + count + ' 张' : '确认购票'; }
  }

  function render() {
    if (seatLayer) seatLayer.innerHTML = seatMarkup();
    renderSummary();
  }

  function selectShowtime(button, panel) {
    $$('.showtime', panel).forEach(function (item) { item.classList.toggle('is-active', item === button); });
    state.time = button.dataset.time || '';
    state.price = Number(button.dataset.price) || 0;
    state.selected = [];
    render();
  }

  function activateFilm(index) {
    if (!panels[index]) return;
    state.film = index;
    state.extraSold = [];
    state.selected = [];
    tabs.forEach(function (tab, i) {
      var active = i === index;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    panels.forEach(function (panel, i) { var active = i === index; panel.classList.toggle('is-active', active); panel.hidden = !active; });
    var first = $('.showtime', panels[index]);
    if (first) selectShowtime(first, panels[index]);
  }

  function toggleSeat(id, keepFocus) {
    var film = FILMS[state.film] || FILMS[0];
    if (film.sold.indexOf(id) !== -1 || state.extraSold.indexOf(id) !== -1) return;
    var at = state.selected.indexOf(id);
    if (at !== -1) {
      state.selected.splice(at, 1);
    } else {
      if (state.selected.length >= MAX_SEATS) { showToast('一次最多选 ' + MAX_SEATS + ' 个座位，贪多嚼不烂'); return; }
      state.selected.push(id);
    }
    render();
    if (keepFocus && seatLayer) { var seat = seatLayer.querySelector('[data-seat="' + id + '"]'); if (seat) seat.focus(); }
  }

  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () { activateFilm(parseInt(tab.dataset.filmTab, 10)); });
  });

  $$('.showtime').forEach(function (button) {
    button.addEventListener('click', function () { var panel = button.closest('.film-panel'); if (panel) selectShowtime(button, panel); });
  });

  if (seatLayer) {
    seatLayer.addEventListener('click', function (event) {
      var seat = event.target.closest ? event.target.closest('.seat') : null;
      if (!seat || seat.classList.contains('is-sold')) return;
      toggleSeat(seat.dataset.seat, false);
    });
    seatLayer.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      var seat = event.target.closest ? event.target.closest('.seat') : null;
      if (!seat || seat.classList.contains('is-sold')) return;
      event.preventDefault();
      toggleSeat(seat.dataset.seat, true);
    });
  }

  if (submitBtn) {
    submitBtn.addEventListener('click', function () {
      if (!state.selected.length) return;
      var panel = panels[state.film];
      var title = panel ? panel.dataset.filmTitle : '';
      var count = state.selected.length;
      var total = count * state.price;
      state.extraSold = state.extraSold.concat(state.selected);
      state.selected = [];
      render();
      showToast('出票成功：' + title + ' ' + state.time + ' · ' + count + ' 张 · 共 ¥' + total + '，取票码 0328');
    });
  }

  if (panels.length) activateFilm(0);
})();
