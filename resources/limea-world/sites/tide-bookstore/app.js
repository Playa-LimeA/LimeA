/* 潮汐书店 · 交互脚本
   纯原生实现，无依赖、无网络请求，书单与活动数据内联在页面中。 */
(function () {
  'use strict';

  function $(selector, scope) {
    return (scope || document).querySelector(selector);
  }

  function $$(selector, scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(selector));
  }

  /* ---------- 轻提示 ---------- */
  var toast = $('#toast');
  var toastTimer = null;

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.classList.remove('is-visible');
    }, 3000);
  }

  /* ---------- 跨站传送门拦截 ---------- */
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host;
    var label = link.textContent.trim();
    document.dispatchEvent(new CustomEvent('limea:navigate', {
      detail: { host: host, label: label }
    }));
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
    }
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
    navToggle.addEventListener('click', function () {
      setNav(!navOpen);
    });

    $$('.site-nav a', header).forEach(function (link) {
      link.addEventListener('click', function () {
        setNav(false);
      });
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && navOpen) {
        setNav(false);
        navToggle.focus();
      }
    });

    window.addEventListener('resize', function () {
      if (window.innerWidth > 900 && navOpen) setNav(false);
    });
  }

  /* ---------- 本周书单：留一本 ---------- */
  $$('[data-keep]').forEach(function (button) {
    var label = button.textContent.trim();
    button.dataset.label = label;

    button.addEventListener('click', function () {
      var card = button.closest('.book-card');
      if (!card) return;
      var titleNode = $('h3', card);
      var rawTitle = titleNode ? titleNode.textContent : '';
      var title = '《' + rawTitle.replace(/¥\s*\d+/, '').trim() + '》';
      var kept = card.classList.toggle('is-kept');

      if (kept) {
        button.textContent = '已留书';
        showToast(title + '已为你留到周日晚打烊，到店报「潮汐」二字');
      } else {
        button.textContent = label;
        showToast('已取消预留' + title + '，书放回架子上了');
      }
    });
  });

  /* ---------- 周末活动：占个座 ---------- */
  $$('[data-seat]').forEach(function (button) {
    button.addEventListener('click', function () {
      var card = button.closest('.event-card');
      if (!card) return;
      var seatsNode = $('[data-seats]', card);
      if (!seatsNode) return;

      var seats = parseInt(seatsNode.textContent, 10) || 0;
      var taken = card.classList.toggle('is-taken');
      var title = card.dataset.event || '这场活动';

      if (taken) {
        seatsNode.textContent = String(Math.max(0, seats - 1));
        button.textContent = '已占座 ✓';
        showToast('已为你留座：' + title + '，到店报「潮汐」即可');
      } else {
        seatsNode.textContent = String(seats + 1);
        button.textContent = '占个座';
        showToast('已取消「' + title + '」的座位，下次再来');
      }
    });
  });
})();
