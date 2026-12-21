(function () {
  'use strict';
  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var toastEl = document.getElementById('toast');
  var toastTimer = null;
  /* 轻提示 */
  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('is-show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { toastEl.classList.remove('is-show'); }, 2600);
  }
  /* 跨站传送门拦截 */
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host;
    var label = link.textContent.trim();
    document.dispatchEvent(new CustomEvent('limea:navigate', { detail: { host: host, label: label } }));
    if (window.parent !== window) window.parent.postMessage({ type: 'limea-world:navigate', host: host }, '*');
    showToast('已拦截前往 ' + host + ' 的传送门');
  });
  /* 接住青柠 */
  function byId(id) { return document.getElementById(id); }
  var canvas = byId('gameCanvas'), stage = byId('gameStage'), overlay = byId('gameOverlay');
  var overlayKicker = byId('overlayKicker'), overlayTitle = byId('overlayTitle'), overlayText = byId('overlayText');
  var startBtn = byId('gameStart'), hudScore = byId('hudScore'), hudLives = byId('hudLives'), hudTime = byId('hudTime');
  var scoreList = byId('scoreList');
  if (!canvas || !canvas.getContext || !stage || !startBtn) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var W = canvas.width, H = canvas.height;
  var DURATION = 30, MAX_LIVES = 3, BASKET_Y = H - 42;
  var KEYS = { left: false, right: false };
  var state = 'idle'; // idle | playing | over
  var rafId = null, lastTime = 0, inView = true;
  var basket = { cx: W / 2, target: W / 2, w: 76, h: 22 };
  var limes = [], particles = [], bestScores = []; // 高分榜只存本次访问前三
  var score = 0, lives = MAX_LIVES, timeLeft = DURATION, elapsed = 0, spawnTimer = 0;
  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
  function padScore(value) {
    var text = String(Math.max(0, Math.round(value)));
    while (text.length < 3) text = '0' + text;
    return text;
  }
  function updateHud() {
    hudScore.textContent = padScore(score);
    hudLives.textContent = lives > 0 ? new Array(lives + 1).join('♥') : '—';
    hudTime.textContent = String(Math.max(0, Math.ceil(timeLeft))).padStart(2, '0');
  }
  /* 画面绘制 */
  function drawLime(lime) {
    var x = Math.round(lime.x / 2) * 2, y = Math.round(lime.y / 2) * 2;
    ctx.fillStyle = '#9CFF57';
    ctx.fillRect(x - 8, y - 6, 16, 12); ctx.fillRect(x - 6, y - 8, 12, 16); ctx.fillRect(x - 4, y - 10, 8, 20);
    ctx.fillStyle = '#5CFF8F'; ctx.fillRect(x - 2, y + 6, 8, 4);
    ctx.fillStyle = '#E6FFB8'; ctx.fillRect(x - 6, y - 6, 4, 4);
    ctx.fillStyle = '#2FBF71'; ctx.fillRect(x + 2, y - 12, 6, 4);
  }
  function drawBasket() {
    var left = Math.round((basket.cx - basket.w / 2) / 2) * 2, top = BASKET_Y, i;
    ctx.fillStyle = '#5CFF8F';
    ctx.fillRect(left + 6, top, basket.w - 12, 6); ctx.fillRect(left, top + 6, basket.w, 10); ctx.fillRect(left + 6, top + 16, basket.w - 12, 6);
    ctx.fillStyle = '#14102B';
    for (i = 0; i < 4; i += 1) ctx.fillRect(left + 14 + i * 16, top + 8, 6, 6);
    ctx.fillStyle = '#D6FFE4'; ctx.fillRect(left + 10, top, basket.w - 20, 3);
  }
  function draw() {
    ctx.fillStyle = '#0B0820'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(92, 255, 143, 0.08)'; ctx.lineWidth = 1;
    var g, i;
    for (g = 0; g <= W; g += 24) { ctx.beginPath(); ctx.moveTo(g + 0.5, 0); ctx.lineTo(g + 0.5, H); ctx.stroke(); }
    for (g = 0; g <= H; g += 24) { ctx.beginPath(); ctx.moveTo(0, g + 0.5); ctx.lineTo(W, g + 0.5); ctx.stroke(); }
    ctx.fillStyle = 'rgba(92, 255, 143, 0.12)'; ctx.fillRect(0, H - 14, W, 14);
    ctx.fillStyle = '#5CFF8F';
    for (g = 6; g < W; g += 18) ctx.fillRect(g, H - 8, 6, 6);
    for (i = 0; i < limes.length; i += 1) drawLime(limes[i]);
    ctx.fillStyle = '#A6FFC4';
    for (i = 0; i < particles.length; i += 1) ctx.fillRect(Math.round(particles[i].x), Math.round(particles[i].y), 4, 4);
    drawBasket();
  }
  /* 游戏逻辑 */
  function spawnBurst(x, y) {
    if (reduceMotion) return;
    for (var i = 0; i < 6; i += 1) {
      particles.push({ x: x, y: y, vx: (Math.random() - 0.5) * 170, vy: -Math.random() * 140 - 20, life: 0.45 });
    }
  }
  function spawnLime() {
    limes.push({ x: 22 + Math.random() * (W - 44), y: -16, vy: Math.min(118 + Math.random() * 70 + elapsed * 2.2, 270) });
  }
  function update(dt) {
    elapsed += dt; timeLeft -= dt;
    var dir = (KEYS.right ? 1 : 0) - (KEYS.left ? 1 : 0);
    if (dir !== 0) basket.target += dir * 470 * dt;
    basket.target = clamp(basket.target, basket.w / 2, W - basket.w / 2);
    basket.cx += (basket.target - basket.cx) * Math.min(1, dt * 22);
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnLime();
      spawnTimer = Math.max(0.44, 0.88 - elapsed * 0.013) * (0.78 + Math.random() * 0.44);
    }
    var i;
    for (i = limes.length - 1; i >= 0; i -= 1) {
      var lime = limes[i];
      lime.y += lime.vy * dt;
      var inZone = lime.y + 10 >= BASKET_Y && lime.y - 10 <= BASKET_Y + basket.h;
      if (inZone && Math.abs(lime.x - basket.cx) <= basket.w / 2 + 8) {
        score += 10; spawnBurst(lime.x, BASKET_Y); limes.splice(i, 1);
      } else if (lime.y - 10 > H) {
        limes.splice(i, 1); lives -= 1;
        if (lives <= 0) { updateHud(); endGame(); return; }
      }
    }
    for (i = particles.length - 1; i >= 0; i -= 1) {
      var p = particles[i];
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 420 * dt; p.life -= dt;
      if (p.life <= 0) particles.splice(i, 1);
    }
    updateHud();
    if (timeLeft <= 0) { timeLeft = 0; updateHud(); endGame(); }
  }
  function frame(now) {
    rafId = null;
    if (state !== 'playing' || !inView) return;
    if (!lastTime) lastTime = now;
    var dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    update(dt);
    if (state !== 'playing') return;
    draw();
    rafId = window.requestAnimationFrame(frame);
  }
  function startLoop() {
    if (rafId !== null || state !== 'playing' || !inView) return;
    lastTime = 0;
    rafId = window.requestAnimationFrame(frame);
  }
  function stopLoop() {
    if (rafId !== null) { window.cancelAnimationFrame(rafId); rafId = null; }
    lastTime = 0;
  }
  function span(className, text) {
    var node = document.createElement('span');
    node.className = className; node.textContent = text;
    return node;
  }
  function renderScores(highlight) {
    scoreList.textContent = '';
    if (!bestScores.length) {
      var empty = document.createElement('li');
      empty.className = 'score-list__empty'; empty.textContent = '还没有成绩，榜上虚位以待。';
      scoreList.appendChild(empty);
      return;
    }
    var marked = false;
    bestScores.forEach(function (value, index) {
      var row = document.createElement('li');
      row.className = 'score-row' + (!marked && value === highlight ? ' is-new' : '');
      if (value === highlight) marked = true;
      var val = document.createElement('strong');
      val.className = 'score-row__value'; val.textContent = String(value);
      row.appendChild(span('score-row__rank', '0' + (index + 1)));
      row.appendChild(span('score-row__meta', index === 0 ? '本次最高' : '本次第 ' + (index + 1)));
      row.appendChild(val);
      scoreList.appendChild(row);
    });
  }
  function startGame() {
    score = 0; lives = MAX_LIVES; timeLeft = DURATION; elapsed = 0; spawnTimer = 0.55;
    limes = []; particles = [];
    basket.target = W / 2; basket.cx = W / 2;
    KEYS.left = false; KEYS.right = false;
    state = 'playing';
    overlay.classList.add('is-hidden');
    stage.classList.add('is-playing');
    updateHud(); draw();
    stopLoop(); startLoop();
  }
  function endGame() {
    state = 'over';
    stopLoop();
    stage.classList.remove('is-playing');
    KEYS.left = false; KEYS.right = false;
    var finalScore = score;
    bestScores.push(finalScore);
    bestScores.sort(function (a, b) { return b - a; });
    bestScores = bestScores.slice(0, 3);
    renderScores(finalScore);
    overlayKicker.textContent = lives <= 0 ? 'GAME OVER' : 'TIME UP';
    if (finalScore >= 150) overlayTitle.textContent = '这一局，太夯了';
    else if (finalScore >= 80) overlayTitle.textContent = '手感不错，再来一局？';
    else overlayTitle.textContent = '青柠跑得有点快';
    overlayText.textContent = '本局 ' + finalScore + ' 分，接住 ' + (finalScore / 10) + ' 颗青柠。' +
      (finalScore >= 150 ? '老板在柜台后面默默鼓了掌。' : '下一局从从容容，肯定行。');
    startBtn.textContent = '再来一局';
    overlay.classList.remove('is-hidden');
    draw();
  }
  /* 输入 */
  function setKey(event, down) {
    var key = event.key;
    if (key === 'ArrowLeft' || key === 'a' || key === 'A') {
      KEYS.left = down;
      if (down && state === 'playing') event.preventDefault();
    } else if (key === 'ArrowRight' || key === 'd' || key === 'D') {
      KEYS.right = down;
      if (down && state === 'playing') event.preventDefault();
    }
  }
  document.addEventListener('keydown', function (e) { setKey(e, true); });
  document.addEventListener('keyup', function (e) { setKey(e, false); });
  window.addEventListener('blur', function () { KEYS.left = false; KEYS.right = false; });
  function moveBasketTo(clientX) {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    basket.target = clamp((clientX - rect.left) / rect.width * W, basket.w / 2, W - basket.w / 2);
  }
  canvas.addEventListener('pointermove', function (e) { if (state === 'playing') moveBasketTo(e.clientX); });
  canvas.addEventListener('pointerdown', function (e) {
    if (state !== 'playing') return;
    e.preventDefault(); moveBasketTo(e.clientX);
  });
  canvas.addEventListener('touchmove', function (e) {
    if (state !== 'playing' || !e.touches.length) return;
    e.preventDefault(); moveBasketTo(e.touches[0].clientX);
  }, { passive: false });
  startBtn.addEventListener('click', startGame);
  /* 切后台 / 离开视口时停表 */
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopLoop();
    else if (state === 'playing') startLoop();
  });
  if ('IntersectionObserver' in window) {
    var observer = new IntersectionObserver(function (entries) {
      inView = entries[0].isIntersecting;
      if (!inView) stopLoop();
      else if (state === 'playing') startLoop();
    }, { threshold: 0.15 });
    observer.observe(stage);
  }
  updateHud();
  draw();
})();
