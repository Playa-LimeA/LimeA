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
    toastTimer = window.setTimeout(function () { toastEl.classList.remove('is-show'); }, 2600);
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

  /* ---------- 页头营业状态 ---------- */
  var openState = document.getElementById('openState');
  var DAY_NAMES = '日一二三四五六';

  function nextOpenLabel(now) {
    var day = now.getDay();
    var hour = now.getHours() + now.getMinutes() / 60;
    if (hour < 18 && day !== 1 && day !== 2) return '今晚 18:00 开门';
    for (var i = 1; i <= 7; i++) {
      var d = (day + i) % 7;
      if (d !== 1 && d !== 2) {
        return (i === 1 ? '明晚' : '周' + DAY_NAMES.charAt(d) + '晚') + ' 18:00 见';
      }
    }
    return '今晚 18:00 开门';
  }

  function updateOpen() {
    if (!openState) return;
    var now = new Date();
    var day = now.getDay();
    var hour = now.getHours() + now.getMinutes() / 60;
    var bizDay = hour < 2 ? (day + 6) % 7 : day;
    var isOpen = (hour >= 18 || hour < 2) && bizDay !== 1 && bizDay !== 2;
    openState.textContent = isOpen ? '营业中 · 天亮之前都算昨晚' : '已打烊 · ' + nextOpenLabel(now);
    openState.classList.toggle('is-open', isOpen);
  }

  updateOpen();
  window.setInterval(updateOpen, 60000);

  /* ---------- 酒单分类切换 ---------- */
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));

  function activateTab(tab, focusTab) {
    tabs.forEach(function (item) {
      var active = item === tab;
      var panel = document.getElementById(item.getAttribute('aria-controls'));
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
      item.tabIndex = active ? 0 : -1;
      if (panel) {
        panel.hidden = !active;
        if (active) {
          panel.classList.remove('is-anim');
          void panel.offsetWidth;
          panel.classList.add('is-anim');
        }
      }
    });
    if (focusTab) tab.focus();
  }

  tabs.forEach(function (tab, index) {
    tab.addEventListener('click', function () {
      activateTab(tab);
    });
    tab.addEventListener('keydown', function (event) {
      var dir = 0;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') dir = 1;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') dir = -1;
      if (!dir) return;
      event.preventDefault();
      activateTab(tabs[(index + dir + tabs.length) % tabs.length], true);
    });
  });

  /* ---------- 驻唱排期：高亮今晚 ---------- */
  var today = new Date().getDay();
  Array.prototype.slice.call(document.querySelectorAll('#liveGrid .day-card')).forEach(function (card) {
    if (Number(card.dataset.day) === today) card.classList.add('is-today');
  });

  /* ---------- 摇骰子 ---------- */
  var rollBtn = document.getElementById('rollBtn');
  var dicePair = document.getElementById('dicePair');
  var die1 = document.getElementById('die1');
  var die2 = document.getElementById('die2');
  var diceSum = document.getElementById('diceSum');
  var diceComment = document.getElementById('diceComment');
  var rollCountEl = document.getElementById('rollCount');
  var rollCount = 0;
  var rolling = false;
  var comments = {
    2: '双一，今晚适合早点睡，已老实。',
    3: '小点，酒保说再坐一会儿，不急着走。',
    4: '稳，像澄湾的晴天一样稳。',
    5: '微醺起步，话匣子准备打开。',
    6: '平平安安，从从容容，刚刚好。',
    7: '七点好运，今晚这轮你请？',
    8: '发发发，值得加一杯特调。',
    9: '有点东西，手气正在往上走。',
    10: '夯！今晚气氛组组长就是你。',
    11: '差一点双六，运气已经在门口了。',
    12: '双六！今晚你是主角，幸福者退让一下。'
  };

  function finishRoll(a, b, total) {
    die1.dataset.value = String(a);
    die2.dataset.value = String(b);
    if (diceSum) diceSum.textContent = String(total);
    if (diceComment) diceComment.textContent = comments[total] || '手气不错，再来一把？';
    if (rollCountEl) rollCountEl.textContent = '已经摇了 ' + rollCount + ' 次，骰子还热着。';
    [die1, die2].forEach(function (die) {
      die.classList.remove('is-pop');
      void die.offsetWidth;
      die.classList.add('is-pop');
    });
    if (rollBtn) {
      rollBtn.disabled = false;
      rollBtn.textContent = '再摇一次';
    }
    rolling = false;
  }

  function rollDice() {
    if (rolling || !rollBtn || !dicePair) return;
    rolling = true;
    rollCount += 1;
    var a = 1 + Math.floor(Math.random() * 6);
    var b = 1 + Math.floor(Math.random() * 6);
    rollBtn.disabled = true;
    if (rollCountEl) rollCountEl.textContent = '已经摇了 ' + rollCount + ' 次，手气正在加载。';
    if (reduceMotion) {
      finishRoll(a, b, a + b);
      return;
    }
    dicePair.classList.remove('is-rolling');
    void dicePair.offsetWidth;
    dicePair.classList.add('is-rolling');
    if (diceComment) diceComment.textContent = '骰子正在桌上打转……';
    if (diceSum) diceSum.textContent = '…';
    var shuffleTimer = window.setInterval(function () {
      die1.dataset.value = String(1 + Math.floor(Math.random() * 6));
      die2.dataset.value = String(1 + Math.floor(Math.random() * 6));
    }, 90);
    window.setTimeout(function () {
      window.clearInterval(shuffleTimer);
      dicePair.classList.remove('is-rolling');
      finishRoll(a, b, a + b);
    }, 760);
  }

  if (rollBtn) rollBtn.addEventListener('click', rollDice);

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
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealEls.forEach(function (el) {
      io.observe(el);
    });
  }
})();
