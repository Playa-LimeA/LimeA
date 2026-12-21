/* 潮汐码农学院 TIDE CODE ACADEMY · 官网交互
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
  /* ---------- 学习路线 ---------- */
  const ROUTES = {
    frontend: {
      no: '01', name: '前端路线', en: 'FRONTEND ENGINEER',
      summary: '从一张白纸到上线一个能用的网页应用，把审美和工程一起练出来。',
      duration: '16 周 · 每周 10 小时', fit: '零基础 / 想做出看得见的作品',
      outcome: '一个部署上线、能写进简历的完整项目',
      stages: [
        { title: '基础语法与浏览器', desc: 'HTML、CSS、JavaScript 三件套，先手搓一个能上线的个人主页。', tag: '跑通' },
        { title: '工程化与框架', desc: '组件化思维、状态管理，把页面拆成能维护的积木。', tag: '上手' },
        { title: '真实接口与联调', desc: 'HTTP、鉴权、缓存，第一次把前端和后端真正接上。', tag: '联调' },
        { title: '上线与复盘', desc: '部署、性能、可观测，做一次完整的从 0 到 1。', tag: '上线' }
      ]
    },
    backend: {
      no: '02', name: '后端路线', en: 'BACKEND ENGINEER',
      summary: '从数据库到服务部署，学会让系统在人一多的时候也不慌。',
      duration: '16 周 · 每周 10 小时', fit: '喜欢拆解逻辑 / 对数据与规则敏感',
      outcome: '一个带鉴权、能扛住并发演示的 API 服务',
      stages: [
        { title: '语言与数据建模', desc: '选一门后端语言，学会用数据库表达真实世界。', tag: '跑通' },
        { title: 'API 与服务拆分', desc: 'REST、鉴权、事务，让接口既稳又好懂。', tag: '上手' },
        { title: '并发与消息队列', desc: '缓存、异步、削峰，处理“人一多就崩”的经典难题。', tag: '抗压' },
        { title: '部署与故障演练', desc: '容器、日志、告警，亲手修一次模拟线上事故。', tag: '上线' }
      ]
    },
    ai: {
      no: '03', name: 'AI 应用路线', en: 'AI APPLICATION ENGINEER',
      summary: '不止会写提示词，而是把模型接进真实流程，做出真能干活的助手。',
      duration: '16 周 · 每周 10 小时', fit: '有基础编程概念 / 想把模型用进业务',
      outcome: '一个带知识库与工具调用、可评测的 AI 应用',
      stages: [
        { title: 'Python 与模型基础', desc: '提示词、上下文、调用成本，先把模型用明白。', tag: '跑通' },
        { title: 'RAG 与知识库', desc: '切分、召回、重排，让回答有据可查。', tag: '检索' },
        { title: 'Agent 与工具调用', desc: '规划、记忆、函数调用，做一个真能干活的助手。', tag: '工具' },
        { title: '评测与上线', desc: '离线评测、护栏、灰度，不烧心地上生产。', tag: '评测' }
      ]
    }
  };

  const tabs = $$('.route-tab');
  const panel = $('#routePanel');
  const stagesEl = $('#routeStages');
  const fields = {
    no: $('#routeNo'), name: $('#routeName'), en: $('#routeEn'), summary: $('#routeSummary'),
    duration: $('#routeDuration'), fit: $('#routeFit'), outcome: $('#routeOutcome')
  };

  function renderRoute(id, animate) {
    const data = ROUTES[id];
    if (!data || !panel || !stagesEl) return;
    tabs.forEach((tab) => {
      const active = tab.dataset.route === id;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', 'route-tab-' + id);
    Object.keys(fields).forEach((key) => {
      if (fields[key]) fields[key].textContent = data[key];
    });
    const items = data.stages.map((stage, index) => {
      const li = document.createElement('li');
      const no = document.createElement('span');
      no.className = 'stage__no';
      no.textContent = String(index + 1).padStart(2, '0');
      const wrap = document.createElement('div');
      const title = document.createElement('h4');
      title.textContent = stage.title;
      const desc = document.createElement('p');
      desc.textContent = stage.desc;
      wrap.append(title, desc);
      const tag = document.createElement('span');
      tag.className = 'stage__tag';
      tag.textContent = stage.tag;
      li.append(no, wrap, tag);
      return li;
    });
    stagesEl.replaceChildren(...items);
    if (animate !== false && !reduceMotion.matches) {
      panel.classList.remove('is-switching');
      void panel.offsetWidth;
      panel.classList.add('is-switching');
    }
  }

  if (tabs.length) {
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => renderRoute(tab.dataset.route, true));
    });
    const tablist = tabs[0].parentElement;
    tablist.addEventListener('keydown', (event) => {
      const tab = event.target.closest('.route-tab');
      if (!tab) return;
      const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      let index = tabs.indexOf(tab);
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') index = (index - 1 + tabs.length) % tabs.length;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') index = (index + 1) % tabs.length;
      if (event.key === 'Home') index = 0;
      if (event.key === 'End') index = tabs.length - 1;
      const next = tabs[index];
      if (!next) return;
      next.focus();
      renderRoute(next.dataset.route, true);
    });
  }

  /* ---------- 代码复制 ---------- */
  const copyBtn = $('#copyBtn');
  const codeLines = $('#codeLines');
  let copyTimer = null;

  function getCodeText() {
    if (!codeLines) return '';
    return Array.from(codeLines.children).map((line) => line.textContent.replace(/\u00a0/g, '')).join('\n');
  }

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch (error) { /* 回退到旧版复制 */ }
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:-1000px;opacity:0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (error) { ok = false; }
    area.remove();
    return ok;
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(getCodeText());
      copyBtn.textContent = '已复制';
      copyBtn.classList.add('is-copied');
      showToast(ok ? '代码已复制，去终端里跑跑看。' : '浏览器没放行剪贴板，可以手动选中代码复制。');
      window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => {
        copyBtn.textContent = '复制代码';
        copyBtn.classList.remove('is-copied');
      }, 1800);
    });
  }

  /* ---------- 报名意向 ---------- */
  const enrollBtn = $('#enrollBtn');
  const seatCount = $('#seatCount');
  let seats = seatCount ? Number(seatCount.textContent) || 27 : 27;

  if (enrollBtn) {
    enrollBtn.addEventListener('click', () => {
      if (seats < 32) {
        seats += 1;
        if (seatCount) seatCount.textContent = String(seats);
        showToast('报名意向已记录：第 ' + seats + ' 个座位先替你留着，教务老师会联系你。');
      } else {
        showToast('32 个座位已满，已把你放进候补名单，下期优先通知。');
      }
    });
  }

  renderRoute('frontend', false);
})();
