/* AI娘同好会 · 交互
   数据来自 data/characters.js（window.AI_NIANG_DATA），避免 file:// 下的 fetch 限制。 */

(function () {
  'use strict';

  const DATA = window.AI_NIANG_DATA;
  if (!DATA || !Array.isArray(DATA.characters)) return;

  const CHARACTERS = DATA.characters;
  const BY_ID = new Map(CHARACTERS.map((c) => [c.id, c]));

  // 画廊插画。文件不存在时自动隐藏，方便后续用生图脚本补图。
  const GALLERY_ART = [
    {
      src: 'images/gallery/whale-girl-dusk-pier.png',
      title: '黄昏栈桥',
      who: '鲸鲸 · Seedream',
      alt: '黄昏木栈桥上，鲸鲸半跪着把鲸鱼小提灯挂上栏杆铜钩，远处是灯塔',
    },
    {
      src: 'images/gallery/whale-girl-dusk-pier-alt.jpg',
      title: '黄昏栈桥（另一版）',
      who: '鲸鲸 · MiniMax',
      alt: '同一场景的另一版插画：鲸鲸在栈桥上挂提灯',
    },
    {
      src: 'images/gallery/qwen-courtyard.jpg',
      title: '庭院回廊',
      who: '千问大小姐 · MiniMax',
      alt: '千问大小姐在古典庭院回廊下撑开折扇',
    },
    {
      src: 'images/gallery/qwen-story.jpg',
      title: '灯下理账',
      who: '千问大小姐 · Seedream',
      alt: '千问大小姐在灯下整理账册的插画',
    },
    {
      src: 'images/gallery/chatgpt-story.jpg',
      title: '前辈的书房',
      who: 'ChatGPT 白龙娘 · Seedream',
      alt: '白龙娘在堆满书卷的书房里处理事务的插画',
    },
    {
      src: 'images/gallery/claude-story.jpg',
      title: '窗边的稿纸',
      who: 'Claude 克劳德小姐 · Seedream',
      alt: '克劳德小姐在窗边整理稿纸的插画',
    },
    {
      src: 'images/gallery/gemini-story.jpg',
      title: '猫与云',
      who: 'Gemini 哈基米 · Seedream',
      alt: '哈基米与猫在云边发呆的插画',
    },
    {
      src: 'images/gallery/glm-story.jpg',
      title: '深夜实验室',
      who: 'GLM Z娘 · Seedream',
      alt: 'Z娘在深夜实验室里推演的插画',
    },
    {
      src: 'images/gallery/grok-story.jpg',
      title: '屋顶夜谈',
      who: 'Grok 小恶魔 · Seedream',
      alt: 'Grok 在屋顶上夜谈的插画',
    },
    {
      src: 'images/gallery/kimi-story.jpg',
      title: '月下长卷',
      who: 'Kimi · Seedream',
      alt: 'Kimi 在月下读长卷的插画',
    },
  ];

  const $ = (sel, root) => (root || document).querySelector(sel);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  /* ---------- 统计 ---------- */
  const statQuotes = $('#statQuotes');
  const statMemes = $('#statMemes');
  if (statQuotes) {
    statQuotes.textContent = String(CHARACTERS.reduce((n, c) => n + (c.quotes ? c.quotes.length : 0), 0));
  }
  if (statMemes) {
    statMemes.textContent = String(CHARACTERS.reduce((n, c) => n + (c.memes ? c.memes.length : 0), 0));
  }

  /* ---------- 角色筛选 ---------- */
  const charFilters = $('#charFilters');
  const charGrid = $('#charGrid');
  const charEmpty = $('#charEmpty');
  let currentFilter = 'all';

  function renderFilters() {
    if (!charFilters) return;
    charFilters.textContent = '';
    const options = [{ key: 'all', label: '全部' }].concat(
      CHARACTERS.map((c) => ({ key: c.model, label: c.model })),
    );
    options.forEach((opt) => {
      const btn = el('button', 'filter', opt.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(opt.key === currentFilter));
      btn.addEventListener('click', () => {
        currentFilter = opt.key;
        renderFilters();
        renderCharacters();
      });
      charFilters.appendChild(btn);
    });
  }

  function renderCharacters() {
    if (!charGrid) return;
    charGrid.textContent = '';
    const list = CHARACTERS.filter((c) => currentFilter === 'all' || c.model === currentFilter);
    if (charEmpty) charEmpty.hidden = list.length > 0;

    list.forEach((c) => {
      const card = el('article', 'char-card');
      card.style.setProperty('--tint', c.tint || '#4A6FA5');

      const btn = el('button', 'char-card__btn');
      btn.type = 'button';
      btn.setAttribute('aria-haspopup', 'dialog');
      btn.setAttribute('aria-label', `查看 ${c.name} 的设定`);

      const media = el('span', 'char-card__media');
      const img = el('img');
      img.src = c.cover;
      img.alt = `${c.name} 立绘`;
      img.loading = 'lazy';
      media.appendChild(img);
      const model = el('span', 'char-card__model', c.model);
      media.appendChild(model);

      const body = el('span', 'char-card__body');
      body.appendChild(el('strong', 'char-card__name', c.name));
      body.appendChild(el('span', 'char-card__nick', c.nickname));
      body.appendChild(el('span', 'char-card__tagline', c.tagline));
      const tags = el('span', 'char-card__tags');
      (c.chips || c.tags || []).slice(0, 3).forEach((t) => tags.appendChild(el('span', 'tag', t)));
      body.appendChild(tags);

      btn.appendChild(media);
      btn.appendChild(body);
      btn.addEventListener('click', () => openDetail(c.id));
      card.appendChild(btn);
      charGrid.appendChild(card);
    });
  }

  /* ---------- 热梗 ---------- */
  const memeGroups = $('#memeGroups');

  function renderMemes() {
    if (!memeGroups) return;
    memeGroups.textContent = '';
    CHARACTERS.filter((c) => c.memes && c.memes.length).forEach((c) => {
      const group = el('section', 'meme-group');
      group.style.setProperty('--tint', c.tint || '#4A6FA5');

      const head = el('header', 'meme-group__head');
      const avatar = el('img');
      avatar.src = c.avatar;
      avatar.alt = '';
      avatar.loading = 'lazy';
      head.appendChild(avatar);

      const title = el('h3');
      title.appendChild(document.createTextNode(c.name + ' '));
      title.appendChild(el('small', null, c.model));
      head.appendChild(title);

      const more = el('button', 'meme-group__more', '看设定');
      more.type = 'button';
      more.addEventListener('click', () => openDetail(c.id));
      head.appendChild(more);

      const grid = el('div', 'meme-group__grid');
      c.memes.forEach((m) => {
        const card = el('article', 'meme-card');
        card.appendChild(el('h4', 'meme-card__title', m.title));
        card.appendChild(el('p', 'meme-card__text', m.text));
        if (m.url) {
          const a = el('a', 'meme-card__source', `来源：${m.source || '原文'}`);
          a.href = m.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          card.appendChild(a);
        } else if (m.source) {
          card.appendChild(el('span', 'meme-card__source', `来源：${m.source}`));
        }
        grid.appendChild(card);
      });

      group.appendChild(head);
      group.appendChild(grid);
      memeGroups.appendChild(group);
    });
  }

  /* ---------- 台词 ---------- */
  const quoteTabs = $('#quoteTabs');
  const quotePanel = $('#quotePanel');
  const quoteState = { id: CHARACTERS[0].id, index: 0 };

  function renderQuoteTabs() {
    if (!quoteTabs) return;
    quoteTabs.textContent = '';
    CHARACTERS.forEach((c) => {
      const tab = el('button', 'quote-tab');
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(c.id === quoteState.id));
      tab.style.setProperty('--tint', c.tint || '#4A6FA5');
      const img = el('img');
      img.src = c.avatar;
      img.alt = '';
      img.loading = 'lazy';
      tab.appendChild(img);
      tab.appendChild(el('span', null, c.name));
      tab.addEventListener('click', () => {
        quoteState.id = c.id;
        quoteState.index = 0;
        renderQuoteTabs();
        renderQuotePanel();
      });
      quoteTabs.appendChild(tab);
    });
  }

  function renderQuotePanel() {
    if (!quotePanel) return;
    const c = BY_ID.get(quoteState.id);
    if (!c || !c.quotes || !c.quotes.length) {
      quotePanel.textContent = '这个角色暂时没有台词示例。';
      return;
    }
    const total = c.quotes.length;
    const q = c.quotes[quoteState.index % total];
    quotePanel.style.setProperty('--tint', c.tint || '#4A6FA5');
    quotePanel.textContent = '';

    quotePanel.appendChild(el('p', 'quote-panel__mark', '“'));
    quotePanel.appendChild(el('p', 'quote-panel__text', q.text));

    const meta = el('div', 'quote-panel__meta');
    meta.appendChild(el('span', 'quote-panel__who', `${c.name} · ${c.nickname}`));
    meta.appendChild(el('span', null, q.scene));
    quotePanel.appendChild(meta);

    const nav = el('div', 'quote-panel__nav');
    const prev = el('button', 'btn btn--ghost btn--small', '上一句');
    prev.type = 'button';
    prev.addEventListener('click', () => {
      quoteState.index = (quoteState.index - 1 + total) % total;
      renderQuotePanel();
    });
    const next = el('button', 'btn btn--ghost btn--small', '下一句');
    next.type = 'button';
    next.addEventListener('click', () => {
      quoteState.index = (quoteState.index + 1) % total;
      renderQuotePanel();
    });
    nav.appendChild(prev);
    nav.appendChild(next);
    nav.appendChild(el('span', 'quote-panel__count', `${quoteState.index + 1} / ${total}`));
    quotePanel.appendChild(nav);
  }

  /* ---------- 画廊 ---------- */
  const galleryArt = $('#galleryArt');
  const gallerySheets = $('#gallerySheets');
  const lightbox = $('#lightbox');
  const lightboxImg = $('#lightboxImg');
  const lightboxCap = $('#lightboxCap');

  function openLightbox(src, caption, alt) {
    if (!lightbox) return;
    lightboxImg.src = src;
    lightboxImg.alt = alt || caption || '';
    lightboxCap.textContent = caption || '';
    if (typeof lightbox.showModal === 'function') lightbox.showModal();
  }

  function buildGalleryItem(item) {
    const card = el('figure', 'gallery-item');
    const btn = el('button', 'gallery-item__btn');
    btn.type = 'button';
    btn.setAttribute('aria-label', `放大查看：${item.title}`);
    const media = el('span', 'gallery-item__media');
    const img = el('img');
    img.src = item.src;
    img.alt = item.alt || item.title;
    img.loading = 'lazy';
    img.addEventListener('error', () => card.remove());
    media.appendChild(img);
    btn.appendChild(media);
    const cap = el('figcaption', 'gallery-item__cap');
    cap.appendChild(el('strong', null, item.title));
    cap.appendChild(el('span', null, item.who || ''));
    btn.appendChild(cap);
    btn.addEventListener('click', () => openLightbox(item.src, `${item.title} · ${item.who || ''}`, item.alt));
    card.appendChild(btn);
    return card;
  }

  function renderGallery() {
    if (galleryArt) {
      galleryArt.textContent = '';
      GALLERY_ART.forEach((item) => galleryArt.appendChild(buildGalleryItem(item)));
    }
    if (gallerySheets) {
      gallerySheets.textContent = '';
      CHARACTERS.forEach((c) => {
        gallerySheets.appendChild(
          buildGalleryItem({
            src: c.sheet,
            title: `${c.name} 设定稿`,
            who: c.model,
            alt: `${c.name} 的三视图与细节设定稿`,
          }),
        );
      });
    }
  }

  if (lightbox) {
    lightbox.addEventListener('click', (e) => {
      if (e.target === lightbox) lightbox.close();
    });
  }

  /* ---------- 角色详情 ---------- */
  const detailDialog = $('#detailDialog');
  const detailBody = $('#detailBody');
  const detailClose = $('#detailClose');

  function openDetail(id) {
    const c = BY_ID.get(id);
    if (!c || !detailDialog || !detailBody) return;
    detailBody.textContent = '';
    detailDialog.style.setProperty('--tint', c.tint || '#4A6FA5');

    const media = el('div', 'dialog__media');
    const cover = el('img');
    cover.src = c.cover;
    cover.alt = `${c.name} 立绘`;
    media.appendChild(cover);

    const body = el('div', 'dialog__body');

    const head = el('div', 'detail__head');
    const avatar = el('img', 'detail__avatar');
    avatar.src = c.avatar;
    avatar.alt = '';
    head.appendChild(avatar);
    const names = el('div');
    const nameEl = el('h3', 'detail__name', c.name);
    nameEl.id = 'detailTitle';
    names.appendChild(nameEl);
    names.appendChild(el('p', 'detail__nick', `${c.nickname} · ${c.model}`));
    head.appendChild(names);
    body.appendChild(head);

    body.appendChild(el('p', 'detail__summary', c.summary));

    if (c.chips && c.chips.length) {
      const chips = el('div', 'char-card__tags');
      c.chips.forEach((t) => chips.appendChild(el('span', 'tag', t)));
      body.appendChild(chips);
    }

    if (c.memes && c.memes.length) {
      const sec = el('section', 'detail__section');
      sec.appendChild(el('h4', null, '社区热梗'));
      const list = el('ul', 'detail__memes');
      c.memes.forEach((m) => {
        const li = el('li');
        li.appendChild(el('strong', null, m.title));
        li.appendChild(el('span', null, m.text));
        if (m.url) {
          const a = el('a', null, `来源：${m.source || '原文'}`);
          a.href = m.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          li.appendChild(a);
        }
        list.appendChild(li);
      });
      sec.appendChild(list);
      body.appendChild(sec);
    }

    if (c.traitsDetail && c.traitsDetail.length) {
      const sec = el('section', 'detail__section');
      sec.appendChild(el('h4', null, '性格'));
      const list = el('ul', 'detail__traits');
      c.traitsDetail.forEach((t) => {
        const li = el('li');
        li.appendChild(el('strong', null, t.title));
        li.appendChild(el('span', null, t.text));
        list.appendChild(li);
      });
      sec.appendChild(list);
      body.appendChild(sec);
    }

    if (c.quotes && c.quotes.length) {
      const sec = el('section', 'detail__section');
      sec.appendChild(el('h4', null, '台词示例'));
      const list = el('ul', 'detail__quotes');
      c.quotes.forEach((q) => {
        const li = el('li');
        li.appendChild(el('p', null, q.text));
        li.appendChild(el('span', null, q.scene));
        list.appendChild(li);
      });
      sec.appendChild(list);
      body.appendChild(sec);
    }

    if (c.sheet) {
      const sec = el('section', 'detail__section');
      sec.appendChild(el('h4', null, '设定稿'));
      const btn = el('button', 'detail__sheet');
      btn.type = 'button';
      btn.setAttribute('aria-label', `放大查看 ${c.name} 的设定稿`);
      const img = el('img');
      img.src = c.sheet;
      img.alt = `${c.name} 的三视图与细节设定稿`;
      img.loading = 'lazy';
      btn.appendChild(img);
      btn.addEventListener('click', () => openLightbox(c.sheet, `${c.name} 设定稿`, `${c.name} 的三视图与细节设定稿`));
      sec.appendChild(btn);
      body.appendChild(sec);
    }

    if ((c.credits && c.credits.length) || c.license) {
      const sec = el('section', 'detail__section');
      sec.appendChild(el('h4', null, '素材来源与许可'));
      const list = el('ul', 'detail__credits');
      (c.credits || []).forEach((line) => {
        const li = el('li');
        const urlMatch = line.match(/https?:\/\/\S+/);
        if (urlMatch) {
          const before = line.slice(0, urlMatch.index);
          if (before.trim()) li.appendChild(document.createTextNode(before));
          const a = el('a', null, urlMatch[0]);
          a.href = urlMatch[0];
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          li.appendChild(a);
          const after = line.slice(urlMatch.index + urlMatch[0].length);
          if (after.trim()) li.appendChild(document.createTextNode(after));
        } else {
          li.textContent = line;
        }
        list.appendChild(li);
      });
      if (c.license) list.appendChild(el('li', null, `许可：${c.license}`));
      sec.appendChild(list);
      body.appendChild(sec);
    }

    detailBody.appendChild(media);
    detailBody.appendChild(body);

    if (typeof detailDialog.showModal === 'function') {
      detailDialog.showModal();
      if (detailClose) detailClose.focus();
    }
  }

  if (detailDialog) {
    detailDialog.addEventListener('click', (e) => {
      if (e.target === detailDialog) detailDialog.close();
    });
    detailDialog.addEventListener('close', () => {
      document.body.classList.remove('modal-open');
    });
    detailDialog.addEventListener('cancel', () => {
      document.body.classList.remove('modal-open');
    });
  }
  if (detailClose && detailDialog) {
    detailClose.addEventListener('click', () => detailDialog.close());
  }

  /* ---------- 初始化 ---------- */
  renderFilters();
  renderCharacters();
  renderMemes();
  renderQuoteTabs();
  renderQuotePanel();
  renderGallery();
})();
