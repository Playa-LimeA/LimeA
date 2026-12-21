/* 闲置小岛 SECOND HAND ISLAND · 分类筛选 / 点赞 / 发布闲置 / 跨站传送门。纯原生 JS，无依赖、无网络请求。 */
(function () {
  'use strict';

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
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

  /* 1. 商品数据 */
  var ITEMS = [
    { id: 'camera', emoji: '📷', name: '胶片相机（闲置吃灰版）', price: 188, condition: '九成新', seller: '小汐', place: '青柠港', category: '数码', likes: 12 },
    { id: 'chair', emoji: '🪑', name: '藤编摇椅（适合看海发呆）', price: 120, condition: '八成新', seller: '海风广场 302', place: '海风广场', category: '家居', likes: 7 },
    { id: 'tee', emoji: '👕', name: '白鲸汽水联名 T 恤 L 码', price: 45, condition: '全新带吊牌', seller: '蓝色大肥鱼', place: '旧码头', category: '服饰', likes: 15 },
    { id: 'book-plants', emoji: '📚', name: '《澄湾植物图鉴》签名版', price: 32, condition: '几乎全新', seller: '灯塔管理员老周', place: '灯塔景区', category: '书籍', likes: 9 },
    { id: 'headphone', emoji: '🎧', name: '降噪耳机（左耳有点小脾气）', price: 210, condition: '七成新', seller: '已老实的码农', place: '学府路', category: '数码', likes: 6 },
    { id: 'pot', emoji: '🍳', name: '小奶锅（煮泡面刚刚好）', price: 28, condition: '八成新', seller: '夜猫子 2 号', place: '潮汐大道', category: '家居', likes: 4 },
    { id: 'scarf', emoji: '🧣', name: '手织围巾（328 个晴天用不上）', price: 36, condition: '全新', seller: '慢慢', place: '旧码头', category: '服饰', likes: 8 },
    { id: 'book-code', emoji: '📖', name: '《手搓前端的一百种姿势》', price: 19, condition: '九成新', seller: '汐灵实习生', place: '海风广场', category: '书籍', likes: 11 }
  ];
  var COVER_CLASS = { '数码': 'cover-digital', '书籍': 'cover-book', '家居': 'cover-home', '服饰': 'cover-wear' };
  var CATEGORY_EMOJI = { '数码': '🎮', '书籍': '📚', '家居': '🛋️', '服饰': '👗' };

  var itemGrid = $('item-grid'), marketCount = $('market-count');
  var categoryBtns = Array.prototype.slice.call(document.querySelectorAll('.filter-row [data-category]'));
  var countEls = Array.prototype.slice.call(document.querySelectorAll('[data-count]'));
  var state = { category: 'all', liked: {}, freshId: null };

  function itemCard(item) {
    var liked = Boolean(state.liked[item.id]);
    var cover = COVER_CLASS[item.category] || 'cover-home';
    return '<article class="item-card' + (state.freshId === item.id ? ' is-fresh' : '') + '" data-id="' + item.id + '" data-category="' + item.category + '">' +
      '<div class="item-cover ' + cover + '">' +
        '<span class="item-emoji" aria-hidden="true">' + item.emoji + '</span>' +
        '<span class="item-condition">' + escapeHtml(item.condition) + '</span>' +
        '<span class="item-price"><small>¥</small>' + item.price + '</span>' +
      '</div>' +
      '<div class="item-body">' +
        '<h3 class="item-name">' + escapeHtml(item.name) + '</h3>' +
        '<p class="item-seller">卖家：' + escapeHtml(item.seller) + ' · ' + escapeHtml(item.place) + '</p>' +
        '<div class="item-foot">' +
          '<span class="item-cat">' + item.category + '</span>' +
          '<button class="like-btn' + (liked ? ' is-liked' : '') + '" type="button" data-like="' + item.id + '" aria-pressed="' + (liked ? 'true' : 'false') + '" aria-label="给「' + escapeHtml(item.name) + '」点赞">' +
            '<span class="heart" aria-hidden="true">♥</span><span class="like-count">' + item.likes + '</span>' +
          '</button>' +
        '</div>' +
      '</div>' +
    '</article>';
  }

  function updateCounts(visibleCount) {
    var total = ITEMS.length;
    countEls.forEach(function (el) {
      var key = el.getAttribute('data-count');
      if (key === 'all') { el.textContent = String(total); return; }
      el.textContent = String(ITEMS.filter(function (item) { return item.category === key; }).length);
    });
    if (marketCount) marketCount.textContent = '岛上共有 ' + total + ' 件闲置 · 当前显示 ' + visibleCount + ' 件';
  }

  function renderItems() {
    if (!itemGrid) return;
    var visible = ITEMS.filter(function (item) { return state.category === 'all' || item.category === state.category; });
    updateCounts(visible.length);
    if (!visible.length) {
      itemGrid.innerHTML = '<div class="empty-state"><strong>这个分类还空着</strong><p>不如你来当第一个岛民，在下面发布一件闲置。</p></div>';
      return;
    }
    itemGrid.innerHTML = visible.map(itemCard).join('');
  }

  function setCategory(category) {
    state.category = category;
    categoryBtns.forEach(function (btn) {
      var active = btn.getAttribute('data-category') === category;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    renderItems();
  }

  categoryBtns.forEach(function (btn) {
    btn.addEventListener('click', function () { setCategory(btn.getAttribute('data-category')); });
  });

  /* 点赞 */
  if (itemGrid) {
    itemGrid.addEventListener('click', function (event) {
      var btn = event.target.closest ? event.target.closest('[data-like]') : null;
      if (!btn) return;
      var id = btn.getAttribute('data-like');
      var item = ITEMS.filter(function (entry) { return entry.id === id; })[0];
      if (!item) return;
      var liked = !state.liked[id];
      state.liked[id] = liked;
      item.likes += liked ? 1 : -1;
      btn.classList.toggle('is-liked', liked);
      btn.setAttribute('aria-pressed', liked ? 'true' : 'false');
      var countEl = btn.querySelector('.like-count');
      if (countEl) countEl.textContent = String(item.likes);
    });
  }

  /* 2. 发布闲置 */
  var postForm = $('post-form'), postName = $('post-name'), postPrice = $('post-price'), postCategory = $('post-category'), postError = $('post-error');

  function setError(message) {
    if (!postError) return;
    postError.textContent = message || '';
    postError.hidden = !message;
  }

  function markInvalid(input, invalid) {
    if (input) { if (invalid) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
  }

  if (postForm) {
    postForm.addEventListener('submit', function (event) {
      event.preventDefault();
      if (!postName || !postPrice || !postCategory) return;
      var name = postName.value.trim();
      var priceRaw = postPrice.value.trim();
      var price = Number(priceRaw);
      var category = postCategory.value;

      if (!name) {
        setError('先给闲置起个名字吧，比如“九成新台灯”。');
        markInvalid(postName, true);
        markInvalid(postPrice, false);
        postName.focus();
        return;
      }
      if (!priceRaw || !isFinite(price) || price <= 0 || price > 99999) {
        setError('价格要填一个 1 到 99999 之间的数字，想白送也请写 1 元。');
        markInvalid(postName, false);
        markInvalid(postPrice, true);
        postPrice.focus();
        return;
      }
      markInvalid(postName, false); markInvalid(postPrice, false); setError('');

      var item = {
        id: 'user-' + Date.now(),
        emoji: CATEGORY_EMOJI[category] || '📦',
        name: name,
        price: Math.round(price),
        condition: '刚刚上架',
        seller: '你（小岛新人）',
        place: '澄湾',
        category: category,
        likes: 0
      };
      ITEMS.unshift(item);
      state.freshId = item.id;
      postForm.reset();
      setCategory('all');
      showToast('「' + item.name + '」已挂上小岛，坐等有缘人～');

      var firstCard = itemGrid ? itemGrid.querySelector('.item-card') : null;
      if (firstCard) firstCard.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
      setTimeout(function () { if (state.freshId === item.id) state.freshId = null; }, 1800);
    });
  }

  renderItems();

  /* 3. 页头滚动阴影 */
  var header = $('site-header');
  function onScroll() { if (header) header.classList.toggle('is-scrolled', window.scrollY > 8); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
})();
