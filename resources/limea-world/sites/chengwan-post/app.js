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
    }, 2800);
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

  /* ---------- 明信片实时预览 ---------- */
  var postcardForm = document.getElementById('postcardForm');
  var toInput = document.getElementById('postcardTo');
  var messageInput = document.getElementById('postcardMessage');
  var previewTo = document.getElementById('previewTo');
  var previewMessage = document.getElementById('previewMessage');
  var toCount = document.getElementById('toCount');
  var messageCount = document.getElementById('messageCount');
  var previewStamp = document.getElementById('previewStamp');
  var previewStampName = document.getElementById('previewStampName');
  var stampArts = Array.prototype.slice.call(document.querySelectorAll('[data-stamp-art]'));
  var stampChoices = Array.prototype.slice.call(document.querySelectorAll('.stamp-choice'));
  var sendBtn = document.getElementById('sendBtn');

  var defaultTo = '正在慢慢生活的人';
  var defaultMessage = '今天澄湾又是晴天，海风把晾在门口的床单吹得鼓鼓的。想把这一小片晴天寄给你。';
  var stampNames = {
    lighthouse: '灯塔守夜',
    whale: '白鲸与浪',
    sun: '第 328 个晴天'
  };
  var sendTimer = null;

  function updatePreview() {
    var toValue = toInput ? toInput.value.trim() : '';
    var messageValue = messageInput ? messageInput.value : '';

    if (previewTo) {
      previewTo.textContent = toValue || defaultTo;
      previewTo.classList.toggle('is-placeholder', !toValue);
    }
    if (previewMessage) {
      previewMessage.textContent = messageValue.trim() ? messageValue : defaultMessage;
      previewMessage.classList.toggle('is-placeholder', !messageValue.trim());
    }
    if (toCount) toCount.textContent = String(toInput ? toInput.value.length : 0);
    if (messageCount) messageCount.textContent = String(messageValue.length);
  }

  if (toInput) toInput.addEventListener('input', updatePreview);
  if (messageInput) messageInput.addEventListener('input', updatePreview);

  function selectStamp(key, focusChoice) {
    if (!stampNames[key]) return;
    if (previewStamp) {
      previewStamp.dataset.stamp = key;
      if (!reduceMotion) {
        previewStamp.classList.remove('is-flip');
        void previewStamp.offsetWidth;
        previewStamp.classList.add('is-flip');
        window.setTimeout(function () {
          previewStamp.classList.remove('is-flip');
        }, 300);
      }
    }
    if (previewStampName) previewStampName.textContent = stampNames[key];
    stampArts.forEach(function (art) {
      art.classList.toggle('is-active', art.dataset.stampArt === key);
    });
    stampChoices.forEach(function (choice) {
      var active = choice.dataset.stamp === key;
      choice.classList.toggle('is-active', active);
      choice.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (active && focusChoice) choice.focus();
    });
  }

  stampChoices.forEach(function (choice) {
    choice.addEventListener('click', function () {
      selectStamp(choice.dataset.stamp);
    });
  });

  if (postcardForm) {
    postcardForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var toValue = toInput ? toInput.value.trim() : '';
      var messageValue = messageInput ? messageInput.value.trim() : '';

      if (!toValue) {
        showToast('先写下收件人的名字，明信片才知道该往哪儿去');
        if (toInput) toInput.focus();
        return;
      }
      if (!messageValue) {
        showToast('再写几句想说的话吧，哪怕只是“今天澄湾是晴天”');
        if (messageInput) messageInput.focus();
        return;
      }

      showToast('明信片已寄出，会在下一个晴天慢慢送到「' + toValue + '」手里');
      if (sendBtn) {
        sendBtn.textContent = '已寄出 · 邮差正在盖戳';
        window.clearTimeout(sendTimer);
        sendTimer = window.setTimeout(function () {
          sendBtn.textContent = '寄出这张明信片';
        }, 2200);
      }
    });
  }

  /* ---------- 网点与邮编查询 ---------- */
  var branchSearch = document.getElementById('branchSearch');
  var branchCards = Array.prototype.slice.call(document.querySelectorAll('.branch-card'));
  var branchCount = document.getElementById('branchCount');
  var branchEmpty = document.getElementById('branchEmpty');

  function filterBranches() {
    var keyword = branchSearch ? branchSearch.value.trim().toLowerCase() : '';
    var visible = 0;
    branchCards.forEach(function (card) {
      var haystack = (card.dataset.search || '').toLowerCase();
      var matched = !keyword || haystack.indexOf(keyword) !== -1;
      card.hidden = !matched;
      if (matched) visible += 1;
    });
    if (branchCount) {
      branchCount.textContent = keyword ? '找到 ' + visible + ' / ' + branchCards.length + ' 个网点' : '共 ' + branchCards.length + ' 个网点';
    }
    if (branchEmpty) branchEmpty.hidden = visible !== 0;
  }

  if (branchSearch) branchSearch.addEventListener('input', filterBranches);
  filterBranches();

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
    }, { threshold: 0.1, rootMargin: '0px 0px -36px 0px' });
    revealEls.forEach(function (el) {
      io.observe(el);
    });
  }
})();
