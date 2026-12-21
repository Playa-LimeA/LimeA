/* 澄湾市图书馆 · 交互脚本
   纯原生实现，无依赖、无网络请求，所有馆藏数据内联在页面中。 */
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

  /* ---------- 馆藏即时检索 ---------- */
  var searchInput = $('#catalogSearch');
  var clearBtn = $('#catalogClear');
  var countText = $('#catalogCount');
  var emptyBox = $('#catalogEmpty');
  var emptyReset = $('#emptyReset');
  var books = $$('#catalogList .book');

  function applyFilter() {
    if (!searchInput) return;
    var raw = searchInput.value.trim();
    var keyword = raw.toLowerCase();
    var visible = 0;

    books.forEach(function (book) {
      var haystack = (book.dataset.keywords || book.textContent || '').toLowerCase();
      var hit = !keyword || haystack.indexOf(keyword) !== -1;
      book.hidden = !hit;
      if (hit) visible += 1;
    });

    if (countText) {
      countText.textContent = '共 ' + books.length + ' 本 · 当前显示 ' + visible + ' 本';
    }
    if (clearBtn) clearBtn.hidden = raw.length === 0;
    if (emptyBox) emptyBox.hidden = visible !== 0;
    var list = $('#catalogList');
    if (list) list.hidden = visible === 0;
  }

  function resetFilter() {
    if (!searchInput) return;
    searchInput.value = '';
    applyFilter();
    searchInput.focus();
  }

  if (searchInput) {
    searchInput.addEventListener('input', applyFilter);
    searchInput.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && searchInput.value) {
        resetFilter();
      }
    });
    applyFilter();
  }

  if (clearBtn) clearBtn.addEventListener('click', resetFilter);
  if (emptyReset) emptyReset.addEventListener('click', resetFilter);

  /* ---------- 预留 / 预约 / 留座 盖章 ---------- */
  $$('[data-reserve]').forEach(function (button) {
    var originalLabel = button.textContent.trim();
    button.dataset.label = originalLabel;

    button.addEventListener('click', function () {
      var card = button.closest('.book');
      if (!card) return;
      var titleNode = $('h3', card);
      var title = titleNode ? '《' + titleNode.textContent.trim() + '》' : '这本书';
      var reserved = card.classList.toggle('is-reserved');

      if (reserved) {
        button.textContent = '已' + originalLabel;
        showToast('已为' + title + '登记' + originalLabel + '，请到一层服务台报书名领取');
      } else {
        button.textContent = originalLabel;
        showToast('已取消' + title + '的' + originalLabel + '登记');
      }
    });
  });
})();
