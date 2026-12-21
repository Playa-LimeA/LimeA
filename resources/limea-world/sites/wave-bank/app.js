/* 潮汐银行 TIDE BANK · 官网交互
   纯原生脚本，无依赖、无网络请求；所有数据内联。 */
(() => {
  'use strict';

  const $ = (selector, scope) => (scope || document).querySelector(selector);
  const $$ = (selector, scope) => Array.from((scope || document).querySelectorAll(selector));
  const reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  /* ---------- 轻提示 ---------- */
  const toast = $('#worldToast');
  let toastTimer = null;

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2800);
  }

  /* ---------- 跨站传送门拦截 ---------- */
  document.addEventListener('click', (event) => {
    const link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    const host = link.dataset.host;
    document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host, label: link.textContent.trim() } }));
    if (window.parent !== window) window.parent.postMessage({ type: 'limea-world:navigate', host }, '*');
    showToast('已拦截前往 ' + host + ' 的传送门');
  });

  /* ---------- 利息计算器 ---------- */
  const MIN = 10000;
  const MAX = 1000000;

  const TERMS = {
    current: {
      rate: 0.0025,
      years: 1,
      termLabel: '活期 · 年利率 0.25%（按 1 年估算）',
      method: '单利 · 按 1 年估算'
    },
    '1y': {
      rate: 0.0155,
      years: 1,
      termLabel: '定期 1 年 · 年利率 1.55%',
      method: '单利 · 存期 1 年'
    },
    '3y': {
      rate: 0.026,
      years: 3,
      termLabel: '定期 3 年 · 年利率 2.60%',
      method: '单利 · 存期 3 年'
    }
  };

  const state = { principal: 100000, term: '3y' };
  const input = $('#principalInput');
  const range = $('#principalRange');
  const chips = $$('.calc-chip[data-amount]');
  const termButtons = $$('.term-btn[data-term]');
  const resultBox = $('#calcResult');
  const interestValue = $('#interestValue');
  const totalValue = $('#totalValue');
  const termLabel = $('#termLabel');
  const principalValue = $('#principalValue');
  const methodValue = $('#methodValue');
  const calcSummary = $('#calcSummary');
  const calculator = $('#calculator');
  const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const formatYuan = (value) => '¥' + money.format(value);
  const clamp = (value) => Math.min(MAX, Math.max(MIN, value));

  function syncChips() {
    chips.forEach((chip) => {
      chip.classList.toggle('is-active', Number(chip.dataset.amount) === state.principal);
    });
  }

  function syncTerms() {
    termButtons.forEach((btn) => {
      const active = btn.dataset.term === state.term;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function updateResult() {
    const term = TERMS[state.term] || TERMS['3y'];
    const principal = state.principal;
    const interest = Math.round(principal * term.rate * term.years * 100) / 100;
    const total = principal + interest;

    if (interestValue) interestValue.textContent = formatYuan(interest);
    if (totalValue) totalValue.textContent = formatYuan(total);
    if (principalValue) principalValue.textContent = formatYuan(principal);
    if (termLabel) termLabel.textContent = term.termLabel;
    if (methodValue) methodValue.textContent = term.method;
    if (calcSummary) {
      calcSummary.textContent = '本金 ' + formatYuan(principal) + '，' + term.termLabel + '，到期利息 ' + formatYuan(interest) + '，本息合计 ' + formatYuan(total) + '。';
    }
  }

  function applyPrincipal(value, options) {
    const opts = options || {};
    if (!Number.isFinite(value)) value = MIN;
    const rounded = clamp(Math.round(value / 1000) * 1000);
    state.principal = rounded;
    if (opts.syncInput !== false && input) input.value = String(rounded);
    if (opts.syncRange !== false && range) range.value = String(clamp(Math.round(rounded / 10000) * 10000));
    syncChips();
    updateResult();
  }

  if (input && range) {
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (raw === '') {
        state.principal = 0;
        range.value = String(MIN);
        syncChips();
        updateResult();
        return;
      }
      const num = Number(raw);
      if (!Number.isFinite(num)) return;
      state.principal = clamp(Math.round(num / 1000) * 1000);
      range.value = String(clamp(Math.round(state.principal / 10000) * 10000));
      syncChips();
      updateResult();
    });

    input.addEventListener('change', () => applyPrincipal(Number(input.value), { syncRange: true }));

    range.addEventListener('input', () => {
      applyPrincipal(Number(range.value), { syncInput: true, syncRange: false });
    });
  }

  chips.forEach((chip) => {
    chip.addEventListener('click', () => applyPrincipal(Number(chip.dataset.amount)));
  });

  termButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!TERMS[btn.dataset.term]) return;
      state.term = btn.dataset.term;
      syncTerms();
      updateResult();
    });
  });

  $$('.rate-calc[data-term]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!TERMS[btn.dataset.term]) return;
      state.term = btn.dataset.term;
      syncTerms();
      updateResult();
      if (calculator) calculator.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' });
      if (resultBox && !reduceMotion.matches) {
        resultBox.classList.remove('is-pulse');
        void resultBox.offsetWidth;
        resultBox.classList.add('is-pulse');
      }
    });
  });

  $$('.rate-calc[data-consult]').forEach((btn) => {
    btn.addEventListener('click', () => {
      showToast('房贷方案需要面签，欢迎到任一网点，客户经理会为你逐项拆解。');
    });
  });

  syncTerms();
  applyPrincipal(100000);
})();
