/* 澄湾灯塔景区 · 交互脚本 */
(function () {
  'use strict';

  var toastEl = document.getElementById('toast');
  var toastTimer = null;

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-visible');
    }, 3200);
  }

  /* 1. 潮汐时刻表 */
  var TIDE = {
    today: {
      note: '今天 · 12 月 21 日，晴 24°C，能见度 10 km，适合看日落。',
      high: ['05:42', '18:08'],
      low: ['11:56', '23:40'],
      events: [
        { time: '05:42', type: '涨潮', height: '3.8 m', tip: '日出前后，海面很亮' },
        { time: '11:56', type: '退潮', height: '1.1 m', tip: '潮池露出，适合看小螃蟹' },
        { time: '18:08', type: '涨潮', height: '3.6 m', tip: '日落后的第一波潮' },
        { time: '23:40', type: '退潮', height: '1.4 m', tip: '夜间步道关闭，别下礁石' }
      ]
    },
    tomorrow: {
      note: '明天 · 12 月 22 日，晴 24°C，海风 3 级，日落 17:09。',
      high: ['06:28', '18:52'],
      low: ['00:18', '12:44'],
      events: [
        { time: '00:18', type: '退潮', height: '1.5 m', tip: '凌晨潮位低，步道未开放' },
        { time: '06:28', type: '涨潮', height: '3.7 m', tip: '晨光里的第一波浪' },
        { time: '12:44', type: '退潮', height: '1.2 m', tip: '午后适合走礁石步道' },
        { time: '18:52', type: '涨潮', height: '3.5 m', tip: '亮灯后海面会变成橘色' }
      ]
    }
  };

  var tideHigh = document.getElementById('tide-high');
  var tideLow = document.getElementById('tide-low');
  var tideBody = document.getElementById('tide-body');
  var tideNote = document.getElementById('tide-note');
  var dayButtons = Array.prototype.slice.call(document.querySelectorAll('[data-day]'));

  function renderTide(day) {
    var data = TIDE[day] || TIDE.today;
    if (tideHigh) {
      tideHigh.innerHTML = data.high.map(function (time) {
        return '<span class="tide-time">' + time + '</span>';
      }).join('');
    }
    if (tideLow) {
      tideLow.innerHTML = data.low.map(function (time) {
        return '<span class="tide-time">' + time + '</span>';
      }).join('');
    }
    if (tideNote) tideNote.textContent = data.note;
    if (tideBody) {
      tideBody.innerHTML = data.events.map(function (item) {
        var lowClass = item.type === '退潮' ? ' is-low' : '';
        return (
          '<tr>' +
            '<td>' + item.time + '</td>' +
            '<td><span class="tide-kind' + lowClass + '">' + item.type + '</span></td>' +
            '<td>' + item.height + '</td>' +
            '<td>' + item.tip + '</td>' +
          '</tr>'
        );
      }).join('');
    }
  }

  dayButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var day = btn.getAttribute('data-day');
      dayButtons.forEach(function (other) {
        var active = other === btn;
        other.classList.toggle('is-active', active);
        other.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderTide(day);
    });
  });

  renderTide('today');

  /* 2. 观景预约试算 */
  var dateButtons = Array.prototype.slice.call(document.querySelectorAll('[data-date]'));
  var peopleMinus = document.getElementById('people-minus');
  var peoplePlus = document.getElementById('people-plus');
  var peopleCount = document.getElementById('people-count');
  var bookingSummary = document.getElementById('booking-summary');
  var bookingSubmit = document.getElementById('booking-submit');
  var bookingState = {
    date: '12 月 22 日（周二）',
    people: 2
  };

  function updateBooking() {
    if (peopleCount) peopleCount.textContent = String(bookingState.people);
    if (bookingSummary) {
      bookingSummary.textContent = bookingState.date + ' · ' + bookingState.people + ' 人';
    }
  }

  dateButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      bookingState.date = btn.getAttribute('data-date');
      dateButtons.forEach(function (other) {
        var active = other === btn;
        other.classList.toggle('is-active', active);
        other.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      updateBooking();
    });
  });

  if (peopleMinus) {
    peopleMinus.addEventListener('click', function () {
      bookingState.people = Math.max(1, bookingState.people - 1);
      updateBooking();
    });
  }

  if (peoplePlus) {
    peoplePlus.addEventListener('click', function () {
      bookingState.people = Math.min(6, bookingState.people + 1);
      updateBooking();
    });
  }

  if (bookingSubmit) {
    bookingSubmit.addEventListener('click', function () {
      showToast('预约成功：' + bookingState.date + ' · ' + bookingState.people + ' 人。请提前 10 分钟到灯塔入口，报暗号「328」。');
    });
  }

  updateBooking();

  /* 3. 跨站传送门拦截 */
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
