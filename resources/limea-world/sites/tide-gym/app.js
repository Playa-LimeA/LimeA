/* 潮汐健身 TIDE GYM · 交互脚本（纯原生，无依赖、无网络请求） */
(function () {
  'use strict';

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

  /* ---------- 课程表筛选 ---------- */
  var CLASS_TYPES = { all: '全部', strength: '力量', cardio: '有氧', yoga: '瑜伽' };
  var filterButtons = $$('.filter-btn');
  var classCards = $$('.class-card');
  var classCount = $('classCount');

  function applyFilter(type) {
    if (!CLASS_TYPES[type]) type = 'all';
    var shown = 0;

    filterButtons.forEach(function (btn) {
      var active = btn.dataset.filter === type;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    classCards.forEach(function (card) {
      var match = type === 'all' || card.dataset.type === type;
      card.hidden = !match;
      card.classList.remove('is-showing');
      if (!match) return;
      shown += 1;
      if (!reduceMotion.matches) {
        void card.offsetWidth;
        card.classList.add('is-showing');
      }
    });

    if (type === 'all') {
      setText(classCount, '显示 ' + shown + ' / ' + classCards.length + ' 门课');
    } else {
      setText(classCount, '显示 ' + shown + ' 门' + CLASS_TYPES[type] + '课 · 共 ' + classCards.length + ' 门');
    }
  }

  filterButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      applyFilter(btn.dataset.filter);
    });
  });

  /* ---------- BMI 计算器 ---------- */
  var bmiForm = $('bmiForm');
  var heightInput = $('height');
  var weightInput = $('weight');
  var bmiResult = $('bmiResult');
  var bmiValue = $('bmiValue');
  var bmiLevel = $('bmiLevel');
  var bmiTip = $('bmiTip');
  var bmiMarker = $('bmiMarker');

  var LEVELS = [
    { key: 'thin', max: 18.5, label: '偏瘦', tip: '偏瘦。多吃点白米饭，练点力量，把体重稳稳长回来。' },
    { key: 'normal', max: 24, label: '正常', tip: '正常。状态不错，保持住，别飘。' },
    { key: 'over', max: 28, label: '偏重', tip: '偏重。别慌，今天流的汗，明天会还你。' },
    { key: 'obese', max: 999, label: '肥胖', tip: '肥胖。从从容容开始，先每天快走二十分钟，剩下的交给我们。' }
  ];

  function classify(bmi) {
    for (var i = 0; i < LEVELS.length; i += 1) {
      if (bmi < LEVELS[i].max) return LEVELS[i];
    }
    return LEVELS[LEVELS.length - 1];
  }

  function resetBmi(message) {
    setText(bmiValue, '--');
    setText(bmiLevel, '等待输入');
    setText(bmiTip, message || '输入身高体重，立刻出结果。');
    if (bmiResult) {
      bmiResult.classList.remove('has-value');
      bmiResult.removeAttribute('data-level');
    }
    if (bmiMarker) bmiMarker.style.left = '50%';
  }

  if (bmiForm) {
    bmiForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var height = parseFloat(heightInput ? heightInput.value : '');
      var weight = parseFloat(weightInput ? weightInput.value : '');
      var heightOk = isFinite(height) && height >= 100 && height <= 230;
      var weightOk = isFinite(weight) && weight >= 25 && weight <= 250;

      if (!heightOk || !weightOk) {
        resetBmi('请填写 100–230 cm 的身高，和 25–250 kg 的体重。');
        showToast('身高和体重都填对，才抬得起杠。');
        if (!heightOk && heightInput) {
          heightInput.focus();
        } else if (weightInput) {
          weightInput.focus();
        }
        return;
      }

      var bmi = weight / Math.pow(height / 100, 2);
      var rounded = Math.round(bmi * 10) / 10;
      var level = classify(bmi);

      setText(bmiValue, rounded.toFixed(1));
      setText(bmiLevel, level.label);
      setText(bmiTip, level.tip);
      if (bmiResult) {
        bmiResult.classList.add('has-value');
        bmiResult.dataset.level = level.key;
      }
      if (bmiMarker) {
        var pos = ((bmi - 14) / (34 - 14)) * 100;
        pos = Math.max(3, Math.min(97, pos));
        bmiMarker.style.left = pos + '%';
      }
      showToast('BMI ' + rounded.toFixed(1) + ' · ' + level.label + '。数字只是参考，动起来才算数。');
    });
  }

  /* ---------- 会员价格快捷选择 ---------- */
  $$('.plan-card__btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      showToast('已选「' + btn.dataset.plan + '」：到前台说一声“今天不鸽”，直接开练。');
    });
  });
})();
