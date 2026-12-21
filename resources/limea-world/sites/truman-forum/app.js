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
    toastTimer = window.setTimeout(function () { toastEl.classList.remove('is-show'); }, 2800);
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
  /* 论坛数据（只存在内存里，刷新即复原） */
  var TAG_CLASS = { '日常': 'daily', '求助': 'help', '闲聊': 'chat', '都市传说': 'legend' };
  var KEYWORDS = /楚门|出口|摄像|镜头|天空|直播|导演|剧本|布景|观众|监视/;
  var SYSTEM_REPLY = '导播间已记录关键词「{word}」。本条回复不会显示给其他观众，请继续享受第 329 个晴天。海风 3 级，24°C，祝你生活愉快。';
  var threads = [
    {
      id: 't1', cat: '日常', title: '今天的天气是不是有点太准时了？', author: '海边散步的猫', time: '12 分钟前', views: '328', likes: 46, liked: false,
      body: ['连续 328 天都是 24°C，连海风都像定好了闹钟。昨天我故意站在阳台等一场雨，结果只等到楼下阿婆准时晒好的被子。', '你们有没有觉得，这座城市的天气，准时得有点不礼貌？'],
      replies: [
        { floor: '2F', author: '从从容容的咸鱼', time: '9 分钟前', body: '习惯就好，我每天出门都不看天气预报，反正答案永远是晴，24°C。' },
        { floor: '3F', author: '不烧心的海鸥', time: '6 分钟前', body: '楼主你背后那朵云，今天已经路过你家三次了，形状都没变。' },
        { floor: '4F', author: '海边散步的猫（楼主）', time: '3 分钟前', body: '……你这么一说，我刚刚抬头，它又路过了。已老实。' }
      ]
    },
    {
      id: 't2', cat: '都市传说', title: '旧码头尽头的灯塔，每晚 8 点整会多亮一下', author: '灯塔下的阿灯', time: '38 分钟前', views: '512', likes: 88, liked: false,
      body: ['我住在旧码头附近，连续观察了 328 个晚上。灯塔的光每 12 秒扫一圈，但每到 20:00:00，它会毫无理由地多亮一下，像是有人在里面换了个更亮的灯泡。', '昨晚我拿秒表掐了，误差 0.02 秒。'],
      replies: [
        { floor: '2F', author: '夜航的渡轮', time: '30 分钟前', body: '渡轮上的老船长说那是“换班信号”，可我问他换谁的班，他就开始擦方向盘。' },
        { floor: '3F', author: '澄湾气象台实习生', time: '21 分钟前', body: '不是我们干的。我们的设备每晚 20:00 会自动重启一次，纯属巧合，嗯，巧合。' },
        { floor: '4F', author: '像素游戏厅老板', time: '11 分钟前', body: '我机台里的《328 连击》也是每晚 8 点准时多掉一颗隐藏青柠，我说什么了吗。' }
      ]
    },
    {
      id: 't3', cat: '求助', title: '青柠总是从天上掉下来，到底该用什么接？', author: '像素游戏厅常客', time: '1 小时前', views: '233', likes: 27, liked: false,
      body: ['不是比喻。我每次路过老街那家像素游戏厅，门口就会掉青柠下来，老板说这是“招牌小游戏”。', '我已经被砸中三次了，用竹篮接还是用帽子接？在线等，挺急的。'],
      replies: [
        { floor: '2F', author: '竹篮打水', time: '52 分钟前', body: '用竹篮，开口朝上，左右移动要快。漏掉三个就没了，别问我怎么知道的。' },
        { floor: '3F', author: '像素游戏厅老板', time: '40 分钟前', body: '本店青柠均为虚拟投影，不痛不痒，接住 +10 分，接不住扣一条命。欢迎来玩，手搓机台，童叟无欺。' }
      ]
    },
    {
      id: 't4', cat: '闲聊', title: '如果世界是一个巨大的直播间，你会对镜头说什么？', author: '深夜不睡的人', time: '2 小时前', views: '681', likes: 102, liked: false,
      body: ['我先来：导播老师，能不能把海风调小一点，我晾的床单又被吹到隔壁阳台了。', '认真问的：如果有一天你发现所有巧合都是安排好的，第一件事想干嘛？'],
      replies: [
        { floor: '2F', author: '蓝色大肥鱼', time: '1 小时前', body: '先对镜头比个耶，然后问它：今天的白米饭能不能多给一勺。' },
        { floor: '3F', author: '不愿透露姓名的导播', time: '1 小时前', body: '海风调到 3 级已经是预算内最舒服的档位了，床单的事请自行解决。' },
        { floor: '4F', author: '路过的好心人', time: '48 分钟前', body: '我会假装什么都没发现，继续从从容容地上班。幸福者退让，活人感最重要。' }
      ]
    },
    {
      id: 't5', cat: '日常', title: '蓝色大肥鱼爱吃白米饭，这事有人管管吗', author: '食堂二楼阿姨', time: '3 小时前', views: '412', likes: 64, liked: false,
      body: ['我们食堂养的那条蓝色大肥鱼，最近迷上了白米饭。每天中午准时浮到窗口，一口一碗，不给就拍水。', '它已经连吃 328 天了，今天居然还带了条小黄鱼一起来。'],
      replies: [
        { floor: '2F', author: '打饭不手抖', time: '2 小时前', body: '它吃得比我香，我建议食堂给它加个座。' },
        { floor: '3F', author: '白鲸汽水配送员', time: '1 小时前', body: '这鱼成精了，建议出道，名字我都想好了：蓝色大肥鱼，主打一个爱吃白米饭。' }
      ]
    }
  ];
  /* DOM */
  function byId(id) { return document.getElementById(id); }
  var boardPanel = byId('boardPanel'), listView = byId('listView'), threadView = byId('threadView');
  var threadList = byId('threadList'), threadCount = byId('threadCount'), backBtn = byId('backBtn');
  var detailCat = byId('detailCat'), detailTag = byId('detailTag'), detailTitle = byId('detailTitle');
  var detailAuthor = byId('detailAuthor'), detailTime = byId('detailTime'), detailViews = byId('detailViews');
  var detailBody = byId('detailBody'), likeBtn = byId('likeBtn'), likeLabel = byId('likeLabel'), likeCount = byId('likeCount');
  var replyCount = byId('replyCount'), replyList = byId('replyList');
  var postForm = byId('postForm'), postCat = byId('postCat'), postTitle = byId('postTitle'), postBody = byId('postBody');
  var postHint = byId('postHint'), todayPosts = byId('todayPosts');
  var selectedId = null;
  var postSeq = 0;
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function tagClass(cat) { return 'tag tag--' + (TAG_CLASS[cat] || 'daily'); }
  function findThread(id) {
    for (var i = 0; i < threads.length; i += 1) {
      if (threads[i].id === id) return threads[i];
    }
    return null;
  }
  function scrollToBoard() {
    if (!boardPanel) return;
    boardPanel.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  }
  /* 渲染热帖列表 */
  function renderList() {
    if (!threadList) return;
    threadList.textContent = '';
    threads.forEach(function (thread) {
      var li = el('li');
      var btn = el('button', 'thread-row' + (thread.likes >= 80 ? ' is-hot' : ''));
      btn.type = 'button';
      btn.dataset.id = thread.id;
      var main = el('span', 'thread__main');
      var title = el('span', 'thread__title');
      title.appendChild(el('span', tagClass(thread.cat), thread.cat));
      title.appendChild(el('span', null, thread.title));
      main.appendChild(title);
      main.appendChild(el('span', 'thread__meta', thread.author + ' · ' + thread.time));
      var stats = el('span', 'thread__stats');
      var likeStat = el('span', 'thread__stat');
      likeStat.appendChild(el('strong', null, String(thread.likes)));
      likeStat.appendChild(document.createTextNode('赞'));
      var replyStat = el('span', 'thread__stat');
      replyStat.appendChild(el('strong', null, String(thread.replies.length)));
      replyStat.appendChild(document.createTextNode('回'));
      stats.appendChild(likeStat);
      stats.appendChild(replyStat);
      btn.appendChild(main);
      btn.appendChild(stats);
      li.appendChild(btn);
      threadList.appendChild(li);
    });
    if (threadCount) threadCount.textContent = '共 ' + threads.length + ' 帖';
  }
  /* 渲染帖子详情 */
  function renderDetail(thread) {
    if (!thread) return;
    selectedId = thread.id;
    if (detailCat) detailCat.textContent = thread.cat;
    if (detailTag) { detailTag.className = tagClass(thread.cat); detailTag.textContent = thread.cat; }
    if (detailTitle) detailTitle.textContent = thread.title;
    if (detailAuthor) detailAuthor.textContent = thread.author;
    if (detailTime) detailTime.textContent = thread.time;
    if (detailViews) detailViews.textContent = '浏览 ' + thread.views;
    if (detailBody) {
      detailBody.textContent = '';
      thread.body.forEach(function (paragraph) { detailBody.appendChild(el('p', null, paragraph)); });
    }
    if (likeBtn) {
      likeBtn.classList.toggle('is-liked', !!thread.liked);
      likeBtn.setAttribute('aria-pressed', thread.liked ? 'true' : 'false');
    }
    if (likeLabel) likeLabel.textContent = thread.liked ? '已赞' : '赞';
    if (likeCount) likeCount.textContent = String(thread.likes);
    if (replyList) {
      replyList.textContent = '';
      thread.replies.forEach(function (reply) {
        var li = el('li', 'reply' + (reply.system ? ' reply--system' : ''));
        var head = el('div', 'reply__head');
        head.appendChild(el('span', 'floor', reply.floor));
        head.appendChild(el('strong', 'reply__author', reply.author));
        if (reply.system) head.appendChild(el('span', 'reply__tag', '系统隐藏回复'));
        head.appendChild(el('span', 'reply__time', reply.time));
        li.appendChild(head);
        li.appendChild(el('p', 'reply__body', reply.body));
        replyList.appendChild(li);
      });
    }
    if (replyCount) replyCount.textContent = String(thread.replies.length);
  }
  function openThread(id) {
    var thread = findThread(id);
    if (!thread) return;
    renderDetail(thread);
    if (listView) listView.hidden = true;
    if (threadView) threadView.hidden = false;
    scrollToBoard();
  }
  function closeThread() {
    if (threadView) threadView.hidden = true;
    if (listView) listView.hidden = false;
    scrollToBoard();
  }
  if (threadList) {
    threadList.addEventListener('click', function (event) {
      var row = event.target.closest ? event.target.closest('.thread-row') : null;
      if (row) openThread(row.dataset.id);
    });
  }
  if (backBtn) backBtn.addEventListener('click', closeThread);
  /* 点赞 */
  if (likeBtn) {
    likeBtn.addEventListener('click', function () {
      var thread = findThread(selectedId);
      if (!thread) return;
      thread.liked = !thread.liked;
      thread.likes += thread.liked ? 1 : -1;
      likeBtn.classList.toggle('is-liked', thread.liked);
      likeBtn.setAttribute('aria-pressed', thread.liked ? 'true' : 'false');
      if (likeLabel) likeLabel.textContent = thread.liked ? '已赞' : '赞';
      if (likeCount) likeCount.textContent = String(thread.likes);
      renderList();
    });
  }
  /* 发帖模拟 */
  if (postForm && postTitle && postBody) {
    postForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var title = postTitle.value.trim();
      var body = postBody.value.trim();
      var cat = postCat ? postCat.value : '日常';
      if (!title || !body) {
        if (postHint) postHint.textContent = '标题和内容都要写，匿名也要讲基本法。';
        if (!title) postTitle.focus(); else postBody.focus();
        return;
      }
      if (postHint) postHint.textContent = '';
      postSeq += 1;
      var hit = (title + ' ' + body).match(KEYWORDS);
      var replies = [];
      if (hit) {
        replies.push({ floor: '??', author: '导播间', time: '刚刚', system: true, body: SYSTEM_REPLY.replace('{word}', hit[0]) });
      }
      var thread = {
        id: 'new-' + postSeq, cat: TAG_CLASS[cat] ? cat : '日常', title: title, author: '匿名海风',
        time: '刚刚', views: '1', likes: 0, liked: false, replies: replies,
        body: body.split(/\n+/).map(function (line) { return line.trim(); }).filter(function (line) { return line.length > 0; })
      };
      threads.unshift(thread);
      renderList();
      openThread(thread.id);
      postForm.reset();
      if (todayPosts) todayPosts.textContent = String(Number(todayPosts.textContent) + 1);
      showToast(hit ? '新帖已发布，导播间似乎多看了你一眼' : '新帖已发布，已老实排到最上面');
    });
  }
  renderList();
})();
