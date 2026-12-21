/* 澄湾人才网 CHENGWAN JOBS · 职位搜索 / 类别筛选 / 模拟投递 / 跨站传送门。纯原生 JS，无依赖、无网络请求。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  /* 轻提示 */
  var toastEl = $('toast'), toastTimer = null;
  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('is-visible'); }, 2800);
  }

  /* 跨站传送门：拦截点击，交给宿主处理 */
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host;
    document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host: host, label: link.textContent.trim() } }));
    if (window.parent !== window) window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
    showToast('已拦截前往 ' + host + ' 的传送门');
  });

  /* 1. 职位数据与状态 */
  var JOBS = [
    { id: 'frontend', title: '前端开发工程师（手搓界面方向）', company: '汐灵智能', mark: '汐', color: '#2563EB', category: '技术', salary: '15–22K', location: '海风广场 · 汐灵大厦', tags: ['五险一金', '弹性打卡', '双休', '不加班'], hot: true },
    { id: 'design', title: '品牌视觉设计师', company: '白鲸汽水', mark: '鲸', color: '#0EA5E9', category: '设计', salary: '10–15K', location: '旧码头 · 汽水厂文创园', tags: ['双休', '汽水自由', '活人感团队'], hot: true },
    { id: 'ops', title: '新媒体运营', company: '澄湾海洋馆', mark: '海', color: '#0D9488', category: '运营', salary: '8–12K', location: '珊瑚湾 · 海洋馆办公区', tags: ['包午餐', '员工家属票', '从从容容'], hot: false },
    { id: 'barista', title: '咖啡师（可带薪学徒）', company: '青柠咖啡', mark: '柠', color: '#4C9A2A', category: '餐饮', salary: '6–9K', location: '青柠港 · 海风大道', tags: ['包吃住', '手冲培训', '不烧心'], hot: false },
    { id: 'backend', title: '后端开发工程师（Go）', company: '潮汐银行', mark: '潮', color: '#1E5A8A', category: '技术', salary: '18–26K', location: '潮汐大道 · 金融中心', tags: ['六险二金', '住房补贴', '双休', '不打卡'], hot: true }
  ];

  var jobList = $('job-list'), resultCount = $('result-count'), keywordInput = $('keyword');
  var categoryBtns = Array.prototype.slice.call(document.querySelectorAll('[data-category]'));
  var state = { keyword: '', category: 'all', applied: {} };

  function matches(job) {
    if (state.category !== 'all' && job.category !== state.category) return false;
    var kw = state.keyword.trim().toLowerCase();
    if (!kw) return true;
    var haystack = [job.title, job.company, job.location, job.category, job.tags.join(' ')].join(' ').toLowerCase();
    return haystack.indexOf(kw) !== -1;
  }

  function jobCard(job) {
    var applied = Boolean(state.applied[job.id]);
    var tags = job.tags.map(function (t) { return '<span class="tag">' + t + '</span>'; }).join('');
    return '<article class="job-card">' +
      '<div class="job-logo" style="--logo-bg:' + job.color + '" aria-hidden="true">' + job.mark + '</div>' +
      '<div class="job-main">' +
        '<div class="job-title-row"><h3>' + job.title + '</h3>' + (job.hot ? '<span class="hot-badge">热招</span>' : '') + '</div>' +
        '<p class="job-company">' + job.company + '<span class="dot">·</span>' + job.location + '</p>' +
        '<div class="job-tags"><span class="tag tag-cat">' + job.category + '</span>' + tags + '</div>' +
      '</div>' +
      '<div class="job-side">' +
        '<p class="job-salary">' + job.salary + '</p>' +
        '<button class="apply-btn' + (applied ? ' is-applied' : '') + '" type="button" data-apply="' + job.id + '"' + (applied ? ' disabled' : '') + '>' + (applied ? '已投递' : '投递') + '</button>' +
      '</div>' +
    '</article>';
  }

  function renderJobs() {
    if (!jobList) return;
    var visible = JOBS.filter(matches);
    if (resultCount) resultCount.textContent = '共 ' + JOBS.length + ' 个职位 · 当前显示 ' + visible.length + ' 个';
    if (!visible.length) {
      var kw = escapeHtml(state.keyword.trim());
      jobList.innerHTML = '<div class="job-empty">' +
        '<strong>没有找到匹配的职位</strong>' +
        '<p>' + (kw ? '没搜到和「' + kw + '」相关的岗位。' : '这个类别暂时没有在招职位。') + '换个关键词，或者放宽一点条件试试。</p>' +
        '<button class="btn btn-ghost" type="button" data-clear-filter>清空筛选</button>' +
      '</div>';
      return;
    }
    jobList.innerHTML = visible.map(jobCard).join('');
  }

  function clearFilter() {
    state.keyword = '';
    state.category = 'all';
    if (keywordInput) keywordInput.value = '';
    categoryBtns.forEach(function (btn) {
      var active = btn.getAttribute('data-category') === 'all';
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    renderJobs();
  }

  categoryBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.category = btn.getAttribute('data-category');
      categoryBtns.forEach(function (other) {
        var active = other === btn;
        other.classList.toggle('is-active', active);
        other.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderJobs();
    });
  });

  if (keywordInput) {
    keywordInput.addEventListener('input', function () {
      state.keyword = keywordInput.value;
      renderJobs();
    });
  }

  if (jobList) {
    jobList.addEventListener('click', function (event) {
      var target = event.target;
      if (!target.closest) return;
      if (target.closest('[data-clear-filter]')) { clearFilter(); return; }
      var btn = target.closest('[data-apply]');
      if (!btn) return;
      var jobId = btn.getAttribute('data-apply');
      var job = JOBS.filter(function (item) { return item.id === jobId; })[0];
      if (!job || state.applied[jobId]) return;
      state.applied[jobId] = true;
      btn.disabled = true;
      btn.classList.add('is-applied');
      btn.textContent = '已投递';
      showToast('已把简历投给「' + job.company + ' · ' + job.title + '」，HR 说三天内给回音。');
    });
  }

  renderJobs();

  /* 2. 页头滚动阴影 */
  var header = $('site-header');
  function onScroll() { if (header) header.classList.toggle('is-scrolled', window.scrollY > 8); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
})();
