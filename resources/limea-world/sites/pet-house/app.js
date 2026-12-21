/* 鲸鱼宠物店 · 交互脚本（纯原生，无依赖、无网络请求） */
(function () {
  'use strict';

  var PETS = {
    fantuan: {
      species: '橘猫',
      name: '饭团',
      meta: '1 岁半 · 男孩 · 已绝育 · 疫苗齐全',
      quote: '“对白米饭有执念，对沙发也是。”',
      desc: '在旧码头渔市被捡到时，饭团正守着一盒别人剩下的白米饭。现在它已经改吃猫粮了，但听到电饭煲“咔哒”一声，还是会从房间另一头飞奔过来。',
      tags: ['亲人', '贪吃', '会用猫砂', '适合新手'],
      notice: '领养不收费，但需要你年满 18 岁、同住家人同意，并接受我们一次上门或视频回访。'
    },
    xiaoxi: {
      species: '边牧',
      name: '小汐',
      meta: '2 岁 · 女孩 · 已绝育 · 疫苗齐全',
      quote: '“会自己开门，也会自己拆家。”',
      desc: '小汐聪明得有点过分：坐下、握手、装死一学就会，开门也很熟练。她每天需要两小时放电，适合爱跑步、爱去海边的人。',
      tags: ['高智商', '精力旺盛', '会握手', '需每日遛弯'],
      notice: '边牧需要足够的运动与陪伴，请确认每天能抽出两小时。领养需年满 18 岁并接受回访。'
    },
    naitang: {
      species: '垂耳兔',
      name: '奶糖',
      meta: '8 个月 · 女孩 · 待绝育 · 吃提摩西草',
      quote: '“安静吃草，偶尔原地蹦迪。”',
      desc: '奶糖性格文静，喜欢在纸箱里打洞，开心的时候会原地起跳扭一下，兔圈管这叫 binky。适合安静、有耐心的居家生活。',
      tags: ['安静', '爱吃草', '会用厕所', '怕吵'],
      notice: '兔子需要恒温、干燥的环境和充足干草。领养需年满 18 岁，并承诺不喂人类零食。'
    },
    zhima: {
      species: '玄凤鹦鹉',
      name: '芝麻',
      meta: '1 岁 · 男孩 · 会说“你好”',
      quote: '“口哨吹得跑调，但很有活人感。”',
      desc: '芝麻是店里的起床闹钟，每天早上七点准时开嗓。它黏人、爱站在肩膀上，最大的梦想是完整吹完一首歌，目前进度大约三成。',
      tags: ['黏人', '会打招呼', '爱站肩', '作息规律'],
      notice: '鹦鹉需要长期陪伴与清洁笼舍，请确认家中不使用香水、蚊香等刺激性物品。领养需年满 18 岁并接受回访。'
    },
    tangyuan: {
      species: '仓鼠',
      name: '汤圆',
      meta: '5 个月 · 男孩 · 夜跑冠军',
      quote: '“白天睡觉，晚上跑轮八公里。”',
      desc: '汤圆是只圆滚滚的金丝熊，最爱把腮帮子塞得鼓鼓的再慢慢吐出来。它不怕人，手心放一粒瓜子就能交朋友。',
      tags: ['好养活', '夜猫子', '爱囤粮', '独居'],
      notice: '仓鼠必须独居，请准备至少 60 厘米宽的笼子和跑轮。领养需年满 18 岁并承诺科学喂养。'
    }
  };

  function $(id) {
    return document.getElementById(id);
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

  /* ---------- 待领养详情弹窗 ---------- */
  var modal = $('petModal');
  var closeBtn = $('petModalClose');
  var adoptBtn = $('adoptBtn');
  var lastTrigger = null;
  var currentPet = null;
  var closeTimer = null;

  function openPet(id, trigger) {
    var pet = PETS[id];
    if (!modal || !pet) return;
    currentPet = pet;
    lastTrigger = trigger || null;

    setText($('petModalSpecies'), pet.species);
    setText($('petModalName'), pet.name);
    setText($('petModalMeta'), pet.meta);
    setText($('petModalQuote'), pet.quote);
    setText($('petModalDesc'), pet.desc);
    setText($('petModalNotice'), pet.notice);

    var avatar = $('petModalAvatar');
    var svg = trigger ? trigger.querySelector('svg') : null;
    if (avatar) avatar.innerHTML = svg ? svg.outerHTML : '';

    var tags = $('petModalTags');
    if (tags) {
      tags.innerHTML = pet.tags.map(function (tag) {
        return '<li>' + tag + '</li>';
      }).join('');
    }

    if (adoptBtn) {
      adoptBtn.disabled = false;
      adoptBtn.textContent = '我想领养它';
    }

    window.clearTimeout(closeTimer);
    modal.hidden = false;
    document.body.classList.add('modal-open');
    window.requestAnimationFrame(function () {
      void modal.offsetWidth;
      modal.classList.add('is-open');
    });
    if (closeBtn) closeBtn.focus();
  }

  function closePet() {
    if (!modal || modal.hidden) return;
    modal.classList.remove('is-open');
    document.body.classList.remove('modal-open');
    window.clearTimeout(closeTimer);
    closeTimer = window.setTimeout(function () {
      modal.hidden = true;
      if (lastTrigger && document.contains(lastTrigger)) lastTrigger.focus();
      lastTrigger = null;
      currentPet = null;
    }, reduceMotion.matches ? 0 : 240);
  }

  var petGrid = $('petGrid');
  if (petGrid) {
    petGrid.addEventListener('click', function (event) {
      var card = event.target.closest ? event.target.closest('.pet-card') : null;
      if (!card) return;
      var id = card.dataset.pet;
      if (!PETS[id]) return;
      openPet(id, card);
      showToast('领养须知：领养代替购买，不收费，但需要你年满 18 岁、家人同意，并接受一次回访。');
    });
  }

  if (modal) {
    modal.addEventListener('click', function (event) {
      if (event.target.closest('[data-close-modal]') || event.target.closest('#petModalClose') || event.target.closest('#petModalCancel')) {
        closePet();
      }
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !modal.hidden) closePet();
    });

    if (adoptBtn) {
      adoptBtn.addEventListener('click', function () {
        if (!currentPet) return;
        showToast('已收到领养意向：来店里和「' + currentPet.name + '」见一面吧，合眼缘就带它回家。');
        adoptBtn.textContent = '已登记意向 ✓';
        adoptBtn.disabled = true;
      });
    }
  }
})();
