/* 白鲸汽水 BELUGA SODA · 官网交互
   纯原生脚本，无依赖、无网络请求；所有数据内联。 */
(function () {
  'use strict';

  var root = document.documentElement;
  root.classList.add('js');

  function $(selector, scope) {
    return (scope || document).querySelector(selector);
  }

  function $$(selector, scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(selector));
  }

  var reduceMotion = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };

  /* ---------- 通用提示 ---------- */
  var toast = $('#worldToast');
  var toastTimer = null;

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toast.classList.remove('is-visible');
    }, 2800);
  }

  /* ---------- 跨站链接拦截 ---------- */
  document.addEventListener('click', function (event) {
    var link = event.target.closest ? event.target.closest('[data-host]') : null;
    if (!link) return;
    event.preventDefault();
    var host = link.dataset.host || '';
    var label = (link.textContent || host).replace(/[↗↑→]/g, '').trim() || host;
    document.dispatchEvent(new CustomEvent('world:navigate', {
      detail: { host: host, label: label, href: link.getAttribute('href') || '#' }
    }));
    showToast('澄湾市域外 · 正在前往 ' + label + '（' + host + '）');
  });

  /* ---------- 移动导航 ---------- */
  var header = $('#siteHeader');
  var navToggle = $('#navToggle');
  var primaryNav = $('#primaryNav');
  var navOpen = false;

  function setNav(open) {
    if (!header || !navToggle) return;
    navOpen = Boolean(open);
    header.classList.toggle('nav-open', navOpen);
    document.body.classList.toggle('nav-open', navOpen);
    navToggle.setAttribute('aria-expanded', String(navOpen));
    navToggle.setAttribute('aria-label', navOpen ? '关闭导航菜单' : '打开导航菜单');
  }

  if (navToggle && header && primaryNav) {
    navToggle.addEventListener('click', function () {
      setNav(!navOpen);
    });

    primaryNav.addEventListener('click', function (event) {
      if (event.target.closest('a')) setNav(false);
    });

    document.addEventListener('click', function (event) {
      if (!navOpen) return;
      if (event.target.closest('#siteHeader')) return;
      setNav(false);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && navOpen) {
        setNav(false);
        navToggle.focus();
      }
    });

    window.addEventListener('resize', function () {
      if (window.innerWidth > 920 && navOpen) setNav(false);
    });
  }

  /* ---------- 口味数据 ---------- */
  var FLAVORS = {
    lime: {
      num: '01',
      name: '海盐青柠',
      en: 'SEA SALT LIME',
      word: 'LIME',
      tag: '夏天本夏',
      canName: '海盐青柠',
      canEn: 'SEA SALT LIME',
      canTitle: '海盐青柠味白鲸汽水罐',
      quote: '“微咸气泡，把海风含在嘴里。”',
      desc: '经典招牌，不解释。青柠的酸撞上一小撮海盐，气泡细密地上涌，像在舌尖办了一场小型烟花。',
      sugar: 35,
      fizz: 5,
      scenes: ['海边散步', '烧烤摊', '空调房追剧'],
      note: '0 糖 0 卡？尊嘟假嘟。经典款表示：好喝就完事了。',
      limited: false,
      speech: '“海盐青柠，包的。”',
      sign: '第 328 天也在喝'
    },
    peach: {
      num: '02',
      name: '白桃气泡',
      en: 'PEACH FIZZ',
      word: 'PEACH',
      tag: '温柔一击',
      canName: '白桃气泡',
      canEn: 'PEACH FIZZ',
      canTitle: '白桃气泡味白鲸汽水罐',
      quote: '“软乎乎的一口，温柔击中你。”',
      desc: '白桃果香先到，细气泡后到。像被人轻轻拍了拍肩，今天的不开心就到这里，剩下的交给甜。',
      sugar: 40,
      fizz: 3,
      scenes: ['下午茶摸鱼', '闺蜜碰瓶', '追剧抱枕局'],
      note: '桃子味很努力，但从不抢戏。温柔一击，显眼包都安静了。',
      limited: false,
      speech: '“白桃气泡，温柔一击，包的。”',
      sign: '今日份软乎乎已送达'
    },
    lychee: {
      num: '03',
      name: '荔枝薄荷',
      en: 'LYCHEE MINT',
      word: 'LYCHEE',
      tag: '一秒降温',
      canName: '荔枝薄荷',
      canEn: 'LYCHEE MINT',
      canTitle: '荔枝薄荷味白鲸汽水罐',
      quote: '“甜是荔枝的，凉是薄荷的，命是续上的。”',
      desc: '岭南荔枝的清甜撞上薄荷的凉，气泡在喉咙里开了台小空调。三伏天？那咋了，凉快就完事了。',
      sugar: 30,
      fizz: 4,
      scenes: ['通勤地铁口', '运动后补给', '夏夜天台'],
      note: '0 糖 0 卡？尊嘟假嘟。凉快是真的，快乐也是真的。',
      limited: false,
      speech: '“荔枝薄荷，一秒降温，包的。”',
      sign: '第 328 天也在续命'
    },
    yuzu: {
      num: '04',
      name: '柚子苏打',
      en: 'YUZU SODA',
      word: 'YUZU',
      tag: '大结果',
      canName: '柚子苏打',
      canEn: 'YUZU SODA',
      canTitle: '柚子苏打味白鲸汽水罐',
      quote: '“先微苦，后回甘，像极了打工的每一天。”',
      desc: '西柚皮的微苦开场，柑橘香气回甘收尾。气泡利落不拖泥带水，一口一个大结果，不吃压力只喝柚子。',
      sugar: 25,
      fizz: 4,
      scenes: ['加班续命', '会议前深呼吸', '火锅解腻'],
      note: '微苦是前调，回甘是结局。今天不吃压力，只喝柚子。',
      limited: false,
      speech: '“柚子苏打，先苦后甜，包的。”',
      sign: '今日大结果进度：1 / 1'
    },
    rice: {
      num: '05',
      name: '白饭海盐·限定',
      en: 'RICE SEA SALT · LIMITED',
      word: 'RICE',
      tag: '碳水快乐',
      canName: '白饭海盐',
      canEn: 'RICE SEA SALT',
      canTitle: '白饭海盐·限定联名白鲸汽水罐',
      quote: '“蓝色大肥鱼爱吃白米饭，碳水快乐，气泡负责。”',
      desc: '和汐灵智能联名手搓的限定款：淡淡米香配一小撮海盐，气泡把米饭的甜轻轻托起来。听着离谱，喝着有点上头。',
      sugar: 45,
      fizz: 3,
      scenes: ['干饭搭子', '联名收藏', '深夜食堂'],
      note: '白饭海盐限定款：已老实，求补货。蓝色大肥鱼表示：包的。',
      limited: true,
      speech: '“白饭海盐，碳水快乐，气泡负责。”',
      sign: '蓝色大肥鱼认证'
    }
  };

  /* ---------- 口味切换 ---------- */
  var tablist = $('.flavor-tabs');
  var tabs = $$('.flavor-tab');
  var flavorPanel = $('#flavorPanel');
  var flavorStage = $('#flavorStage');
  var canWrap = $('#canWrap');
  var canFlag = $('#canFlag');
  var canTitle = $('#canTitle');
  var canDesc = $('#canDesc');
  var canFlavorName = $('#canFlavorName');
  var canFlavorEn = $('#canFlavorEn');
  var stageWord = $('#stageWord');
  var stageIndex = $('#stageIndex');
  var flavorIndex = $('#flavorIndex');
  var flavorTag = $('#flavorTag');
  var flavorName = $('#flavorName');
  var flavorEn = $('#flavorEn');
  var flavorQuote = $('#flavorQuote');
  var flavorDesc = $('#flavorDesc');
  var flavorCollab = $('#flavorCollab');
  var flavorNote = $('#flavorNote');
  var flavorScenes = $('#flavorScenes');
  var mascotSpeech = $('#mascotSpeech');
  var mascotSign = $('#mascotSign');
  var sugarValue = $('#sugarValue');
  var sugarBar = $('#sugarBar');
  var sugarFill = $('#sugarFill');
  var fizzValue = $('#fizzValue');
  var fizzDots = $('#fizzDots');
  var canSwitchTimer = null;

  function setText(node, text) {
    if (node) node.textContent = text;
  }

  function updateFlavor(id, options) {
    var data = FLAVORS[id];
    if (!data) return;
    var opts = options || {};
    var animate = opts.animate !== false;

    root.dataset.flavor = id;

    tabs.forEach(function (tab) {
      var active = tab.dataset.flavor === id;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });

    if (flavorPanel) flavorPanel.setAttribute('aria-labelledby', 'tab-' + id);
    if (flavorStage) flavorStage.dataset.flavor = id;

    setText(stageWord, data.word);
    setText(stageIndex, data.num);
    if (canFlag) canFlag.hidden = !data.limited;
    setText(canTitle, data.canTitle);
    setText(canDesc, '手绘汽水罐，罐身印有白鲸图案与「' + data.name + '」口味名称。');
    setText(canFlavorName, data.canName);
    setText(canFlavorEn, data.canEn);

    setText(flavorIndex, data.num + ' / 05');
    setText(flavorTag, data.tag);
    setText(flavorName, data.name);
    setText(flavorEn, data.en);
    setText(flavorQuote, data.quote);
    setText(flavorDesc, data.desc);
    if (flavorCollab) flavorCollab.hidden = !data.limited;
    setText(flavorNote, data.note);

    setText(sugarValue, data.sugar + '%');
    if (sugarBar) sugarBar.setAttribute('aria-valuenow', String(data.sugar));
    if (sugarFill) sugarFill.style.width = data.sugar + '%';

    setText(fizzValue, String(data.fizz));
    if (fizzDots) {
      Array.prototype.forEach.call(fizzDots.children, function (dot, i) {
        dot.classList.toggle('is-on', i < data.fizz);
      });
      fizzDots.setAttribute('aria-label', '气泡感 ' + data.fizz + ' / 5');
    }

    if (flavorScenes) {
      var items = data.scenes.map(function (scene) {
        var li = document.createElement('li');
        li.textContent = scene;
        return li;
      });
      flavorScenes.replaceChildren.apply(flavorScenes, items);
    }

    setText(mascotSpeech, data.speech);
    setText(mascotSign, data.sign);

    if (canWrap) {
      window.clearTimeout(canSwitchTimer);
      canWrap.classList.remove('is-switching');
      if (animate && !reduceMotion.matches) {
        // 强制重排以重启动画
        void canWrap.offsetWidth;
        canWrap.classList.add('is-switching');
        canSwitchTimer = window.setTimeout(function () {
          canWrap.classList.remove('is-switching');
        }, 620);
      }
    }
  }

  if (tablist && tabs.length) {
    tablist.addEventListener('click', function (event) {
      var tab = event.target.closest('.flavor-tab');
      if (!tab) return;
      updateFlavor(tab.dataset.flavor, { animate: true });
    });

    tablist.addEventListener('keydown', function (event) {
      var tab = event.target.closest('.flavor-tab');
      if (!tab) return;
      var keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
      if (keys.indexOf(event.key) === -1) return;
      event.preventDefault();

      var index = tabs.indexOf(tab);
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        index = (index - 1 + tabs.length) % tabs.length;
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        index = (index + 1) % tabs.length;
      } else if (event.key === 'Home') {
        index = 0;
      } else if (event.key === 'End') {
        index = tabs.length - 1;
      }

      var next = tabs[index];
      if (!next) return;
      next.focus();
      updateFlavor(next.dataset.flavor, { animate: true });
    });
  }

  updateFlavor('lime', { animate: false });

  /* ---------- 汽水实验室 ---------- */
  var LAB_BASES = {
    lime: {
      name: '海盐青柠',
      short: '青柠',
      kicker: '青柠打底',
      fizz: 5,
      mood: '刚下班的海边散步',
      desc: '青柠的酸撞上海风的咸，什么都没多加，却什么都刚刚好。适合刚下班的海边散步，走着走着就把班味吹散了。'
    },
    peach: {
      name: '白桃气泡',
      short: '白桃',
      kicker: '白桃打底',
      fizz: 3,
      mood: '下午三点的摸鱼时刻',
      desc: '白桃果香软乎乎地铺开，气泡轻轻托着，温柔但不无聊。'
    },
    lychee: {
      name: '荔枝薄荷',
      short: '荔枝',
      kicker: '荔枝打底',
      fizz: 4,
      mood: '夏夜天台吹风',
      desc: '荔枝的清甜带着一点凉意，像把空调开到了刚刚好。'
    },
    yuzu: {
      name: '柚子苏打',
      short: '柚子',
      kicker: '柚子打底',
      fizz: 4,
      mood: '加班后的自我奖励',
      desc: '西柚微苦先到场，回甘随后补位，一口一个大结果。'
    },
    salt: {
      name: '海盐苏打',
      short: '苏打',
      kicker: '海盐打底',
      fizz: 3,
      mood: '什么都不想干的午后',
      desc: '没有水果抢戏，只有海盐和气泡认真营业，干净又解渴。'
    }
  };

  var LAB_ADDON_ORDER = ['ice', 'fizz', 'mint', 'salt', 'rice'];

  var LAB_ADDONS = {
    ice: {
      name: '冰块',
      prefix: '冰镇',
      fizz: 0,
      mood: '空调房里的松弛感',
      tag: '#冰镇',
      desc: '多加两块冰，温度降下来，气泡也慢下来。'
    },
    fizz: {
      name: '气泡加倍',
      prefix: '双倍气泡',
      fizz: 2,
      mood: '需要立刻清醒的时刻',
      tag: '#气泡加倍',
      desc: '气泡直接加倍，咕嘟咕嘟往上涨，上头但不烧心。'
    },
    mint: {
      name: '薄荷',
      prefix: '薄荷',
      fizz: 1,
      mood: '一秒降温的下午',
      tag: '#薄荷凉',
      desc: '薄荷叶一丢，凉意从舌尖一路滑到后脑勺。'
    },
    salt: {
      name: '海盐',
      prefix: '海盐',
      fizz: 1,
      mood: '海边吹风的傍晚',
      tag: '#海盐微咸',
      desc: '一小撮海盐把甜味托起来，咸甜刚刚好。'
    },
    rice: {
      name: '白米饭',
      prefix: '白饭',
      fizz: 1,
      mood: '干饭人的快乐老家',
      tag: '#碳水快乐',
      desc: '白米饭的香气偷偷混进来，碳水快乐，气泡负责。'
    }
  };

  var LAB_MAX_ADDONS = 3;
  var labState = { base: 'lime', addons: [], count: 0, seq: 0 };
  var labBases = $('#labBases');
  var labAddons = $('#labAddons');
  var baseButtons = $$('#labBases [data-base]');
  var addonButtons = $$('#labAddons [data-addon]');
  var shakeBtn = $('#shakeBtn');
  var shakeCount = $('#shakeCount');
  var labResult = $('#labResult');
  var labStatus = $('#labStatus');
  var recipeNo = $('#recipeNo');
  var recipeKicker = $('#recipeKicker');
  var recipeName = $('#recipeName');
  var recipeDesc = $('#recipeDesc');
  var recipeMood = $('#recipeMood');
  var recipeFizz = $('#recipeFizz');
  var recipeFizzBar = $('#recipeFizzBar');
  var recipeTags = $('#recipeTags');
  var recipeStamp = $('#recipeStamp');
  var shakeTimer = null;

  function buildRecipe(baseId, addonIds) {
    var base = LAB_BASES[baseId] || LAB_BASES.lime;
    var has = function (id) { return addonIds.indexOf(id) !== -1; };
    var selected = LAB_ADDON_ORDER.filter(function (id) { return has(id); });

    var special = null;
    if (baseId === 'salt' && has('rice') && has('salt')) {
      special = { name: '白饭海盐·隐藏版', kicker: '联名隐藏菜单 · 手搓版', stamp: 'SECRET MENU', hot: true, mood: '干饭人的快乐老家' };
    } else if (has('rice') && has('fizz')) {
      special = { name: '碳水炸气泡', kicker: '白饭 × 气泡加倍', stamp: '碳水快乐', hot: true, mood: '干饭人的快乐老家' };
    } else if (has('mint') && has('fizz')) {
      special = { name: '薄荷冰爆弹', kicker: '薄荷 × 气泡加倍', stamp: '一秒降温', hot: true, mood: '一秒降温的下午' };
    }

    var name;
    var kicker;
    if (!selected.length) {
      name = base.name + '·原味手搓';
      kicker = base.kicker + ' · 原味手搓';
    } else if (special) {
      name = special.name;
      kicker = special.kicker;
    } else {
      var prefixes = selected.map(function (id) { return LAB_ADDONS[id].prefix; }).join('');
      name = prefixes + base.short + '·手搓';
      kicker = base.kicker + ' · ' + selected.map(function (id) { return LAB_ADDONS[id].name; }).join(' + ');
    }

    var desc = base.desc + selected.map(function (id) { return LAB_ADDONS[id].desc; }).join('');

    var mood = base.mood;
    selected.forEach(function (id) {
      if (LAB_ADDONS[id].mood) mood = LAB_ADDONS[id].mood;
    });
    if (special) mood = special.mood;

    var fizz = base.fizz;
    selected.forEach(function (id) { fizz += LAB_ADDONS[id].fizz; });
    fizz = Math.max(1, Math.min(10, fizz));

    var tags = ['#手搓'];
    if (!selected.length) {
      tags.push('#刚刚好');
    } else {
      selected.forEach(function (id) { tags.push(LAB_ADDONS[id].tag); });
    }
    if (special) tags.push('#隐藏菜单');
    if (fizz >= 9) tags.push('#夯爆了');

    var hot = Boolean(special) || fizz >= 9;
    var stamp = special ? special.stamp : (fizz >= 9 ? 'BUBBLE MAX' : 'JUST RIGHT');

    return {
      name: name,
      kicker: kicker,
      desc: desc,
      mood: mood,
      fizz: fizz,
      tags: tags.join(' '),
      stamp: stamp,
      hot: hot
    };
  }

  function syncLabControls() {
    baseButtons.forEach(function (btn) {
      var active = btn.dataset.base === labState.base;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    addonButtons.forEach(function (btn) {
      var active = labState.addons.indexOf(btn.dataset.addon) !== -1;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function renderRecipe(advance) {
    if (advance) labState.seq = (labState.seq + 1) % 999;
    var recipe = buildRecipe(labState.base, labState.addons);

    setText(recipeNo, 'NO. 1987-' + String(labState.seq + 1).padStart(3, '0'));
    setText(recipeKicker, recipe.kicker);
    setText(recipeName, recipe.name);
    setText(recipeDesc, recipe.desc);
    setText(recipeMood, recipe.mood);
    setText(recipeFizz, String(recipe.fizz));
    setText(recipeTags, recipe.tags);
    setText(recipeStamp, recipe.stamp);
    if (recipeStamp) recipeStamp.classList.toggle('is-hot', recipe.hot);

    if (recipeFizzBar) {
      Array.prototype.forEach.call(recipeFizzBar.children, function (bar, i) {
        bar.classList.toggle('is-on', i < recipe.fizz);
      });
    }

    return recipe;
  }

  function announceRecipe(recipe, prefix) {
    if (!labStatus) return;
    labStatus.textContent = (prefix || '') + recipe.name + '，气泡指数 ' + recipe.fizz + ' / 10，适配心情：' + recipe.mood + '。';
  }

  if (labBases && labAddons && shakeBtn) {
    syncLabControls();
    renderRecipe(false);

    labBases.addEventListener('click', function (event) {
      var btn = event.target.closest('[data-base]');
      if (!btn || !LAB_BASES[btn.dataset.base]) return;
      if (labState.base === btn.dataset.base) return;
      labState.base = btn.dataset.base;
      syncLabControls();
      var recipe = renderRecipe(true);
      announceRecipe(recipe);
    });

    labAddons.addEventListener('click', function (event) {
      var btn = event.target.closest('[data-addon]');
      if (!btn || !LAB_ADDONS[btn.dataset.addon]) return;
      var id = btn.dataset.addon;
      var index = labState.addons.indexOf(id);
      if (index !== -1) {
        labState.addons.splice(index, 1);
      } else if (labState.addons.length >= LAB_MAX_ADDONS) {
        showToast('最多加 3 样料，再多就不刚刚好了。');
        if (labStatus) labStatus.textContent = '最多只能加 3 样料，已经够上头了。';
        return;
      } else {
        labState.addons.push(id);
      }
      syncLabControls();
      var recipe = renderRecipe(true);
      announceRecipe(recipe);
    });

    shakeBtn.addEventListener('click', function () {
      var baseKeys = Object.keys(LAB_BASES);
      var base = baseKeys[Math.floor(Math.random() * baseKeys.length)];

      var pool = LAB_ADDON_ORDER.slice();
      for (var i = pool.length - 1; i > 0; i -= 1) {
        var j = Math.floor(Math.random() * (i + 1));
        var temp = pool[i];
        pool[i] = pool[j];
        pool[j] = temp;
      }
      var amount = Math.floor(Math.random() * (LAB_MAX_ADDONS + 1));
      var picked = pool.slice(0, amount).sort(function (a, b) {
        return LAB_ADDON_ORDER.indexOf(a) - LAB_ADDON_ORDER.indexOf(b);
      });

      labState.base = base;
      labState.addons = picked;
      labState.count += 1;
      syncLabControls();
      setText(shakeCount, '已手搓 ' + labState.count + ' 杯');
      var recipe = renderRecipe(true);
      announceRecipe(recipe, '摇一摇完成：');

      if (labResult) {
        window.clearTimeout(shakeTimer);
        labResult.classList.remove('is-shaking');
        if (!reduceMotion.matches) {
          void labResult.offsetWidth;
          labResult.classList.add('is-shaking');
          shakeTimer = window.setTimeout(function () {
            labResult.classList.remove('is-shaking');
          }, 820);
        }
      }
    });
  }

  /* ---------- 找到我们筛选 ---------- */
  var filterButtons = $$('.filter-btn[data-filter]');
  var locationCards = $$('#locations .location-card');
  var findCount = $('#findCount');

  var FILTER_LABELS = { all: '全部', store: '门店', vending: '贩卖机' };

  function applyFilter(filter) {
    if (!FILTER_LABELS[filter]) filter = 'all';
    var shown = 0;

    filterButtons.forEach(function (btn) {
      var active = btn.dataset.filter === filter;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    locationCards.forEach(function (card) {
      var match = filter === 'all' || card.dataset.type === filter;
      card.hidden = !match;
      if (match) {
        shown += 1;
        card.classList.add('is-visible');
      }
    });

    if (findCount) {
      findCount.textContent = filter === 'all'
        ? '正在显示全部 ' + shown + ' 个点位'
        : '正在显示 ' + shown + ' 个' + FILTER_LABELS[filter] + '点位';
    }
  }

  if (filterButtons.length && locationCards.length) {
    filterButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyFilter(btn.dataset.filter);
      });
    });
  }

  /* ---------- 营养成分弹窗 ---------- */
  var openNutrition = $('#openNutrition');
  var nutritionDialog = $('#nutritionDialog');
  var closeNutrition = $('#closeNutrition');
  var dialogOpener = null;

  function dialogIsOpen() {
    return nutritionDialog && (nutritionDialog.open || nutritionDialog.hasAttribute('open'));
  }

  function openDialog() {
    if (!nutritionDialog) return;
    dialogOpener = document.activeElement;
    if (typeof nutritionDialog.showModal === 'function') {
      if (!nutritionDialog.open) nutritionDialog.showModal();
    } else {
      nutritionDialog.setAttribute('open', '');
    }
    document.body.classList.add('modal-open');
    if (closeNutrition) closeNutrition.focus();
  }

  function afterDialogClosed() {
    document.body.classList.remove('modal-open');
    if (dialogOpener && typeof dialogOpener.focus === 'function' && document.contains(dialogOpener)) {
      dialogOpener.focus();
    }
    dialogOpener = null;
  }

  function closeDialog() {
    if (!nutritionDialog) return;
    if (typeof nutritionDialog.close === 'function' && nutritionDialog.open) {
      nutritionDialog.close();
    } else {
      nutritionDialog.removeAttribute('open');
      afterDialogClosed();
    }
  }

  if (openNutrition && nutritionDialog) {
    openNutrition.addEventListener('click', openDialog);
    if (closeNutrition) closeNutrition.addEventListener('click', closeDialog);

    nutritionDialog.addEventListener('click', function (event) {
      if (event.target === nutritionDialog) closeDialog();
    });

    nutritionDialog.addEventListener('close', afterDialogClosed);

    nutritionDialog.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && typeof nutritionDialog.showModal !== 'function') {
        event.preventDefault();
        closeDialog();
      }
    });
  }

  /* ---------- 页头状态与导航高亮 ---------- */
  var navLinks = $$('.primary-nav a');
  var sectionIds = ['home', 'flavors', 'lab', 'story', 'find'];
  var sections = sectionIds.map(function (id) { return document.getElementById(id); }).filter(Boolean);
  var ticking = false;

  function updateHeaderState() {
    if (!header) return;
    header.classList.toggle('is-scrolled', window.scrollY > 8);
  }

  function updateActiveNav() {
    if (!navLinks.length || !sections.length) return;
    var headerHeight = header ? header.offsetHeight : 0;
    var probe = window.scrollY + headerHeight + Math.min(window.innerHeight * 0.28, 220);
    var current = sections[0].id;

    sections.forEach(function (section) {
      if (section.offsetTop <= probe) current = section.id;
    });

    var doc = document.documentElement;
    if (window.innerHeight + window.scrollY >= doc.scrollHeight - 4) {
      current = sections[sections.length - 1].id;
    }

    navLinks.forEach(function (link) {
      var active = link.getAttribute('href') === '#' + current;
      link.classList.toggle('is-active', active);
      if (active) {
        link.setAttribute('aria-current', 'location');
      } else {
        link.removeAttribute('aria-current');
      }
    });
  }

  function onScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(function () {
      ticking = false;
      updateHeaderState();
      updateActiveNav();
    });
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  updateHeaderState();
  updateActiveNav();

  /* ---------- 滚动入场 ---------- */
  var revealEls = $$('[data-reveal]');

  function revealAll() {
    revealEls.forEach(function (el) { el.classList.add('is-visible'); });
  }

  if (!revealEls.length) {
    // 无需处理
  } else if (reduceMotion.matches || !('IntersectionObserver' in window)) {
    revealAll();
  } else {
    var revealObserver = new IntersectionObserver(function (entries, observer) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });

    revealEls.forEach(function (el) { revealObserver.observe(el); });

    if (reduceMotion.addEventListener) {
      reduceMotion.addEventListener('change', function (event) {
        if (event.matches) {
          revealObserver.disconnect();
          revealAll();
        }
      });
    }
  }
})();
