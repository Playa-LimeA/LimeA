/* 星光照相馆 · 交互脚本（纯原生，无依赖、无网络请求） */
(function () {
  'use strict';

  var FILTERS = {
    original: {
      title: '原片',
      caption: '原片 · 所见即所得',
      desc: '没有修饰，没有滤镜，还原你按下快门那一刻最真实的样子。',
      temp: '5200K',
      grain: '无'
    },
    film: {
      title: '胶片',
      caption: '胶片 · 暖调与颗粒',
      desc: '偏暖的色调、微微抬起的暗部，像从旧相册里翻出来的一张 1998 年夏天。',
      temp: '3800K',
      grain: '细颗粒'
    },
    mono: {
      title: '黑白',
      caption: '黑白 · 只留光影',
      desc: '去掉所有颜色，只留下笑容的轮廓和那束落在肩上的光。',
      temp: '—',
      grain: '中颗粒'
    }
  };

  function $(id) {
    return document.getElementById(id);
  }

  function $$(selector) {
    return Array.prototype.slice.call(document.querySelectorAll(selector));
  }

  function setText(node, text) {
    if (node) node.textContent = text;
  }

  var reduceMotion = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };

  /* ---------- 轻提示与跨站链接拦截 ---------- */
  var toast = $('toast');
  var toastTimer = null;

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.classList.remove('is-visible');
    }, 3400);
  }

  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host;
    var label = (link.textContent || host).trim();
    document.dispatchEvent(new CustomEvent('limea:navigate', {
      detail: { host: host, label: label }
    }));
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
    }
    showToast('已拦截前往 ' + host + ' 的传送门');
  });

  /* ---------- 样片墙滤镜切换 ---------- */
  var polaroid = $('polaroid');
  var filterButtons = $$('.filter-btn');

  function applyFilter(key) {
    var data = FILTERS[key];
    if (!polaroid || !data) return;
    polaroid.dataset.filter = key;

    filterButtons.forEach(function (btn) {
      var active = btn.dataset.filter === key;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    setText($('sampleCaption'), data.caption);
    setText($('filterTitle'), data.title);
    setText($('filterDesc'), data.desc);
    setText($('filterTemp'), data.temp);
    setText($('filterGrain'), data.grain);
  }

  filterButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      applyFilter(btn.dataset.filter);
    });
  });

  /* ---------- 套餐快捷预约 ---------- */
  var form = $('bookingForm');
  var nameInput = $('name');
  var dateInput = $('date');
  var planSelect = $('plan');
  var hint = $('bookingHint');
  var hintDefault = hint ? hint.textContent : '';
  var bookingSection = $('booking');

  $$('.plan__pick').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var plan = btn.dataset.plan;
      if (planSelect && plan) planSelect.value = plan;
      if (bookingSection) {
        bookingSection.scrollIntoView({
          behavior: reduceMotion.matches ? 'auto' : 'smooth',
          block: 'start'
        });
      }
      if (nameInput) {
        window.setTimeout(function () {
          nameInput.focus({ preventScroll: true });
        }, reduceMotion.matches ? 0 : 420);
      }
      showToast('已选好「' + plan + '」套餐，留个名字和日子就行。');
    });
  });

  /* ---------- 预约表单 ---------- */
  function pad(num) {
    return String(num).padStart(2, '0');
  }

  function todayString() {
    var now = new Date();
    return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  }

  function formatDate(value) {
    var parts = value.split('-');
    if (parts.length !== 3) return value;
    return parseInt(parts[1], 10) + ' 月 ' + parseInt(parts[2], 10) + ' 日';
  }

  function setHint(text, success) {
    if (!hint) return;
    hint.textContent = text;
    hint.classList.toggle('is-success', Boolean(success));
  }

  if (dateInput) dateInput.min = todayString();

  if (form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var name = nameInput ? nameInput.value.trim() : '';
      var date = dateInput ? dateInput.value : '';
      var plan = planSelect ? planSelect.value : '写真';

      if (!name) {
        setHint('先留个名字吧，我们好知道该等谁。', false);
        if (nameInput) nameInput.focus();
        return;
      }
      if (!date) {
        setHint('选个好日子，晴天管够，就差你了。', false);
        if (dateInput) dateInput.focus();
        return;
      }
      if (date < todayString()) {
        setHint('这天已经翻篇啦，选个往后的好日子。', false);
        if (dateInput) dateInput.focus();
        return;
      }

      var dateText = formatDate(date);
      setHint('预约成功：' + name + '，' + dateText + '，' + plan + '。到店报名字就行，我们等你来笑一个。', true);
      showToast('已预约：' + name + ' · ' + dateText + ' · ' + plan + '，到时见。');
      form.reset();
    });

    form.addEventListener('input', function () {
      if (hint && hint.classList.contains('is-success')) setHint(hintDefault, false);
    });
  }
})();
