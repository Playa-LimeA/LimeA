/* 汐灵智能 TIDEMIND AI — 官网交互脚本（纯原生 JS，无外部依赖，不发起网络请求） */
(function () {
  "use strict";

  var doc = document;
  var reduceMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  function $(selector, root) {
    return (root || doc).querySelector(selector);
  }

  function $$(selector, root) {
    return Array.prototype.slice.call((root || doc).querySelectorAll(selector));
  }

  /* ------------------------------------------------------------------
   * 全局提示条
   * ------------------------------------------------------------------ */
  var toastEl = $("#toast");
  var toastTextEl = $("#toast-text");
  var toastTimer = null;

  function showToast(message) {
    if (!toastEl || !toastTextEl) return;
    toastTextEl.textContent = message;
    toastEl.classList.add("is-visible");
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      toastEl.classList.remove("is-visible");
      toastTimer = null;
    }, 2800);
  }

  /* ------------------------------------------------------------------
   * 页头滚动状态 + 移动端导航
   * ------------------------------------------------------------------ */
  var header = $(".site-header");
  var nav = $("#primary-nav");
  var navToggle = $(".nav-toggle");
  var navLinks = $$(".site-nav__link");

  function onScrollHeader() {
    if (!header) return;
    header.classList.toggle("is-scrolled", window.scrollY > 10);
  }

  function setNavOpen(open) {
    if (!nav || !navToggle) return;
    nav.classList.toggle("is-open", open);
    doc.body.classList.toggle("nav-open", open);
    navToggle.setAttribute("aria-expanded", open ? "true" : "false");
    navToggle.setAttribute("aria-label", open ? "关闭导航菜单" : "打开导航菜单");
  }

  if (navToggle && nav) {
    navToggle.addEventListener("click", function () {
      setNavOpen(!nav.classList.contains("is-open"));
    });

    nav.addEventListener("click", function (event) {
      var link = event.target.closest ? event.target.closest("a") : null;
      if (link) setNavOpen(false);
    });

    doc.addEventListener("click", function (event) {
      if (!nav.classList.contains("is-open")) return;
      var target = event.target;
      if (nav.contains(target) || navToggle.contains(target)) return;
      setNavOpen(false);
    });

    doc.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && nav.classList.contains("is-open")) {
        setNavOpen(false);
        navToggle.focus();
      }
    });

    window.addEventListener("resize", function () {
      if (window.innerWidth > 980 && nav.classList.contains("is-open")) setNavOpen(false);
    });
  }

  window.addEventListener("scroll", onScrollHeader, { passive: true });
  onScrollHeader();

  /* 导航高亮（scrollspy） */
  var spySections = navLinks
    .map(function (link) {
      var id = link.getAttribute("href");
      return id && id.charAt(0) === "#" ? doc.querySelector(id) : null;
    })
    .filter(Boolean);

  var spyTicking = false;

  function updateSpy() {
    spyTicking = false;
    if (!spySections.length) return;
    var probe = window.scrollY + (window.innerHeight * 0.32);
    var currentId = "";
    spySections.forEach(function (section) {
      if (section.offsetTop <= probe) currentId = section.id;
    });
    navLinks.forEach(function (link) {
      var active = link.getAttribute("href") === "#" + currentId;
      link.classList.toggle("is-current", active);
      if (active) {
        link.setAttribute("aria-current", "location");
      } else {
        link.removeAttribute("aria-current");
      }
    });
  }

  window.addEventListener(
    "scroll",
    function () {
      if (spyTicking) return;
      spyTicking = true;
      window.requestAnimationFrame(updateSpy);
    },
    { passive: true }
  );
  window.addEventListener("resize", updateSpy);
  updateSpy();

  /* ------------------------------------------------------------------
   * 滚动进入动效
   * ------------------------------------------------------------------ */
  var revealEls = $$("[data-reveal]");

  function revealAll() {
    revealEls.forEach(function (el) {
      el.classList.add("is-visible");
    });
  }

  if (reduceMotion || !("IntersectionObserver" in window)) {
    revealAll();
  } else {
    var revealObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            revealObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -6% 0px" }
    );
    revealEls.forEach(function (el) {
      revealObserver.observe(el);
    });
  }

  /* ------------------------------------------------------------------
   * Hero 数字滚动（128,000）
   * ------------------------------------------------------------------ */
  var countEl = $("[data-count]");

  function formatCount(value) {
    return Math.round(value).toLocaleString("en-US");
  }

  function animateCount() {
    if (!countEl) return;
    var target = parseInt(countEl.getAttribute("data-count"), 10);
    if (isNaN(target)) return;
    if (reduceMotion) {
      countEl.textContent = formatCount(target);
      return;
    }
    var startTime = null;
    var duration = 1500;
    function step(timestamp) {
      if (startTime === null) startTime = timestamp;
      var progress = Math.min((timestamp - startTime) / duration, 1);
      var eased = 1 - Math.pow(1 - progress, 3);
      countEl.textContent = formatCount(target * eased);
      if (progress < 1) {
        window.requestAnimationFrame(step);
      } else {
        countEl.textContent = formatCount(target);
      }
    }
    window.requestAnimationFrame(step);
  }

  if (countEl) {
    if (reduceMotion || !("IntersectionObserver" in window)) {
      if (reduceMotion) countEl.textContent = formatCount(parseInt(countEl.getAttribute("data-count"), 10) || 0);
    } else {
      var countObserver = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting) {
              animateCount();
              countObserver.disconnect();
            }
          });
        },
        { threshold: 0.4 }
      );
      countObserver.observe(countEl);
    }
  }

  /* ------------------------------------------------------------------
   * 能力数据条
   * ------------------------------------------------------------------ */
  var chart = $("[data-capability-chart]");
  if (chart) {
    if (reduceMotion || !("IntersectionObserver" in window)) {
      chart.classList.add("is-inview");
    } else {
      var chartObserver = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting) {
              chart.classList.add("is-inview");
              chartObserver.disconnect();
            }
          });
        },
        { threshold: 0.3 }
      );
      chartObserver.observe(chart);
    }
  }

  /* ------------------------------------------------------------------
   * 价格：月付 / 年付切换 & 套餐按钮
   * ------------------------------------------------------------------ */
  var pricingGrid = $("[data-pricing]");
  var billingSwitch = $(".billing-switch");
  var billingBtns = $$(".billing-switch__btn");
  var billingAnnounce = $("#billing-announce");
  var billingTimers = [];
  var currentBilling = "monthly";

  function clearBillingTimers() {
    billingTimers.forEach(function (id) {
      window.clearTimeout(id);
    });
    billingTimers = [];
  }

  function setBilling(mode) {
    if (mode !== "monthly" && mode !== "yearly") return;
    if (mode === currentBilling) return;
    currentBilling = mode;
    clearBillingTimers();

    billingBtns.forEach(function (btn) {
      var active = btn.getAttribute("data-billing") === mode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    if (billingSwitch) billingSwitch.setAttribute("data-active", mode);
    if (pricingGrid) pricingGrid.setAttribute("data-billing", mode);

    var swapEls = $$(".price__amount, .price__unit, .price__note", pricingGrid || doc);

    function applyText() {
      swapEls.forEach(function (el) {
        var value = el.getAttribute("data-" + mode);
        if (value !== null) el.textContent = value;
        el.classList.remove("is-swapping");
      });
    }

    if (reduceMotion) {
      applyText();
    } else {
      swapEls.forEach(function (el) {
        el.classList.add("is-swapping");
      });
      billingTimers.push(window.setTimeout(applyText, 150));
    }

    if (billingAnnounce) {
      billingAnnounce.textContent =
        mode === "yearly" ? "已切换为年付，年付享 8 折优惠。" : "已切换为月付，按月付费可随时取消。";
    }
  }

  billingBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      setBilling(btn.getAttribute("data-billing"));
    });
  });

  $$("[data-plan]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var plan = btn.getAttribute("data-plan");
      if (plan === "free") {
        var demoSection = $("#demo");
        var chatInput = $("#chat-input");
        if (demoSection) {
          demoSection.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
        }
        if (chatInput) {
          window.setTimeout(
            function () {
              chatInput.focus({ preventScroll: true });
            },
            reduceMotion ? 0 : 420
          );
        }
        showToast("免费版无需开通，直接和汐灵聊两句吧。");
      } else if (plan === "pro") {
        showToast("已记下进阶版意向（演示站不会产生真实扣费）。");
      } else if (plan === "team") {
        showToast("团队版咨询已收到（演示站不会提交信息），欢迎来海风路 1 号喝汽水。");
      }
    });
  });

  /* ------------------------------------------------------------------
   * 招聘岗位展开
   * ------------------------------------------------------------------ */
  $$("[data-job-toggle]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var targetId = btn.getAttribute("aria-controls");
      var detail = targetId ? doc.getElementById(targetId) : null;
      if (!detail) return;
      var willOpen = detail.hasAttribute("hidden");
      if (willOpen) {
        detail.removeAttribute("hidden");
      } else {
        detail.setAttribute("hidden", "");
      }
      btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
      if (btn.firstChild && btn.firstChild.nodeType === 3) {
        btn.firstChild.nodeValue = willOpen ? "收起岗位 " : "查看岗位 ";
      }
      var card = btn.closest ? btn.closest(".job-card") : null;
      if (card) card.classList.toggle("is-open", willOpen);
    });
  });

  /* ------------------------------------------------------------------
   * 开发者终端：Tab 切换 & 复制代码
   * ------------------------------------------------------------------ */
  var codeTabs = $$("[data-code-tab]");
  var codePanels = $$("[data-code-panel]");
  var copyBtn = $("#copy-code");
  var copyLabel = copyBtn ? $(".copy-btn__label", copyBtn) : null;
  var copyResetTimer = null;

  function setCodeTab(name) {
    codeTabs.forEach(function (tab) {
      var active = tab.getAttribute("data-code-tab") === name;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
      tab.setAttribute("tabindex", active ? "0" : "-1");
    });
    codePanels.forEach(function (panel) {
      var active = panel.getAttribute("data-code-panel") === name;
      if (active) {
        panel.removeAttribute("hidden");
      } else {
        panel.setAttribute("hidden", "");
      }
    });
  }

  codeTabs.forEach(function (tab, index) {
    tab.addEventListener("click", function () {
      setCodeTab(tab.getAttribute("data-code-tab"));
    });
    tab.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      event.preventDefault();
      var offset = event.key === "ArrowRight" ? 1 : -1;
      var next = codeTabs[(index + offset + codeTabs.length) % codeTabs.length];
      if (next) {
        next.click();
        next.focus();
      }
    });
  });

  function fallbackCopy(text) {
    try {
      var ta = doc.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.left = "-1000px";
      ta.style.opacity = "0";
      doc.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = doc.execCommand("copy");
      doc.body.removeChild(ta);
      return ok;
    } catch (err) {
      return false;
    }
  }

  function copyText(text) {
    return new Promise(function (resolve) {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        try {
          navigator.clipboard.writeText(text).then(
            function () {
              resolve(true);
            },
            function () {
              resolve(fallbackCopy(text));
            }
          );
        } catch (err) {
          resolve(fallbackCopy(text));
        }
      } else {
        resolve(fallbackCopy(text));
      }
    });
  }

  if (copyBtn) {
    copyBtn.addEventListener("click", function () {
      var activeTab = $(".terminal__tab.is-active");
      var activePanel = $(".code-panel:not([hidden])");
      var codeEl = activePanel ? activePanel.querySelector("code") : null;
      var text = codeEl ? codeEl.textContent : "";
      if (!text) {
        showToast("没有找到可复制的示例代码。");
        return;
      }
      var langName = activeTab && activeTab.getAttribute("data-code-tab") === "js" ? "JavaScript" : "curl";

      copyText(text).then(function (ok) {
        if (ok) {
          if (copyLabel) copyLabel.textContent = "已复制";
          copyBtn.classList.add("is-copied");
          showToast("已复制 " + langName + " 示例代码到剪贴板。");
          if (copyResetTimer) window.clearTimeout(copyResetTimer);
          copyResetTimer = window.setTimeout(function () {
            if (copyLabel) copyLabel.textContent = "复制";
            copyBtn.classList.remove("is-copied");
            copyResetTimer = null;
          }, 1800);
        } else {
          showToast("复制没成功，请手动选中代码后复制。");
        }
      });
    });
  }

  /* ------------------------------------------------------------------
   * 跨站外链拦截 & 文章按钮
   * ------------------------------------------------------------------ */
  function findClosest(target, selector) {
    var el = target;
    while (el && el.nodeType === 1) {
      if (el.matches && el.matches(selector)) return el;
      el = el.parentElement;
    }
    return null;
  }

  doc.addEventListener("click", function (event) {
    var hostLink = findClosest(event.target, "[data-host]");
    if (hostLink) {
      event.preventDefault();
      var host = hostLink.getAttribute("data-host") || "";
      if (!host) return;
      try {
        doc.dispatchEvent(
          new CustomEvent("limea:navigate", {
            detail: { host: host },
          })
        );
      } catch (err) {
        /* 旧浏览器不支持 CustomEvent 构造时忽略 */
      }
      showToast("已拦截前往 " + host + " 的传送门（本地演示不跳转）");
      return;
    }

    var articleBtn = findClosest(event.target, "[data-article]");
    if (articleBtn) {
      event.preventDefault();
      var name = articleBtn.getAttribute("data-article") || "";
      showToast("「" + name + "」为本地演示内容，暂未开放全文。");
    }
  });

  /* ------------------------------------------------------------------
   * 在线演示：本地脚本对话
   * ------------------------------------------------------------------ */
  var chatForm = $("#chat-form");
  var chatInput = $("#chat-input");
  var chatLog = $("#chat-log");
  var chatReset = $("#chat-reset");
  var chatSend = $("#chat-send");
  var chatCount = $("#chat-count");
  var chatHint = $("#chat-hint");
  var chatChips = $$(".prompt-chip");
  var initialGreeting = chatLog ? chatLog.innerHTML : "";

  var chatBusy = false;
  var chatComposing = false;
  var chatTimers = [];
  var typingEl = null;
  var fallbackIndex = 0;
  var MAX_LEN = 500;

  var REPLIES = {
    weekly: [
      "收到，周报这事不烧心。给您一版「从从容容、游刃有余」的模板：",
      "一、本周完成的三件事：只写结果，不写苦劳。<br>二、正在推进的两件事：写清卡点，也写下一步。<br>三、下周只定一个最重要目标：其他都是加分项。",
      "结尾可以加一句：「以上事项均已收尾，剩余部分周一继续。」老板看完大概率只回一个「好」，这就是大结果。"
    ],
    tired: [
      "先不急着解决问题，坐下来歇会儿。压力这东西，汐灵不吃，您也可以少吃两口。",
      "今天只做三件小事就好：喝口水；把最急的那件事缩成 10 分钟就能开始的小步骤；剩下的交给明天。",
      "跟我念一遍：已老实，求放过。对自己说也算数。我陪您把这 10 分钟走完，剩下的海风会处理。"
    ],
    rice: [
      "白米饭好吃的秘诀，汐灵可以认真讲三分钟：",
      "1. 米洗两遍就够，别搓到发白；<br>2. 水面比米高一个指节，泡 20 分钟再按煮饭键；<br>3. 跳闸后别急着开盖，焖 10 分钟，再用饭勺从底往上翻松。",
      "再配一瓶冰镇海盐青柠汽水就更绝了——对，就是和<a href=\"#\" data-host=\"beluga.world\">白鲸汽水</a>联名的那款。尊嘟假嘟？您试一口就知道了。"
    ],
    weekend: [
      "周末在澄湾，可以这么过：",
      "上午去灯塔区的海风广场吹吹风，顺着白堤路走到旧码头，看第 328 个晴天把海面照得发亮；中午在青柠港吃碗热乎的，白米饭记得加一碗。",
      "下午去潮汐大道坐<a href=\"#\" data-host=\"tide.world\">潮汐交通</a>的滨海观光线，到珊瑚湾下车；傍晚上云顶观景台看日落，收尾再去栖鹭湾散个步。人不多，风刚好，松弛感直接拉满。"
    ],
    hello: [
      "您好呀，我是汐灵，汐灵智能的生活助理，编号 001。",
      "今天澄湾晴，24°C，海风 3 级。想让我帮忙收个尾、写点东西，还是单纯聊两句，都可以。"
    ],
    fish: [
      "「蓝色大肥鱼」这个昵称，我已经老实接受了。毕竟鲸尾发饰一戴，确实有点像……",
      "但请允许我纠正一下用词：是「蓝色大肥鱼」，不是「胖」。已老实，求放过。"
    ],
    thanks: [
      "不客气，能帮上忙就好。",
      "您去忙您的，剩下的收尾交给我——记得按时吃饭，白米饭要趁热。"
    ],
    weather: [
      "澄湾今天晴，24°C，海风 3 级，已经是连续第 328 个晴天了。",
      "适合出门走走，也适合把窗户打开，让风替您翻一页待办清单。"
    ],
    api: [
      "接入潮汐 API 很省心：兼容 OpenAI 格式，把 baseURL 换成 <code>api.tidemind.world/v1</code>，模型名填 <code>tidemind-t1</code> 就能跑。",
      "页面「开发者」区域有 curl 和 JavaScript 两版示例，点一下就能复制，手搓也能接。本演示不联网，不会真的发出请求。"
    ],
    easter: [
      "您发现啦？「汐灵智能相信：您看到的，正是我们希望您看到的。」这句话就藏在页脚。",
      "不过放心，本地演示真的不联网，也没有在偷看您——汐灵只负责把事情办妥。"
    ],
    intro: [
      "我是汐灵，住在您手机里的生活助理，特长是记事、写东西、排日程和帮人收尾。",
      "在这里可以试试：让我写周报、陪您聊聊压力、教您煮白米饭、推荐澄湾周末去处，或者问问汐灵 T1 和潮汐 API。"
    ],
    fallback: [
      "您这句话我记下了，不过本地演示的脚本还在学。可以换个说法，或者点上面的快捷问题：周报、累了想聊聊、白米饭、澄湾周末都行。",
      "嗯……这个话题有点超纲，汐灵先老实一下：已老实，求放过。要不试试问我「周末澄湾有什么好玩的」？",
      "没太听懂，但态度很认真。您可以说「帮我写周报」「今天有点累」「白米饭怎么煮」或者「潮汐 API 怎么接」。",
      "这题我只会一点点，怕答歪了。换个关键词试试？周报、压力、白米饭、周末、大肥鱼、天气、API 都在我的词库里。"
    ]
  };

  function pickReply(rawText) {
    var text = rawText.toLowerCase();
    if (/周报|日报|汇报|总结|述职|周总结/.test(text)) return REPLIES.weekly;
    if (/累|压力|难过|焦虑|烦|emo|不开心|崩溃|加班|想哭|丧|摆烂|难受|辛苦/.test(text)) return REPLIES.tired;
    if (/饭|米|吃|饿|煮|电饭煲|下厨|菜谱/.test(text)) return REPLIES.rice;
    if (/周末|去哪|澄湾|好玩|景点|旅游|逛|海边|散步|放假|约会/.test(text)) return REPLIES.weekend;
    if (/大肥鱼|肥鱼|胖鱼|鲸鱼|昵称|外号|蓝鱼/.test(text)) return REPLIES.fish;
    if (/谢谢|感谢|多谢|辛苦|爱你|喜欢你/.test(text)) return REPLIES.thanks;
    if (/天气|晴天|下雨|温度|海风|气温/.test(text)) return REPLIES.weather;
    if (/api|接口|开发|模型|token|词元|sdk|接入|curl|代码|t1/.test(text)) return REPLIES.api;
    if (/楚门|彩蛋|希望您看到|truman|truman\s*show/.test(text)) return REPLIES.easter;
    if (/你好|您好|嗨|hi|hello|在吗|早上好|上午好|下午好|晚上好|你是谁|介绍一下/.test(text)) return REPLIES.hello;
    if (/功能|能做什么|会什么|会干什么|帮我做什么|怎么用/.test(text)) return REPLIES.intro;

    var list = REPLIES.fallback;
    var reply = list[fallbackIndex % list.length];
    fallbackIndex += 1;
    return [reply];
  }

  function scrollChatToBottom(smooth) {
    if (!chatLog) return;
    if (typeof chatLog.scrollTo === "function") {
      chatLog.scrollTo({
        top: chatLog.scrollHeight,
        behavior: smooth && !reduceMotion ? "smooth" : "auto"
      });
    } else {
      chatLog.scrollTop = chatLog.scrollHeight;
    }
  }

  function createBotAvatar() {
    var avatar = doc.createElement("div");
    avatar.className = "msg__avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.innerHTML = '<img src="logo.svg" alt="" width="26" height="26">';
    return avatar;
  }

  function appendUserMessage(text) {
    if (!chatLog) return;
    var msg = doc.createElement("div");
    msg.className = "msg msg--user";

    var body = doc.createElement("div");
    body.className = "msg__body";

    var bubble = doc.createElement("div");
    bubble.className = "msg__bubble";
    var p = doc.createElement("p");
    p.textContent = text;
    bubble.appendChild(p);

    var meta = doc.createElement("span");
    meta.className = "msg__meta";
    meta.textContent = "您 · 刚刚";

    body.appendChild(bubble);
    body.appendChild(meta);
    msg.appendChild(body);
    chatLog.appendChild(msg);
    scrollChatToBottom(true);
  }

  function appendBotMessage(paragraphs) {
    if (!chatLog) return;
    var msg = doc.createElement("div");
    msg.className = "msg msg--bot";
    msg.appendChild(createBotAvatar());

    var body = doc.createElement("div");
    body.className = "msg__body";

    var bubble = doc.createElement("div");
    bubble.className = "msg__bubble";

    paragraphs.forEach(function (paragraph, index) {
      var line = doc.createElement("span");
      line.className = "line";
      line.style.setProperty("--line-delay", index * 280 + "ms");
      line.innerHTML = paragraph;
      bubble.appendChild(line);
    });

    var meta = doc.createElement("span");
    meta.className = "msg__meta";
    meta.textContent = "汐灵 T1.2 · 刚刚";

    body.appendChild(bubble);
    body.appendChild(meta);
    msg.appendChild(body);
    chatLog.appendChild(msg);
    scrollChatToBottom(true);
  }

  function appendTyping() {
    if (!chatLog) return null;
    var msg = doc.createElement("div");
    msg.className = "msg msg--bot msg--typing";
    msg.appendChild(createBotAvatar());

    var body = doc.createElement("div");
    body.className = "msg__body";

    var bubble = doc.createElement("div");
    bubble.className = "msg__bubble";
    bubble.innerHTML =
      '<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>汐灵正在想怎么接住…</span>';

    body.appendChild(bubble);
    msg.appendChild(body);
    chatLog.appendChild(msg);
    scrollChatToBottom(true);
    return msg;
  }

  function setChatBusy(busy) {
    chatBusy = busy;
    if (chatLog) chatLog.setAttribute("aria-busy", busy ? "true" : "false");
    if (chatSend) chatSend.disabled = busy;
    chatChips.forEach(function (chip) {
      chip.disabled = busy;
    });
  }

  function updateChatCount() {
    if (!chatInput || !chatCount) return;
    var len = chatInput.value.length;
    chatCount.textContent = String(len);
    var wrap = chatCount.parentElement;
    if (wrap) wrap.classList.toggle("is-near-limit", len >= MAX_LEN - 40);
    if (chatHint && len >= MAX_LEN) {
      chatHint.textContent = "已经到 500 字啦，汐灵一次只能听这么多。";
    } else if (chatHint) {
      chatHint.textContent = "本地脚本模拟，不会联网，也不会记住您说过的话。";
    }
  }

  function addChatTimer(fn, ms) {
    var id = window.setTimeout(function () {
      var idx = chatTimers.indexOf(id);
      if (idx !== -1) chatTimers.splice(idx, 1);
      fn();
    }, ms);
    chatTimers.push(id);
    return id;
  }

  function sendChatMessage(rawText) {
    if (!chatLog) return;
    var text = String(rawText || "").trim();
    if (!text) {
      if (chatInput) chatInput.focus();
      showToast("先和汐灵说点什么吧。");
      return;
    }
    if (text.length > MAX_LEN) text = text.slice(0, MAX_LEN);
    if (chatBusy) {
      showToast("汐灵还在想上一句，稍等一下。");
      return;
    }

    appendUserMessage(text);
    if (chatInput) chatInput.value = "";
    updateChatCount();
    setChatBusy(true);

    typingEl = appendTyping();
    var reply = pickReply(text);
    var delay = reduceMotion ? 160 : 620 + Math.min(520, text.length * 14);

    addChatTimer(function () {
      if (typingEl && typingEl.parentNode) {
        typingEl.parentNode.removeChild(typingEl);
      }
      typingEl = null;
      appendBotMessage(reply);
      setChatBusy(false);
      if (chatInput && doc.activeElement !== chatInput) {
        /* 不强行抢焦点，只保证发送按钮可用 */
      }
    }, delay);
  }

  if (chatForm && chatInput && chatLog) {
    chatForm.addEventListener("submit", function (event) {
      event.preventDefault();
      if (chatComposing) return;
      sendChatMessage(chatInput.value);
    });

    chatInput.addEventListener("input", updateChatCount);

    chatInput.addEventListener("compositionstart", function () {
      chatComposing = true;
    });

    chatInput.addEventListener("compositionend", function () {
      chatComposing = false;
      updateChatCount();
    });

    chatInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.isComposing || chatComposing || event.keyCode === 229)) {
        event.preventDefault();
      }
    });

    chatChips.forEach(function (chip) {
      chip.addEventListener("click", function () {
        var prompt = chip.getAttribute("data-prompt") || chip.textContent || "";
        if (chatBusy) {
          showToast("汐灵还在想上一句，稍等一下。");
          return;
        }
        sendChatMessage(prompt);
      });
    });

    if (chatReset) {
      chatReset.addEventListener("click", function () {
        chatTimers.forEach(function (id) {
          window.clearTimeout(id);
        });
        chatTimers = [];
        typingEl = null;
        setChatBusy(false);
        chatLog.innerHTML = initialGreeting;
        chatInput.value = "";
        updateChatCount();
        chatLog.scrollTop = 0;
        chatInput.focus({ preventScroll: true });
        showToast("对话已重开，汐灵重新上线。");
      });
    }

    updateChatCount();
    scrollChatToBottom(false);
  }

  /* 若页面带锚点进入（如 #demo），给聊天输入框一点温柔提示 */
  window.addEventListener("load", function () {
    updateSpy();
    if (window.location.hash === "#demo" && chatInput) {
      /* 不自动聚焦，避免移动端键盘弹出打断浏览 */
    }
  });
})();
