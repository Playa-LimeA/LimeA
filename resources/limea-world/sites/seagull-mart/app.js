/* =========================================================
   海猫便利店 SEAGULL MART · app.js
   ========================================================= */
(() => {
  'use strict';

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const KEY = 'seagull-mart:';
  const store = {
    get(k, d) { try { const v = localStorage.getItem(KEY + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch { /* 隐私模式 */ } }
  };

  /* ---------- Toast ---------- */
  const toastEl = $('#toast');
  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2200);
  }

  /* ---------- 导航 ---------- */
  const navToggle = $('#navToggle');
  const nav = $('#primaryNav');
  navToggle.addEventListener('click', () => {
    const open = navToggle.getAttribute('aria-expanded') !== 'true';
    navToggle.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('is-open', open);
  });
  $$('a', nav).forEach(a => a.addEventListener('click', () => {
    navToggle.setAttribute('aria-expanded', 'false');
    nav.classList.remove('is-open');
  }));

  const sections = $$('main section[id]');
  const navLinks = $$('.primary-nav a');
  const spy = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (!e.isIntersecting) return;
      navLinks.forEach(a => a.classList.toggle('is-active', a.getAttribute('href') === '#' + e.target.id));
    });
  }, { rootMargin: '-45% 0px -50% 0px' });
  sections.forEach(s => spy.observe(s));

  /* ---------- 出场动画 & 数字 ---------- */
  const io = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (!e.isIntersecting) return;
      e.target.classList.add('is-in');
      io.unobserve(e.target);
    });
  }, { threshold: .12 });
  const observeReveal = root => $$('.reveal', root).forEach(el => io.observe(el));
  observeReveal(document);

  function countUp(el) {
    const to = +el.dataset.count;
    const start = performance.now();
    const dur = 1400;
    const tick = now => {
      const p = Math.min(1, (now - start) / dur);
      el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3))).toLocaleString('zh-CN');
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  $$('[data-count]').forEach(countUp);

  /* ---------- 时钟 / 昼夜 ---------- */
  const hour = () => new Date().getHours();
  const pad = n => String(n).padStart(2, '0');
  function updateClock() {
    const d = new Date();
    $('#heroClock').textContent = `澄湾时间 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    // 彩蛋：凌晨 3:28
    if (d.getHours() === 3 && d.getMinutes() === 28) {
      $('#heroClock').textContent = '澄湾时间 03:28 · 请不要在意';
    }
  }
  updateClock();
  setInterval(updateClock, 15000);

  const dayNightBtn = $('#dayNight');
  function setNight(on) {
    document.body.classList.toggle('is-night', on);
    dayNightBtn.textContent = on ? '切换到白天 ☀️' : '切换到夜晚 🌙';
  }
  setNight(hour() >= 19 || hour() < 6);
  dayNightBtn.addEventListener('click', () => setNight(!document.body.classList.contains('is-night')));

  // 自动门 & 海猫
  const door = $('#storeDoor');
  door.addEventListener('mouseenter', () => door.classList.add('is-open'));
  door.addEventListener('mouseleave', () => door.classList.remove('is-open'));
  door.addEventListener('click', () => { door.classList.toggle('is-open'); toast('叮咚～欢迎光临！'); });

  const gull = $('#gull');
  const gullLines = ['咕！', '别戳了，在站岗。', '关东煮的萝卜给我留一块。', '我是店长，不是吉祥物。', '咕咕咕（今天也是晴天）'];
  let gullI = 0;
  gull.addEventListener('click', () => {
    if (gull.classList.contains('fly')) return;
    gull.classList.add('fly');
    toast('海猫店长：' + gullLines[gullI++ % gullLines.length]);
    setTimeout(() => gull.classList.remove('fly'), 1650);
  });

  /* ---------- 积分 ---------- */
  let points = store.get('points', 120);
  function setPoints(v, bump = true) {
    points = Math.max(0, v);
    store.set('points', points);
    $('#pointsHeader').textContent = points;
    $('#pointsMain').textContent = points;
    if (bump) {
      const pill = $('.points-pill');
      pill.classList.add('bump');
      setTimeout(() => pill.classList.remove('bump'), 600);
    }
  }
  setPoints(points, false);

  const today = new Date().toDateString();
  const checkinBtn = $('#checkin');
  function refreshCheckin() {
    const done = store.get('checkin', '') === today;
    checkinBtn.disabled = done;
    checkinBtn.textContent = done ? '今天已签到 ✓' : '每日签到 +50';
  }
  refreshCheckin();
  checkinBtn.addEventListener('click', () => {
    store.set('checkin', today);
    setPoints(points + 50);
    refreshCheckin();
    toast('签到成功，+50 积分！');
  });

  /* ---------- 新品 ---------- */
  const PRODUCTS = [
    { id: 'p1', cat: 'bento', icon: '🍱', bg: '#FFE7C2', name: '照烧鸡腿便当', desc: '整只去骨鸡腿，酱汁是店长熬的。可微波加热 1 分 30 秒。', price: 22.8, kcal: 680, badge: '新品' },
    { id: 'p2', cat: 'bento', icon: '🍛', bg: '#FFF1B8', name: '澄湾海鲜咖喱', desc: '虾仁、鱿鱼、扇贝，来自旧码头渔市清晨的渔获。', price: 26.5, kcal: 720, badge: '新品' },
    { id: 'p3', cat: 'onigiri', icon: '🍙', bg: '#E3F1FF', name: '烤鲑鱼饭团', desc: '海苔另包，吃之前再撕开，保持脆。', price: 7.5, kcal: 210, badge: '' },
    { id: 'p4', cat: 'onigiri', icon: '🍙', bg: '#EAF8D9', name: '青柠梅子饭团', desc: '和青柠咖啡一起开发的小酸味，夏天限定延长到冬天。', price: 6.8, kcal: 185, badge: '人气' },
    { id: 'p5', cat: 'sweet', icon: '🍮', bg: '#FFF4D6', name: '海盐焦糖布丁', desc: '焦糖里加了一小撮青柠港海盐，第一口会愣一下。', price: 9.9, kcal: 260, badge: '新品' },
    { id: 'p6', cat: 'sweet', icon: '🍡', bg: '#FFE3EE', name: '三色团子', desc: '樱花、原味、抹茶。店员小鸥说这是“开心的颜色”。', price: 8.5, kcal: 230, badge: '' },
    { id: 'p7', cat: 'drink', icon: '🥛', bg: '#F1F6FF', name: '北岸牧场鲜牛奶', desc: '每天早上 6 点到店，冷柜第二层左边。', price: 6.5, kcal: 130, badge: '' },
    { id: 'p8', cat: 'drink', icon: '☕', bg: '#EFE3D3', name: '海猫现磨美式', desc: '自助咖啡机，中杯 ¥8，带杯减 ¥1。', price: 8, kcal: 10, badge: '' },
    { id: 'p9', cat: 'collab', icon: '🥤', bg: '#FFF0B3', name: '白鲸汽水 · 海盐柚子', desc: '白鲸汽水 × 海猫便利店联名，仅本店冷柜。', price: 5.5, kcal: 0, badge: '联名' },
    { id: 'p10', cat: 'collab', icon: '🍞', bg: '#F6E6CF', name: '慢慢面包房 · 咖啡卷', desc: '每天 15:00 从老街送来，限量 30 个。', price: 12, kcal: 340, badge: '联名' }
  ];
  let favs = new Set(store.get('favs', []));
  const grid = $('#productGrid');
  grid.innerHTML = PRODUCTS.map(p => `
    <article class="product reveal" data-cat="${p.cat}">
      <div class="product__art" style="--bg:${p.bg}">
        <span aria-hidden="true">${p.icon}</span>
        ${p.badge ? `<em class="product__badge ${p.cat === 'collab' ? 'product__badge--collab' : ''}">${p.badge}</em>` : ''}
        <button class="fav ${favs.has(p.id) ? 'is-on' : ''}" data-id="${p.id}" type="button" aria-label="收藏 ${p.name}" aria-pressed="${favs.has(p.id)}">${favs.has(p.id) ? '♥' : '♡'}</button>
      </div>
      <div class="product__body">
        <h3>${p.name}</h3>
        <p>${p.desc}</p>
        <div class="product__foot">
          <span class="product__price"><small>¥</small>${p.price}</span>
          <span class="product__kcal">${p.kcal} kcal</span>
        </div>
      </div>
    </article>`).join('');
  observeReveal(grid);

  grid.addEventListener('click', e => {
    const b = e.target.closest('.fav');
    if (!b) return;
    const id = b.dataset.id;
    favs.has(id) ? favs.delete(id) : favs.add(id);
    const on = favs.has(id);
    b.classList.toggle('is-on', on);
    b.textContent = on ? '♥' : '♡';
    b.setAttribute('aria-pressed', String(on));
    store.set('favs', [...favs]);
    toast(on ? '已收藏，店员会记住你的（大概）' : '已取消收藏');
  });

  $('#catFilter').addEventListener('click', e => {
    const c = e.target.closest('.chip');
    if (!c) return;
    $$('#catFilter .chip').forEach(x => x.classList.toggle('is-on', x === c));
    $$('.product').forEach(p => p.classList.toggle('is-hidden', c.dataset.cat !== 'all' && p.dataset.cat !== c.dataset.cat));
  });

  /* ---------- 关东煮 ---------- */
  const ODEN = [
    { id: 'daikon', icon: '⚪', name: '萝卜', price: 3, stock: 3 },
    { id: 'egg', icon: '🥚', name: '溏心蛋', price: 3.5, stock: 6 },
    { id: 'konjac', icon: '🔷', name: '魔芋', price: 2, stock: 9 },
    { id: 'tofu', icon: '🟨', name: '油豆腐', price: 2.5, stock: 8 },
    { id: 'fishcake', icon: '🍥', name: '鱼板', price: 3, stock: 8 },
    { id: 'meatball', icon: '🟤', name: '牛肉丸', price: 4, stock: 7 },
    { id: 'sausage', icon: '🌭', name: '脆皮肠', price: 4, stock: 6 },
    { id: 'kelp', icon: '🌿', name: '海带结', price: 2, stock: 10 },
    { id: 'chikuwa', icon: '🥢', name: '竹轮', price: 3, stock: 7 },
    { id: 'shrimp', icon: '🦐', name: '虾丸', price: 4.5, stock: 5 },
    { id: 'mochi', icon: '👝', name: '年糕福袋', price: 5, stock: 4 },
    { id: 'corn', icon: '🌽', name: '玉米', price: 3.5, stock: 6 }
  ];
  const MAX_CUP = 8;
  const halfPrice = () => hour() >= 17 || hour() < 6;
  let cup = [];

  const potCells = $('#potCells');
  potCells.innerHTML = ODEN.map(o => `
    <button class="cell" data-id="${o.id}" type="button" aria-label="${o.name} ¥${o.price}">
      <span class="cell__icon" aria-hidden="true">${o.icon}</span>
      <span class="cell__name">${o.name}</span>
      <span class="cell__price">¥${o.price}</span>
    </button>`).join('');

  $('#odenTime').textContent = halfPrice() ? '🔥 现在第二串半价中' : '⏰ 17:00 后第二串半价';

  function renderCup() {
    const list = $('#cupList');
    if (!cup.length) {
      list.innerHTML = '<li class="cup__empty">杯子还是空的，去锅里夹一串吧</li>';
    } else {
      list.innerHTML = cup.map((o, i) => {
        const half = halfPrice() && i % 2 === 1;
        return `<li><span aria-hidden="true">${o.icon}</span><b>${o.name}</b><em class="${half ? 'half' : ''}">${half ? '半价 ' : ''}¥${(half ? o.price / 2 : o.price).toFixed(1)}</em><button type="button" data-i="${i}" aria-label="拿出 ${o.name}">×</button></li>`;
      }).join('');
    }
    $('#cupCount').textContent = `${cup.length} / ${MAX_CUP}`;
    $('#cupTotal').textContent = '¥' + cupTotal().toFixed(1);
    ODEN.forEach(o => {
      const left = o.stock - cup.filter(c => c.id === o.id).length;
      $(`.cell[data-id="${o.id}"]`).classList.toggle('is-sold', left <= 0);
    });
    const hint = $('#cupHint');
    if (cup.length >= MAX_CUP) hint.textContent = '杯子满了，再放汤就要溢出来了';
    else if (halfPrice()) hint.textContent = '现在是 17:00 后，偶数串自动半价';
    else hint.textContent = '17:00 后第二串半价';
  }
  const cupTotal = () => cup.reduce((s, o, i) => s + (halfPrice() && i % 2 === 1 ? o.price / 2 : o.price), 0);

  potCells.addEventListener('click', e => {
    const c = e.target.closest('.cell');
    if (!c) return;
    if (cup.length >= MAX_CUP) { toast('杯子装不下啦，先结账吧'); return; }
    const o = ODEN.find(x => x.id === c.dataset.id);
    cup.push(o);
    renderCup();
    const left = o.stock - cup.filter(x => x.id === o.id).length;
    if (o.id === 'daikon' && left === 0) toast('萝卜被你夹完了，后面的人要哭了');
  });
  $('#cupList').addEventListener('click', e => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    cup.splice(+b.dataset.i, 1);
    renderCup();
  });
  $('#cupClear').addEventListener('click', () => { cup = []; renderCup(); });
  $('#cupPay').addEventListener('click', () => {
    if (!cup.length) { toast('杯子是空的哦'); return; }
    const total = cupTotal();
    const earned = Math.round(total * 10);
    const extras = [$('#soupMore').checked && '多汤', $('#mustard').checked && '黄芥末'].filter(Boolean).join('、');
    // 扣掉已售库存
    cup.forEach(o => { o.stock -= 1; });
    cup = [];
    renderCup();
    setPoints(points + earned);
    toast(`已结账 ¥${total.toFixed(1)}${extras ? '（' + extras + '）' : ''}，+${earned} 积分`);
  });
  renderCup();

  /* ---------- 饭团排行 ---------- */
  const RANK = [
    { icon: '🍙', name: '金枪鱼蛋黄酱', sub: '连续 141 周第一', n: 4821 },
    { icon: '🍙', name: '烤鲑鱼', sub: '去年冬天差一点就赢了', n: 3967 },
    { icon: '🍙', name: '青柠梅子', sub: '本周 ↑3', n: 3210 },
    { icon: '🍙', name: '照烧鸡肉', sub: '大学城店销量最高', n: 2754 },
    { icon: '🍙', name: '昆布佃煮', sub: '凌晨 3 点卖得最好', n: 1988 }
  ];
  const rankList = $('#rankList');
  rankList.innerHTML = RANK.map((r, i) => `
    <li class="rank">
      <span class="rank__bar" data-w="${Math.round(r.n / RANK[0].n * 100)}"></span>
      <span class="rank__no">${i + 1}</span>
      <span class="rank__icon" aria-hidden="true">${r.icon}</span>
      <span class="rank__name"><b>${r.name}</b><small>${r.sub}</small></span>
      <span class="rank__num">${r.n.toLocaleString('zh-CN')} 个</span>
    </li>`).join('');
  new IntersectionObserver((entries, obs) => {
    if (!entries[0].isIntersecting) return;
    $$('.rank__bar').forEach((b, i) => setTimeout(() => { b.style.width = b.dataset.w + '%'; }, i * 120));
    obs.disconnect();
  }, { threshold: .3 }).observe(rankList);

  /* ---------- 扭蛋 ---------- */
  const BADGES = [
    { id: 'b1', icon: '🐦', name: '站岗店长', c: '#7CC6FE', w: 22 },
    { id: 'b2', icon: '🍙', name: '饭团海猫', c: '#FFFFFF', w: 20 },
    { id: 'b3', icon: '🍢', name: '关东煮海猫', c: '#FFB703', w: 18 },
    { id: 'b4', icon: '🥤', name: '汽水海猫', c: '#C8F04B', w: 14 },
    { id: 'b5', icon: '📦', name: '快递海猫', c: '#F4A261', w: 12 },
    { id: 'b6', icon: '🌙', name: '夜班海猫', c: '#B79CFF', w: 8 },
    { id: 'b7', icon: '☂️', name: '撑伞海猫', c: '#FF9BC2', w: 5, rare: true },
    { id: 'b8', icon: '⭐', name: '第 328 颗星', c: '#FF6B5E', w: 1, rare: true }
  ];
  let owned = new Set(store.get('badges', []));
  const badgesEl = $('#badges');
  function renderBadges() {
    badgesEl.innerHTML = BADGES.map(b => `
      <li class="badge ${owned.has(b.id) ? 'is-got' : ''} ${b.rare ? 'is-rare' : ''}" style="--c:${b.c}" data-name="${b.name}" title="${owned.has(b.id) ? b.name : '未获得'}">${b.icon}</li>`).join('');
    $('#collectCount').textContent = `${owned.size} / ${BADGES.length}`;
  }
  renderBadges();

  function drawBadge() {
    const total = BADGES.reduce((s, b) => s + b.w, 0);
    let r = Math.random() * total;
    for (const b of BADGES) { if ((r -= b.w) < 0) return b; }
    return BADGES[0];
  }

  const knob = $('#gachaKnob');
  const dome = $('#gachaDome');
  const capsule = $('#capsule');
  const result = $('#gachaResult');
  let spinning = false;
  knob.addEventListener('click', () => {
    if (spinning) return;
    if (points < 100) { toast(`积分不够，还差 ${100 - points}。去吃碗关东煮吧！`); return; }
    spinning = true;
    setPoints(points - 100);
    result.innerHTML = '';
    capsule.classList.remove('out');
    knob.classList.remove('turn');
    void knob.offsetWidth;
    knob.classList.add('turn');
    dome.classList.add('shake');

    const b = drawBadge();
    setTimeout(() => {
      dome.classList.remove('shake');
      capsule.style.setProperty('--c', b.c);
      capsule.classList.add('out');
    }, 1200);
    setTimeout(() => {
      const isNew = !owned.has(b.id);
      owned.add(b.id);
      store.set('badges', [...owned]);
      renderBadges();
      result.innerHTML = `<span class="got">${b.icon} ${b.name} ${isNew ? '· 新获得！' : '· 重复了'}${b.rare ? ' ✦稀有' : ''}</span>`;
      if (owned.size === BADGES.length) toast('集齐全部 8 款！请到任意门店领取海猫店长玩偶');
      else if (!isNew) setPoints(points + 20), toast('重复徽章已自动兑换 20 积分');
      spinning = false;
    }, 1900);
  });

  /* ---------- 门店 ---------- */
  const STORES = [
    { name: '青柠港店', addr: '青柠港 旧码头路 9 号', x: 24, y: 64, tags: ['seat', 'oden', 'atm'], note: '海猫店长常驻屋顶' },
    { name: '老街骑楼店', addr: '老街 骑楼巷 21 号', x: 14, y: 22, tags: ['oden'], note: '隔壁就是慢慢面包房' },
    { name: '大学城店', addr: '澄湾大学 南门商业街 3 号', x: 52, y: 22, tags: ['seat', 'oden', 'atm'], note: '考试周通宵自习区开放' },
    { name: '灯塔区店', addr: '灯塔区 岬角路 88 号', x: 86, y: 18, tags: ['atm'], note: '离灯塔景区步行 10 分钟' },
    { name: '中央车站店', addr: '潮汐交通 中央站 B1 层', x: 50, y: 50, tags: ['oden', 'atm'], note: '早高峰饭团补货 3 次' },
    { name: '海滨公园店', addr: '海滨大道 128 号', x: 72, y: 62, tags: ['seat', 'oden'], note: '露台座位，可以看海' },
    { name: '汐灵科技园店', addr: '灯塔区 科技园 A 座 1F', x: 80, y: 36, tags: ['seat', 'atm'], note: '程序员最爱的 23 点补货' },
    { name: '电车终点站店', addr: '复古电车 终点站旁', x: 34, y: 38, tags: ['oden'], note: '电车司机的休息站' }
  ];
  const TAG_LABEL = { seat: '🪑 有座位', oden: '🍢 关东煮', atm: '🏧 ATM' };
  const pinsEl = $('#pins');
  const listEl = $('#storeList');
  pinsEl.innerHTML = STORES.map((s, i) => `<button class="pin" style="left:${s.x}%;top:${s.y}%" data-i="${i}" type="button" aria-label="${s.name}"></button>`).join('');
  listEl.innerHTML = STORES.map((s, i) => `
    <li class="store-item" data-i="${i}" tabindex="0">
      <h3>${s.name}<span>● 24H 营业中</span></h3>
      <p>${s.addr}</p>
      <p>${s.note}</p>
      <div class="tags">${s.tags.map(t => `<i>${TAG_LABEL[t]}</i>`).join('')}</div>
    </li>`).join('');

  function activateStore(i) {
    $$('.pin').forEach(p => p.classList.toggle('is-active', +p.dataset.i === i));
    $$('.store-item').forEach(p => p.classList.toggle('is-active', +p.dataset.i === i));
  }
  pinsEl.addEventListener('click', e => {
    const p = e.target.closest('.pin');
    if (!p) return;
    const i = +p.dataset.i;
    activateStore(i);
    $(`.store-item[data-i="${i}"]`).scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  listEl.addEventListener('click', e => {
    const it = e.target.closest('.store-item');
    if (it) activateStore(+it.dataset.i);
  });
  listEl.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const it = e.target.closest('.store-item');
    if (it) activateStore(+it.dataset.i);
  });
  $('#storeFilter').addEventListener('click', e => {
    const c = e.target.closest('.chip');
    if (!c) return;
    $$('#storeFilter .chip').forEach(x => x.classList.toggle('is-on', x === c));
    const f = c.dataset.f;
    STORES.forEach((s, i) => {
      const show = f === 'all' || s.tags.includes(f);
      $(`.store-item[data-i="${i}"]`).classList.toggle('is-hidden', !show);
      $(`.pin[data-i="${i}"]`).classList.toggle('is-dim', !show);
    });
  });
  activateStore(0);

  /* ---------- 夜班日记 ---------- */
  const DIARY = [
    { date: '12.19 · 周六', title: '萝卜又卖完了', body: '23 点之前萝卜就没了。补了一锅，凌晨一点又没了。我开始怀疑澄湾人是不是只吃萝卜。店长在屋顶咕了一声，好像在笑我。' },
    { date: '12.17 · 周四', title: '大学城来的学长', body: '一个学长连续三晚来买金枪鱼饭团和美式，说在赶毕业论文。今天他买了两个饭团，说写完了。我多送了他一颗溏心蛋，他差点哭出来。' },
    { date: '12.14 · 周一', title: '03:28 的客人', body: '那位每天 03:28 准时来买昆布饭团的先生，今天没来。第二天他又来了，我问他昨天怎么没来，他说：“我来了啊。”监控里确实有他。可我昨晚一直在收银台。', odd: true },
    { date: '12.10 · 周四', title: '雨伞架', body: '今天整理了雨伞架。二十把伞，没有一把被借走过。店长站在伞架上面晒太阳。气象台说明天也是晴天，后天也是。' },
    { date: '12.06 · 周日', title: '联名罐到货', body: '白鲸汽水的业务员送来了海盐柚子罐，顺手塞给我一罐。好喝。很好喝。好喝到我觉得应该写进日记里。' },
    { date: '12.01 · 周二', title: '十二月第一天', body: '路口的灯坏了一盏，我们店的灯就显得特别亮。有一只橘猫在门口坐了很久，我给它倒了一点牛奶。它喝完就走了，像是来确认什么。' }
  ];
  $('#diaryList').innerHTML = DIARY.map(d => `
    <article class="entry reveal ${d.odd ? 'entry--odd' : ''}">
      <time>${d.date}</time>
      <h3>${d.title}</h3>
      <p>${d.body}</p>
      <span class="entry__sign">—— 小鸥</span>
    </article>`).join('');
  observeReveal($('#diaryList'));
})();
