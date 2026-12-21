/* 灯塔民宿 · 交互脚本 */
(function () {
  'use strict';

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var toastEl = document.getElementById('toast');
  var toastTimer = null;

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('is-visible'); }, 3400);
  }

  function $(id) { return document.getElementById(id); }

  /* 1. 房型数据与切换 */
  var ROOMS = {
    tide: {
      name: '听潮大床房', en: 'TIDE LISTENING KING', price: 680, area: '32㎡', guests: '2 人', tag: '侧海景 · 2F',
      desc: '窗户朝东，早上不用闹钟，浪声会准时把人叫醒。房间不大不小，刚好放下一张 1.8 米大床、一只浴缸和两个人的慢周末。',
      amenities: ['1.8 m 大床', '独立浴缸', '手冲咖啡角', '双人早餐'], visual: '听潮大床房 · 2F'
    },
    lighthouse: {
      name: '灯塔景观房', en: 'LIGHTHOUSE VIEW', price: 880, area: '38㎡', guests: '2 人', tag: '正对灯塔 · 3F',
      desc: '整面落地窗正对白色灯塔，下午四点以后，阳光会从海面一路铺到床尾。浴缸放在窗边，泡澡时也能看见塔顶亮灯。',
      amenities: ['正对灯塔落地窗', '观景浴缸', '蓝牙黑胶机', '双人早餐'], visual: '灯塔景观房 · 3F'
    },
    attic: {
      name: '阁楼亲子房', en: 'ATTIC FAMILY LOFT', price: 1080, area: '48㎡', guests: '3 人', tag: '斜顶天窗 · 4F',
      desc: '斜屋顶下的小阁楼，天窗正对星空，角落搭着一顶米色儿童帐篷。适合两个人带一个小孩，或者三个不想长大的人。',
      amenities: ['斜顶天窗', '儿童帐篷', '绘本角', '三人早餐'], visual: '阁楼亲子房 · 4F'
    }
  };

  var roomTabs = Array.prototype.slice.call(document.querySelectorAll('.room-tab[data-room]'));
  var roomPanel = $('room-panel');
  var roomBookBtn = $('room-book-btn');

  function renderRoom(key) {
    var room = ROOMS[key];
    if (!room) return;
    if ($('room-name')) $('room-name').textContent = room.name;
    if ($('room-en')) $('room-en').textContent = room.en;
    if ($('room-desc')) $('room-desc').textContent = room.desc;
    if ($('room-tag')) $('room-tag').textContent = room.tag;
    if ($('room-price')) $('room-price').textContent = '¥' + room.price;
    if ($('room-area')) $('room-area').textContent = room.area;
    if ($('room-guests')) $('room-guests').textContent = room.guests;
    if ($('room-visual-label')) $('room-visual-label').textContent = room.visual;
    if ($('room-amenities')) {
      $('room-amenities').innerHTML = room.amenities.map(function (item) { return '<li>' + item + '</li>'; }).join('');
    }
    if (roomPanel) {
      roomPanel.dataset.room = key;
      var activeTab = roomTabs.filter(function (tab) { return tab.dataset.room === key; })[0];
      if (activeTab) roomPanel.setAttribute('aria-labelledby', activeTab.id);
    }
    roomTabs.forEach(function (tab) {
      var active = tab.dataset.room === key;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  roomTabs.forEach(function (tab) {
    tab.addEventListener('click', function () { renderRoom(tab.dataset.room); });
  });

  /* 2. 散步路线 */
  var ROUTES = {
    lighthouse: {
      kicker: 'WALK 01 · 最近的海', name: '灯塔栈道', minutes: '8', distance: '约 550 m',
      desc: '出民宿右转，沿木栈道慢慢上坡，会经过一片野花坡。傍晚 16:40 出发，刚好赶上灯塔亮灯，从从容容，不赶时间。',
      tip: '穿平底鞋，带件薄外套；海风 3 级，帽子记得按住。'
    },
    pier: {
      kicker: 'WALK 02 · 早市与海风', name: '旧码头渔市', minutes: '12', distance: '约 850 m',
      desc: '沿滨海小路往南，走到彩色渔船停靠的旧码头。早市 06:30 开摊，可以买到刚上岸的小鱼和一瓶冰镇白鲸汽水。',
      tip: '下午 17:00 后部分摊位收摊，想吃现烤鱼饼要趁早。'
    },
    coffee: {
      kicker: 'WALK 03 · 一杯慢咖啡', name: '青柠咖啡', minutes: '5', distance: '约 320 m',
      desc: '出门左转第二栋白房子就是。手冲偏浅烘，窗边有两个面海的位置，适合等早餐消化完，再慢慢喝一杯。',
      tip: '住客报“灯塔民宿”可以少 2 元，店员会记得你。'
    }
  };

  var routeButtons = Array.prototype.slice.call(document.querySelectorAll('.map-pin[data-route]'));

  function renderRoute(key) {
    var route = ROUTES[key];
    if (!route) return;
    if ($('route-kicker')) $('route-kicker').textContent = route.kicker;
    if ($('route-name')) $('route-name').textContent = route.name;
    if ($('route-minutes')) $('route-minutes').textContent = route.minutes;
    if ($('route-distance')) $('route-distance').textContent = route.distance;
    if ($('route-desc')) $('route-desc').textContent = route.desc;
    if ($('route-tip')) $('route-tip').textContent = route.tip;
    routeButtons.forEach(function (btn) {
      var active = btn.dataset.route === key;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  routeButtons.forEach(function (btn) {
    btn.addEventListener('click', function () { renderRoute(btn.dataset.route); });
  });

  /* 3. 预订试算 */
  var bookRoom = $('book-room');
  var nightsMinus = $('nights-minus');
  var nightsPlus = $('nights-plus');
  var bookState = { room: 'tide', nights: 2 };

  function updateBooking() {
    var room = ROOMS[bookState.room] || ROOMS.tide;
    var total = room.price * bookState.nights;
    if ($('nights-count')) $('nights-count').textContent = String(bookState.nights);
    if ($('book-subtotal')) $('book-subtotal').textContent = '¥' + total;
    if ($('book-total')) $('book-total').textContent = '¥' + total;
    if ($('book-summary')) $('book-summary').textContent = room.name + ' × ' + bookState.nights + ' 晚';
  }

  if (bookRoom) {
    bookRoom.addEventListener('change', function () {
      bookState.room = bookRoom.value;
      updateBooking();
    });
  }
  if (nightsMinus) {
    nightsMinus.addEventListener('click', function () {
      bookState.nights = Math.max(1, bookState.nights - 1);
      updateBooking();
    });
  }
  if (nightsPlus) {
    nightsPlus.addEventListener('click', function () {
      bookState.nights = Math.min(7, bookState.nights + 1);
      updateBooking();
    });
  }

  if (roomBookBtn) {
    roomBookBtn.addEventListener('click', function () {
      var key = roomPanel ? roomPanel.dataset.room : 'tide';
      bookState.room = ROOMS[key] ? key : 'tide';
      if (bookRoom) bookRoom.value = bookState.room;
      updateBooking();
      var bookingSection = $('booking');
      if (bookingSection) bookingSection.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      showToast('已把「' + ROOMS[bookState.room].name + '」放进试算，选好晚数就能看总价。');
    });
  }

  if ($('book-submit')) {
    $('book-submit').addEventListener('click', function () {
      var room = ROOMS[bookState.room] || ROOMS.tide;
      var total = room.price * bookState.nights;
      showToast('预订成功：' + room.name + ' × ' + bookState.nights + ' 晚，合计 ¥' + total + '。到店报暗号「328」，给你留靠窗的位置。');
    });
  }

  updateBooking();

  /* 4. 跨站传送门拦截 */
  document.addEventListener('click', function (event) {
    const link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    const host = link.dataset.host;
    document.dispatchEvent(new CustomEvent('limea:navigate', {
      detail: { host, label: link.textContent.trim() }
    }));
    if (window.parent !== window) window.parent.postMessage({ type: 'limea-world:navigate', host }, '*');
    showToast('已拦截前往 ' + host + ' 的传送门');
  });
})();
