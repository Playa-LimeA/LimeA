/* 澄湾动物园 · 交互脚本 */
(function () {
  'use strict';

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
    }, 3400);
  }

  /* 1. 动物介绍数据 */
  var ANIMALS = {
    giraffe: {
      no: 'NO.01',
      zone: '非洲草坡',
      badge: '长',
      name: '长颈鹿 · 阿长',
      en: 'GIRAFFE · ACHANG',
      desc: '阿长是园区里最高的居民，今年 9 岁，最爱站在木栅栏边等游客递树叶。它并不缺叶子，只是喜欢看人类踮脚的样子。',
      height: '4.8 m',
      weight: '900 kg',
      hobby: '抢树叶',
      status: '不营业',
      tip: '树叶要举高一点，它才肯低头；一次喂一小枝，别让它吃太撑。'
    },
    redpanda: {
      no: 'NO.02',
      zone: '竹林小径',
      badge: '熊',
      name: '小熊猫 · 团团',
      en: 'RED PANDA · TUANTUAN',
      desc: '团团每天有 14 个小时在睡觉，剩下 10 个小时在思考下一顿。它有一条蓬松的大尾巴，睡觉时一定要抱在怀里，谁劝都不松手。',
      height: '约 55 cm',
      weight: '5.2 kg',
      hobby: '抱尾巴睡觉',
      status: '已睡老实',
      tip: '下午三点左右它常在竹架第二层打盹，拍照请关掉闪光灯。'
    },
    capybara: {
      no: 'NO.03',
      zone: '南美水岸',
      badge: '豚',
      name: '水豚 · 阿泡',
      en: 'CAPYBARA · APAO',
      desc: '阿泡的情绪稳定得像已经财务自由。它泡在水里的时候，小鸟会站在它头上，它也不生气；游客围观，它也只是慢慢眨一下眼。',
      height: '约 1.1 m',
      weight: '48 kg',
      hobby: '泡水发呆',
      status: '不营业',
      tip: '它喜欢安静，请保持 1 米距离；不要投喂面包，它只吃园区准备的草。'
    },
    flamingo: {
      no: 'NO.04',
      zone: '粉红浅滩',
      badge: '鸟',
      name: '火烈鸟 · 粉粉',
      en: 'FLAMINGO · FENFEN',
      desc: '粉粉是五只火烈鸟里最爱照镜子的那只，常常单脚站半小时，只为了看水面里的自己。羽毛的粉色来自食物里的虾青素，不是滤镜。',
      height: '约 1.3 m',
      weight: '约 3 kg',
      hobby: '单脚站着照镜子',
      status: '不营业',
      tip: '浅滩边风大，帽子拿稳；别学它单脚站太久，容易腿麻。'
    },
    sealion: {
      no: 'NO.05',
      zone: '海狮剧场',
      badge: '狮',
      name: '海狮 · 波波',
      en: 'SEA LION · BOBO',
      desc: '波波是园区最会鼓掌的居民，但它从不按点上班。每天上午会在池边晒太阳，下午偶尔下水游两圈，顶球全看心情。',
      height: '约 1.8 m',
      weight: '95 kg',
      hobby: '晒太阳、偶尔鼓掌',
      status: '看心情',
      tip: '剧场没有表演，只有它愿意出现的时候；安静等一会儿，别敲玻璃。'
    }
  };

  var animalCard = $('animal-card');
  var hotspots = Array.prototype.slice.call(document.querySelectorAll('.hotspot[data-animal]'));
  var quickButtons = Array.prototype.slice.call(document.querySelectorAll('.map-quick-btn[data-animal]'));

  function renderAnimal(key, animate) {
    var item = ANIMALS[key];
    if (!item) return;

    $('animal-no').textContent = item.no;
    $('animal-zone').textContent = item.zone;
    $('animal-avatar').textContent = item.badge;
    $('animal-name').textContent = item.name;
    $('animal-en').textContent = item.en;
    $('animal-desc').textContent = item.desc;
    $('animal-height').textContent = item.height;
    $('animal-weight').textContent = item.weight;
    $('animal-hobby').textContent = item.hobby;
    $('animal-status').textContent = item.status;
    $('animal-tip').textContent = item.tip;

    if (animalCard) {
      animalCard.dataset.animal = key;
      if (animate) {
        animalCard.classList.remove('is-pop');
        void animalCard.offsetWidth;
        animalCard.classList.add('is-pop');
      }
    }

    hotspots.forEach(function (spot) {
      var active = spot.dataset.animal === key;
      spot.classList.toggle('is-active', active);
      spot.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    quickButtons.forEach(function (btn) {
      var active = btn.dataset.animal === key;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  hotspots.forEach(function (spot) {
    spot.addEventListener('click', function () {
      renderAnimal(spot.dataset.animal, true);
    });
    spot.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      renderAnimal(spot.dataset.animal, true);
    });
  });

  quickButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      renderAnimal(btn.dataset.animal, true);
    });
  });

  renderAnimal('giraffe', false);

  /* 2. 门票预约按钮 */
  if ($('ticket-btn')) {
    $('ticket-btn').addEventListener('click', function () {
      showToast('预约成功（演示）：今日入园名额已为你留好。请到南门检票口报暗号「328」，无需真实付款。');
    });
  }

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
