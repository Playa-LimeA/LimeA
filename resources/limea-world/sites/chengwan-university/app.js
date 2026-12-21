/* 澄湾大学 CHENGWAN UNIVERSITY · 官网交互
   纯原生脚本，无依赖、无网络请求；所有数据内联。 */
(() => {
  'use strict';

  document.documentElement.classList.add('js');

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

  /* ---------- 院系切换 ---------- */
  const DEPTS = {
    ocean: {
      index: '01 / 04',
      tag: '离海最近的一间教室',
      name: '海洋科学学院',
      en: 'SCHOOL OF OCEAN SCIENCE',
      lead: '把整片澄湾当成实验室。',
      desc: '我们研究潮汐、近岸生态与海平面变化。课堂一半在教室，一半在码头和观测站；作业可能是分析一组水温数据，也可能是跟着渔船记录一次真实的涨潮。',
      courses: ['物理海洋学', '近岸生态观测', '海洋数据可视化'],
      fact: '每学期 2 次出海实习',
      quote: '“先学会听潮水，再学会读数据。”'
    },
    literature: {
      index: '02 / 04',
      tag: '把海风写进句子里',
      name: '文学院',
      en: 'SCHOOL OF LITERATURE',
      lead: '先学会好好说话，再学会好好生活。',
      desc: '中文、新闻与创意写作三个方向，共用一间能看到海的阅览室。老师不太爱讲标准答案，更愿意陪你把一个句子改到它自己站得住。校刊《潮声》每期都由学生自己采、自己写、自己排版。',
      courses: ['现代文学与海港城市', '非虚构写作', '校报编辑部实务'],
      fact: '每年 4 期《潮声》校刊',
      quote: '“写不出来的时候，就去海边走一走。”'
    },
    cs: {
      index: '03 / 04',
      tag: '让想法先跑起来',
      name: '计算机学院',
      en: 'SCHOOL OF COMPUTING',
      lead: '不背八股，先做出能用的东西。',
      desc: '从第一行代码到上线一个真实项目，课程围着“动手”两个字转。我们和海洋科学学院共建“人工智能与海洋数据”微专业，也常去码头帮渔民做潮汐提醒小工具。',
      courses: ['程序设计基础', '人机交互与前端', '机器学习入门'],
      fact: '每届 1 次 48 小时创客马拉松',
      quote: '“先跑通，再优雅。剩下的交给咖啡和海风。”'
    },
    design: {
      index: '04 / 04',
      tag: '把日常过得好看一点',
      name: '设计学院',
      en: 'SCHOOL OF DESIGN',
      lead: '在渔村、街巷和日常里找灵感。',
      desc: '视觉传达、环境设计与数字媒体三个方向，画室的天窗从早到晚都亮着。大二开始接手真实课题：老街导视、海洋馆海报、社区花园，作品会真的出现在澄湾的街头。',
      courses: ['版式与字体设计', '环境叙事与公共空间', '动态视觉设计'],
      fact: '每学期 1 次渔村驻留采风',
      quote: '“好看不是装饰，是把事情说清楚。”'
    }
  };

  const tablist = $('.dept-tabs');
  const tabs = $$('.dept-tab');
  const panel = $('#deptPanel');
  const deptFields = {
    index: $('#deptIndex'),
    tag: $('#deptTag'),
    name: $('#deptName'),
    en: $('#deptEn'),
    lead: $('#deptLead'),
    desc: $('#deptDesc'),
    courses: $('#deptCourses'),
    fact: $('#deptFact'),
    quote: $('#deptQuote')
  };

  function renderDept(id, animate) {
    const data = DEPTS[id];
    if (!data || !panel) return;
    tabs.forEach((tab) => {
      const active = tab.dataset.dept === id;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', 'tab-' + id);
    Object.keys(deptFields).forEach((key) => {
      const node = deptFields[key];
      if (!node) return;
      if (key === 'courses') {
        const items = data.courses.map((course) => {
          const li = document.createElement('li');
          li.textContent = course;
          return li;
        });
        node.replaceChildren(...items);
      } else {
        node.textContent = data[key];
      }
    });
    if (animate !== false && !reduceMotion.matches) {
      panel.classList.remove('is-switching');
      void panel.offsetWidth;
      panel.classList.add('is-switching');
    }
  }

  if (tablist && tabs.length) {
    tablist.addEventListener('click', (event) => {
      const tab = event.target.closest('.dept-tab');
      if (tab) renderDept(tab.dataset.dept, true);
    });
    tablist.addEventListener('keydown', (event) => {
      const tab = event.target.closest('.dept-tab');
      if (!tab) return;
      const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      let index = tabs.indexOf(tab);
      if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') index = (index - 1 + tabs.length) % tabs.length;
      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') index = (index + 1) % tabs.length;
      if (event.key === 'Home') index = 0;
      if (event.key === 'End') index = tabs.length - 1;
      const next = tabs[index];
      if (!next) return;
      next.focus();
      renderDept(next.dataset.dept, true);
    });
  }

  /* ---------- 招生问答手风琴 ---------- */
  const faqItems = $$('.faq__item');

  faqItems.forEach((item) => {
    const button = $('.faq__q', item);
    if (!button) return;
    button.addEventListener('click', () => {
      const shouldOpen = button.getAttribute('aria-expanded') !== 'true';
      faqItems.forEach((other) => {
        const otherButton = $('.faq__q', other);
        const answer = $('.faq__a', other);
        if (!otherButton || !answer) return;
        const open = other === item && shouldOpen;
        other.classList.toggle('is-open', open);
        otherButton.setAttribute('aria-expanded', String(open));
        answer.hidden = !open;
      });
    });
  });

  /* ---------- 开放日预约 ---------- */
  const openDayBtn = $('#openDayBtn');
  if (openDayBtn) openDayBtn.addEventListener('click', () => showToast('已为你留好位置：6 月 28 日 10:00，钟楼草坪见。'));

  /* ---------- 滚动入场 ---------- */
  const revealEls = $$('[data-reveal]');
  const revealAll = () => revealEls.forEach((el) => el.classList.add('is-visible'));

  if (reduceMotion.matches || !('IntersectionObserver' in window)) {
    revealAll();
  } else {
    const observer = new IntersectionObserver((entries, io) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        io.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.1 });
    revealEls.forEach((el) => observer.observe(el));
    if (typeof reduceMotion.addEventListener === 'function') {
      reduceMotion.addEventListener('change', (event) => {
        if (event.matches) { observer.disconnect(); revealAll(); }
      });
    }
  }
})();
