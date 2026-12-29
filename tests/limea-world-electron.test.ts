import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { computerFrame } from '../src/shared/games/limea-world/computer.ts';
import { supportedPacks } from '../src/shared/games/limea-world/pack-versions.ts';
import { staff as worldStaff, type WorldView } from '../src/shared/games/limea-world/world.ts';
import { DESKTOP_IPC } from '../src/shared/protocol/desktop-ipc.ts';
import { resolveAccentPalette } from '../src/ui/default/theme/accent-color.ts';

declare const window: Window & { limea: DesktopApi };

async function checkDesktop(page: Page) {
  const desk = page.locator('[data-net=desktop]');
  await desk.waitFor();
  assert.equal(await page.locator('.wn-taskbar').count(), 0);
  assert.ok(
    await desk.locator('.wn-coast').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top <= 1 && r.left <= 1 && r.bottom >= innerHeight - 1 && r.right >= innerWidth - 1;
    }),
  );
  assert.equal(await desk.locator('[data-site]').count(), 0);
  const icons = await desk.locator('.wn-icons button img').evaluateAll(async (items) => {
    const images = items as HTMLImageElement[];
    await Promise.all(images.map((image) => image.decode()));
    return new Set(images.filter((image) => image.clientWidth > 0).map((image) => image.currentSrc))
      .size;
  });
  assert.equal(icons, 4);
  const buttons = desk.locator('.wn-icons button, .wn-titlebar .app-window-control');
  assert.equal(await buttons.count(), 4 + 3);
  for (const button of await buttons.all()) await button.click({ trial: true });
  await page.mouse.move(0, 0);
  return desk;
}

async function importAsset(net: Page) {
  await net.locator('[data-app=assets]').click();
  const library = net.locator('[data-net=assets]');
  await library.locator('[data-asset-source=mine]').click();
  await library.locator('[data-asset-action=upload]:enabled').waitFor();
  const upload = library.locator('input[data-asset-upload]');
  const png = await readFile(resolve('resources/icon.png'));
  await upload.setInputFiles([
    { name: 'valid.png', mimeType: 'image/png', buffer: png },
    {
      name: 'broken.png',
      mimeType: 'image/png',
      buffer: png.subarray(0, 12),
    },
  ]);
  await library.locator('[data-asset-error]').waitFor();
  assert.equal(await library.locator('[data-asset-source=mine] small').innerText(), '0');
  await upload.setInputFiles(resolve('resources/icon.png'));
  const imported = library.locator('[data-asset-item]').filter({ hasText: 'icon' });
  await imported.waitFor();
  await imported.locator('img[src]').evaluate((img: HTMLImageElement) => img.decode());
  assert.equal(await library.locator('[data-asset-error]').count(), 0);
  const id = await imported.getAttribute('data-asset-item');
  assert.ok(id);
  await library.locator('[data-asset-action=desktop]').click();
  return id;
}

async function openEdge(page: Page) {
  await page.locator('[data-net=desktop] [data-app=edge]').click();
  const home = page.locator('[data-net=edge]');
  await home.waitFor();
  assert.deepEqual(
    await home
      .locator('[data-site]')
      .evaluateAll((links) => links.map((link) => link.getAttribute('data-site'))),
    ['video', 'forum', 'shorts', 'notes', 'question'],
  );
  assert.ok(
    await home.locator('.wn-links').evaluate((links) => {
      const row = links.getBoundingClientRect();
      const container = links.parentElement!.getBoundingClientRect();
      return (
        Math.abs(row.left + row.right - container.left - container.right) < 2 &&
        new Set([...links.children].map((el) => el.getBoundingClientRect().top)).size === 1
      );
    }),
  );
  assert.doesNotMatch(await home.innerText(), /谷鸽|Guge|OpenAY|AnthroPeak|英维达/i);
  assert.equal(await page.locator('[data-browser=address]').inputValue(), 'edge.world');
  return home;
}

async function checkVideoAd(ad: Locator, slot: string) {
  assert.equal(await ad.getAttribute('data-ad-slot'), slot);
  assert.ok(await ad.isVisible());
  assert.match(await ad.innerText(), /广告|\bAd\b/i);
  assert.ok(
    await ad.evaluate(
      (el) => !el.closest('a, button, [data-entry], .bv-card') && !el.querySelector('a, button'),
    ),
  );
  await ad.locator('img').evaluate((img: HTMLImageElement) => img.decode());
}

async function openVideo(page: Page) {
  await page.locator('[data-net=edge] [data-site=video]').click();
  const video = page.locator('[data-website=video]');
  await video.locator('[data-entry=live-1]').waitFor();
  const feed = video.locator('.bv-grid > :is([data-entry], [data-ad-slot])');
  await checkVideoAd(feed.nth(3), 'home-feed');
  assert.equal(await video.locator('[data-ad-slot]').count(), 1);
  const { ids, covers, visible } = await video.evaluate(async (el) => {
    const images = [...el.querySelectorAll<HTMLImageElement>('.bv-cover img')];
    await Promise.all(images.map((image) => image.decode()));
    const visible = images.some((image) => {
      const box = image.getBoundingClientRect();
      return box.width > 0 && box.top < innerHeight && box.bottom > 0;
    });
    // 轮播首图也占一个推荐位。本局动态可以共用封面，预设投稿应各有一张。
    const presets = [...el.querySelectorAll<HTMLElement>('[data-entry^=guide-]')];
    return {
      ids: presets.map((entry) => entry.dataset.entry),
      covers: presets.map(
        (entry) => entry.querySelector<HTMLImageElement>('.bv-cover img')!.currentSrc,
      ),
      visible,
    };
  });
  assert.ok(visible);
  assert.ok(ids.length >= 45);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(covers).size, ids.length);
  assert.ok(
    await page.locator('.wn-surface').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  return video;
}

async function checkVideoChannels(video: Locator) {
  const cards = video.locator('[data-entry]');
  for (const [channel, minimum] of Object.entries({
    drama: 4,
    tutorial: 8,
    digital: 4,
    satire: 4,
    fandom: 1,
  })) {
    await video.locator(`[data-topic=${channel}]`).click();
    await video.locator(`[data-topic=${channel}][aria-pressed=true]`).waitFor();
    assert.equal(await video.locator('[data-ad-slot]').count(), 0);
    assert.ok((await cards.count()) >= minimum, channel);
    assert.equal(await video.locator(`[data-entry]:not([data-category=${channel}])`).count(), 0);
  }
  assert.match((await cards.allInnerTexts()).join(' '), /Claude × DeepSeek/);

  const search = video.locator('.wn-search input');
  await search.fill('AI公寓');
  await search.press('Enter');
  await video.locator('[data-entry=guide-210]').waitFor();
  assert.equal(await video.locator('[data-ad-slot]').count(), 0);
  const episodes = ['guide-210', 'guide-211', 'guide-212', 'guide-213'];
  const ids = await cards.evaluateAll((items) => items.map((el) => el.getAttribute('data-entry')));
  assert.deepEqual(ids.slice(0, 4), episodes);
  await video.locator('[data-entry=guide-210]').click();
  const related = video.locator('[data-article=guide-210] [data-related] [data-entry]');
  await related.first().waitFor();
  assert.deepEqual(
    await related.evaluateAll((items) =>
      items.slice(0, 3).map((el) => el.getAttribute('data-entry')),
    ),
    episodes.slice(1),
  );
  const sidebar = video.locator('[data-related] > :is([data-entry], [data-ad-slot])');
  await checkVideoAd(sidebar.nth(1), 'detail-related');
  const banner = video.locator('article > p + [data-ad-slot]');
  await checkVideoAd(banner, 'detail-banner');
  assert.ok(await banner.evaluate((el) => el.nextElementSibling?.hasAttribute('data-discussion')));
  // 横幅加载失败只收起这一处，保留相关推荐及其广告。
  await banner.locator('img').dispatchEvent('error');
  await video.locator('[data-ad-slot=detail-banner]').waitFor({ state: 'detached' });
  assert.ok(await video.locator('[data-ad-slot=detail-related]').isVisible());
  assert.equal(await related.first().getAttribute('data-entry'), episodes[1]);
  await video.locator('[data-video-home]').click();
  await video.locator('[data-carousel=next]').waitFor();
}

async function checkDiscussion(page: Page) {
  const feature = page.locator('[data-article=guide-100]');
  const danmaku = feature.locator('[data-danmaku]');
  const lines = feature.locator('[data-comment]:visible');
  assert.equal(await danmaku.getAttribute('aria-pressed'), 'true');
  assert.equal(await lines.count(), 3);
  const discussion = feature.locator('[data-discussion]');
  const posts = discussion.locator('[data-thread]');
  assert.ok((await posts.count()) > 1);
  for (const text of await lines.allInnerTexts())
    assert.ok(!(await discussion.innerText()).includes(text));
  await danmaku.click();
  assert.equal(await lines.count(), 0);
  assert.ok(await discussion.isVisible());
  await danmaku.click();
  assert.equal(await lines.count(), 3);
  await danmaku.click();

  const pinned = posts.first();
  assert.equal(await pinned.getAttribute('data-pinned'), 'true');
  assert.ok((await pinned.innerText()).includes('鲸落放映厅'));
  const replies = pinned.locator('[data-reply]');
  assert.equal(await replies.count(), 1);
  await pinned.locator('button').click();
  assert.ok((await replies.count()) > 1);
  const hottest = await posts.nth(1).getAttribute('data-thread');
  await discussion.locator('[data-sort=recent]').click();
  assert.equal(await pinned.getAttribute('data-pinned'), 'true');
  assert.notEqual(await posts.nth(1).getAttribute('data-thread'), hottest);
  assert.ok((await replies.count()) > 1);
  await pinned.locator('button').click();
  assert.equal(await replies.count(), 1);
  await discussion.locator('[data-sort=top]').click();
  assert.equal(await posts.nth(1).getAttribute('data-thread'), hottest);
}

async function checkForum(page: Page, surveyOnForum: boolean) {
  const forum = page.locator('[data-website=forum]');
  const seeds = forum.locator('.wn-posts [data-entry^=guide-]');
  const live = forum.locator('.wn-posts [data-entry^=live-]');
  const ids = await seeds.evaluateAll((items) => items.map((el) => el.getAttribute('data-entry')));
  assert.ok(ids.length >= 36);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('guide-5') && ids.includes('guide-6'));
  assert.ok((await forum.locator('[data-rank]').count()) > 0);
  assert.equal(await forum.locator('[data-ad-slot=forum-sidebar]').count(), 1);
  assert.ok(
    await page.locator('.wn-surface').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    '贴吧侧栏与帖子应完整容纳在电脑窗口中',
  );
  assert.equal(await forum.locator('[data-entry]:is([data-rank], [data-ad-slot])').count(), 0);

  const trip = forum.locator('[data-entry=guide-340]');
  await trip.scrollIntoViewIfNeeded();
  const photos = await trip.evaluate(async (el) => {
    const images = [...el.querySelectorAll('img')];
    await Promise.all(images.map((img) => img.decode()));
    return images.map((img) => img.currentSrc);
  });
  assert.equal(new Set(photos).size, 3);
  await trip.click();
  const thread = forum.locator('[data-article=guide-340]');
  const second = thread.locator('[data-floor="2"]');
  assert.equal(await second.locator('[data-reply]').count(), 0);
  await second.locator('[data-toggle-replies]').click();
  assert.ok((await second.locator('[data-reply]').count()) > 0);
  const floorNumbers = () =>
    thread
      .locator('[data-floor]')
      .evaluateAll((items) => items.map((el) => el.getAttribute('data-floor')));
  const original = await floorNumbers();
  await thread.locator('[data-reverse]').click();
  assert.deepEqual(await floorNumbers(), original.reverse());
  await thread.locator('[data-only-owner]').click();
  assert.ok((await thread.locator('[data-floor][data-owner=true]').count()) > 0);
  assert.equal(await thread.locator('[data-floor][data-owner=false]').count(), 0);

  const search = forum.locator('.wn-search input');
  await search.fill('汽水分镜');
  await search.press('Enter');
  await forum.locator('[data-entry=guide-321]').waitFor();
  assert.equal(await seeds.count(), 1);
  await seeds.first().click();
  const attached = forum.locator('[data-article=guide-321] [data-video-link=guide-220]');
  await attached.click();
  await page.locator('[data-website=video] [data-article=guide-220]').waitFor();
  await page.locator('[data-browser=back]').click();
  await attached.waitFor();

  await forum.locator('[data-topic=all]').click();
  await forum.locator('[data-topic=live]').click();
  assert.equal(await seeds.count(), 0);
  assert.equal(await live.count(), surveyOnForum ? 2 : 1);
  assert.equal(await live.filter({ hasText: '毕业季调研' }).count(), Number(surveyOnForum));
  await forum.locator('[data-topic=photo]').click();
  assert.equal(await live.count(), surveyOnForum ? 2 : 1);
  assert.ok((await seeds.count()) >= 4);
}

async function checkSocialSites(page: Page, shot: (name: string, page: Page) => Promise<void>) {
  const address = page.locator('[data-browser=address]');
  const visit = async (url: string) => {
    await address.fill(url);
    await address.press('Enter');
  };
  const back = () => page.locator('[data-browser=back]').click();
  for (const [site, alias, host, seed, topic, term] of [
    ['shorts', '抖音', 'douying', 'guide-500', 'pets', 'DeepSeek'],
    ['notes', '小红书', 'xiaohongshu', 'guide-600', 'food', '樱桃红'],
    ['question', '知乎', 'zhihu', 'guide-400', 'work', '老吴'],
  ] as const) {
    await visit(alias);
    const root = page.locator('[data-website=' + site + ']');
    const entry = root.locator('[data-entry=' + seed + ']').first();
    await entry.waitFor();
    assert.equal(await address.inputValue(), host + '.world');
    const ids = await root
      .locator('[data-entry^=guide-]')
      .evaluateAll((items) => items.map((el) => el.getAttribute('data-entry')));
    assert.ok(new Set(ids).size >= 16, site);
    const ads = root.locator('[data-ad-slot]');
    assert.ok((await ads.count()) > 0);
    for (const ad of await ads.all()) {
      assert.match(await ad.innerText(), /广告|\bAd\b/i);
      assert.ok(await ad.getAttribute('data-product'));
      assert.ok(
        await ad.evaluate(
          (el) => !el.closest('[data-entry], button, a') && !el.querySelector('button, a'),
        ),
      );
    }
    await shot(site, page);
    await root
      .locator('[data-topic=' + topic + ']')
      .first()
      .click();
    const n = await root.locator('[data-entry^=guide-]').count();
    assert.ok(n > 0 && n < ids.length);
    await back();
    const search = root.locator('.wn-search input');
    await search.fill('没有对外发布的聊天草稿');
    await search.press('Enter');
    assert.equal(await root.locator('[data-entry], [data-ad-slot]').count(), 0);
    await search.fill(term);
    await search.press('Enter');
    await entry.waitFor();
    assert.equal(await ads.count(), 0);
    const url = await address.inputValue();
    await entry.click();
    const article = root.locator('[data-article=' + seed + ']');
    await article.waitFor();
    assert.equal(await address.inputValue(), host + '.world/post/' + seed);
    await shot(site + '-detail', page);
    const reaction = article
      .locator('[data-short-like], [data-note-like], [data-zhi-vote]')
      .first();
    assert.equal(await reaction.getAttribute('aria-pressed'), 'false');
    await reaction.click();
    assert.equal(await reaction.getAttribute('aria-pressed'), 'true');
    if (site === 'shorts') {
      assert.ok((await root.locator('[data-short-comment]').count()) >= 2);
      await article.locator('[data-short-step=next]').click();
      await article.waitFor({ state: 'detached' });
      await back();
      assert.equal(await reaction.getAttribute('aria-pressed'), 'true');
    } else if (site === 'notes') {
      assert.ok((await root.locator('[data-note-comment]').count()) >= 2);
      const photo = article.locator('.xs-album img');
      const first = await photo.getAttribute('src');
      await root.locator('[data-note-next]').click();
      assert.notEqual(await photo.getAttribute('src'), first);
    } else {
      assert.ok((await root.locator('[data-answer]').count()) >= 2);
      await article.locator('[data-zhi-comments]').first().click();
      await article.locator('[data-zhi-replies]').first().waitFor();
      await article.locator('.zhi-down').first().click();
      assert.equal(await reaction.getAttribute('aria-pressed'), 'false');
    }
    await back();
    await entry.waitFor();
    assert.equal(await address.inputValue(), url);
    assert.equal(await search.inputValue(), term);
  }
  for (const [host, id] of [
    ['zhihu', 7],
    ['zhihu', 8],
    ['douying', 9],
    ['douying', 10],
  ] as const) {
    await visit(host + '.world/post/guide-' + id);
    await page.locator('[data-article=guide-' + id + ']').waitFor();
  }
  for (const query of [
    'openay.world/post/guide-11',
    'anthropeak.world',
    'nvidya.world/post/guide-16',
    '用对话整理用户反馈',
    '怎样让长文档里的信息更好找',
    '小型工作室的渲染工作流',
  ]) {
    await visit(query);
    await page.locator('[data-net=edge] .wn-home[data-results=true]').waitFor();
    assert.equal(await page.locator('.wn-home .wn-search input').inputValue(), query);
    assert.equal(await page.locator('.wn-site-hit, [data-entry], [data-article]').count(), 0);
  }
  await visit('edge.world/channel/overview');
  await page.locator('.wn-metrics').waitFor();
  await visit('老吴 Ｇｅｍｉｎｉ');
  const results = page.locator('.wn-home .wn-results');
  const question = results.locator('[data-entry=guide-400]');
  await question.waitFor();
  assert.deepEqual(await question.locator('b mark').allTextContents(), ['Gemini', '老吴']);
  await shot('search', page);
  await results.locator('[data-source=question]').click();
  await page.locator('[data-website=question] [data-entry=guide-400]').waitFor();
  await back();
  await question.waitFor();
  await visit('知乎 哪一扇');
  await question.locator('p mark').waitFor();
  assert.match(await question.locator('small').innerText(), /团团今天剪片吗/);
  assert.equal(await question.locator('p mark').innerText(), '哪一扇');
  await visit('抖音 曲奇');
  await results.locator('[data-entry=guide-500]').waitFor();
  assert.equal(await results.locator('[data-entry]').count(), 1);
  await visit('edge.world/search?q=DeepSeek');
  await page.locator('[data-source=shorts]').click();
  await page.locator('[data-website=shorts] [data-entry=guide-500]').first().waitFor();
  await back();
  await page.locator('[data-net=edge] [data-entry=guide-500]').click();
  await page.locator('[data-website=shorts] [data-article=guide-500]').waitFor();
  const like = page.locator('[data-short-like]');
  assert.equal(await like.getAttribute('aria-pressed'), 'true');
  await like.click();
  assert.equal(await like.getAttribute('aria-pressed'), 'false');
  await page.locator('[data-browser=close]').click();
  await openEdge(page);
  await visit('能否直接说事');
  await page.locator('[data-net=edge] [data-entry=guide-606]').click();
  await page.locator('[data-article=guide-606]').waitFor();
  await visit('xiaohongshu.world/post/guide-600');
  assert.equal(
    await page.locator('[data-article=guide-600] [data-note-like]').getAttribute('aria-pressed'),
    'false',
  );
  assert.equal(page.url(), 'about:blank');
}

async function identifyPack(file: string) {
  const { size } = await stat(file);
  const pack = supportedPacks.find((entry) => entry.bytes === size);
  assert.ok(pack);
  return pack;
}

async function checkWorldSites(
  page: Page,
  nativeWindow: Awaited<ReturnType<ElectronApplication['browserWindow']>>,
  shot: (name: string, page: Page) => Promise<void>,
) {
  const address = page.locator('[data-browser=address]');
  async function visit(url: string) {
    await address.fill(url);
    await address.press('Enter');
  }
  await page.locator('[data-browser=home]').click();
  await page.locator('[data-directory]').click();
  const directory = page.locator('.wn-directory [data-host]');
  await directory.first().waitFor();
  assert.ok((await directory.count()) >= 44);
  await shot('world-directory', page);
  const sites = await directory.evaluateAll((buttons) =>
    buttons.map((button) => ({
      name: button.querySelector('b')!.textContent!,
      host: button.getAttribute('data-host')!,
    })),
  );

  const pack = await identifyPack(process.env.LIMEA_WORLD_PACK!);
  assert.equal(sites.length, pack.sites);
  if (sites.some((site) => site.host === 'aidorms.world')) {
    const apartment = page.frameLocator('iframe[data-host="aidorms.world"]');
    await visit('AI');
    const hit = page.locator('[data-engine=tantivy] .wn-card[data-host="aidorms.world"]');
    await hit.waitFor();

    const preview = page.locator('.wn-feature img');
    await preview.evaluate((img: HTMLImageElement) => img.decode());
    await page.mouse.move(3, 3);
    await shot('edge-ai', page);
    const original = await nativeWindow.evaluate((win) => win.getContentSize() as [number, number]);
    try {
      for (const width of [2240, 852]) {
        const actual = await nativeWindow.evaluate((win, w) => {
          win.setContentSize(w, w > 1500 ? 1100 : 640);
          return win.getContentSize()[0] as number;
        }, width);
        await page.waitForFunction((w) => Math.abs(innerWidth - w) < 2, actual);
        const surface = page.locator('.wn-surface');
        assert.ok(
          await surface.evaluate(
            (el) =>
              el.querySelector('.wn-wordmark')!.getBoundingClientRect().right + 10 <
              el.querySelector('.wn-search')!.getBoundingClientRect().left,
          ),
        );
        assert.ok(await surface.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        assert.equal(
          await preview.isVisible(),
          (await surface.evaluate((el) => el.clientWidth)) > 980,
        );
        await surface.evaluate((el) => {
          el.scrollTop = 380;
        });
        const header = page.locator('.wn-query-header');
        assert.ok(
          await header.evaluate(
            (el) =>
              Math.abs(
                el.getBoundingClientRect().top -
                  el.closest('.wn-surface')!.getBoundingClientRect().top,
              ) < 2,
          ),
        );
        await surface.evaluate((el) => {
          el.scrollTop = 0;
        });
        await shot(width > 1500 ? 'edge-ai-wide' : 'edge-ai-small', page);
      }
    } finally {
      await nativeWindow.evaluate((win, [w, h]) => win.setContentSize(w, h), original);
    }
    await page.locator('[data-source=edge]').click();
    await page.locator('[data-source=edge][aria-pressed=true]').waitFor();
    assert.equal(await page.locator('.wn-card:not([data-host])').count(), 0);
    await page.locator('.wn-query-reset').click();
    assert.equal(await page.locator('.wn-search input').inputValue(), '');
    await page.locator('[data-browser=back]').click();
    await page.locator('.wn-feature').click();
    await apartment.locator('.reader h1').waitFor();

    await visit('屋顶电影院');
    await hit.click();
    await apartment.locator('.reader h1').waitFor();
    assert.equal(await apartment.locator('.reader h1').innerText(), '屋顶电影院');
    assert.equal(await address.inputValue(), 'aidorms.world/#/work/cinema');
    await apartment
      .locator('.reader .print img')
      .first()
      .evaluate((img: HTMLImageElement) => img.decode());
    await shot('apartment-cinema', page);
    await apartment.locator('a[href="#/residents"]').first().click();
    await apartment.locator('.rooms').waitFor();
    assert.equal(await apartment.locator('.room-face').count(), 9);
    await visit('aidorms.world/#/work/gpt-master');
    for (const mode of ['video', 'audio']) {
      if (mode === 'audio') await apartment.locator('.recording-modes button').last().click();
      const player = apartment.locator('.recording ' + mode);
      const duration = await player.evaluate(async (media: HTMLMediaElement) => {
        media.muted = true;
        await media.play();
        return media.duration;
      });
      assert.ok(duration > 0);
    }
    await visit('AI公寓');
    await hit.click();
    await apartment.locator('.brand').waitFor();
    assert.equal(await apartment.locator('.recording').count(), 0);
    await shot('apartment-home', page);
  }
  for (const site of sites) {
    await visit(site.name);
    const first = page.locator('[data-engine=tantivy] .wn-card').first();
    await first.waitFor();
    assert.equal(await first.getAttribute('data-host'), site.host, site.name);
    await first.click();
    const local = page.frameLocator('iframe[data-host="' + site.host + '"]');
    await local.locator(site.host === 'aidorms.world' ? '.brand' : 'body').waitFor();
    assert.equal(await address.inputValue(), site.host);
    assert.ok((await local.locator('body').innerText()).trim().length > 0);
  }
  if (pack.version >= 3) {
    await visit('毕业季 修图');
    await page.locator('[data-engine=tantivy] .wn-card[data-host="job.world"]').click();
    const jobs = page.frameLocator('iframe[data-host="job.world"]').locator('#extra-jobs');
    await jobs.waitFor();
    assert.match(await jobs.innerText(), /8–15 元\/张/);
  }
  await visit('连续第328个晴天');
  await page.locator('[data-engine=tantivy] button[data-host="morningpost.world"]').waitFor();
  await page.locator('[data-clear-interests]').click();
  await visit('澄湾');
  const top = page.locator('[data-engine=tantivy] .wn-card').first();
  const initial = await top.getAttribute('data-host');
  assert.notEqual(initial, 'zoo.world');
  await page.locator('button[data-host="zoo.world"]').click();
  await page.locator('iframe[data-host="zoo.world"]').waitFor();
  await page.locator('[data-browser=back]').click();
  assert.equal(await top.getAttribute('data-host'), 'zoo.world');
  await page.locator('[data-clear-interests]').click();
  assert.equal(await top.getAttribute('data-host'), initial);
  await visit('澄湾 地铁');
  const transit = page.locator('[data-engine=tantivy] button[data-host="tide.world"]');
  await transit.waitFor();
  await shot('world-search', page);
  await transit.click();
  const frame = page.frameLocator('iframe[data-host="tide.world"]');
  await frame.locator('#fare-from option').first().waitFor({ state: 'attached' });
  assert.equal(await address.inputValue(), 'tide.world');
  assert.equal(
    await frame
      .locator('body')
      .evaluate(
        () =>
          window.origin === 'null' &&
          !('limeaWorldComputer' in window) &&
          !('limea' in window) &&
          !('require' in window),
      ),
    true,
  );
  await shot('world-transit', page);
  const from = await frame.locator('#fare-from').inputValue();
  await frame.locator('#swap-stations').click();
  assert.equal(await frame.locator('#fare-to').inputValue(), from);
  await frame.locator('body').evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'document.body.dataset.illegal = "1"';
    document.body.append(script);
    window.parent.postMessage({ type: 'limea-world:navigate', host: 'outside.invalid' }, '*');
  });
  assert.equal(await frame.locator('body').getAttribute('data-illegal'), null);
  await frame.locator('a[data-host="beluga.world"]').first().click();
  await page.locator('iframe[data-host="beluga.world"]').waitFor();
  await page.locator('[data-browser=back]').click();
  await frame.locator('#fare-line option').first().waitFor({ state: 'attached' });
  await page.locator('[data-browser=back]').click();
  await transit.waitFor();
  await page.locator('[data-clear-interests]').click();
  assert.equal(await page.locator('[data-clear-interests]').count(), 0);
  await visit('AI娘 鲸鲸');
  await page.locator('button[data-host="ai-niang.world"]').click();
  await page
    .frameLocator('iframe[data-host="ai-niang.world"]')
    .locator('img[src^="data:image/"]')
    .first()
    .waitFor({ state: 'attached' });
  await visit('library.world');
  await page.locator('iframe[data-host="library.world"]').waitFor();
  assert.equal(page.url(), 'about:blank');
}

async function checkAddressRow(page: Page) {
  const address = page.locator('[data-browser=address]');
  assert.ok(
    await address.evaluate((el) => {
      const field = el.getBoundingClientRect();
      const y = field.top + field.height / 2;
      const controls = [...document.querySelectorAll('.wn-titlebar .app-window-control')];
      return (
        controls.length === 3 &&
        controls.every((button) => {
          const r = button.getBoundingClientRect();
          return field.right <= r.left && r.top <= y && y <= r.bottom;
        })
      );
    }),
  );
  return address;
}

async function assertOfficeSubpage(page: Page, name: string) {
  const panel = page.locator(`[data-section=${name}]`);
  await panel.locator('[data-action=office]').waitFor();
  assert.equal(await page.locator('.lw-page').count(), 1);
  assert.equal(await page.locator('.lw-scene').isVisible(), false);
  assert.equal(await page.locator('.lw-dock').count(), 0);
  // 留出底部回桌面的手势区，原来的操作栏空间应归还给正文。
  const gap = await panel.evaluate(
    (el) => el.closest('.lw')!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom,
  );
  assert.ok(gap >= 24 && gap <= 36, `${name} bottom gap: ${gap}px`);
  return panel;
}

async function assertMeetingSummary(chat: Locator, subject: string) {
  const summary = chat.locator('[data-meeting-summary]');
  assert.equal(await summary.count(), 1);
  assert.equal(await summary.locator('[data-meeting-subject]').textContent(), subject);
  const items = await summary.locator('li').allTextContents();
  assert.equal(items.length, 4);
  for (const member of [
    /助理|Assistant/,
    /产品策划|Product/,
    /制作主管|Producer/,
    /内容运营|Creator/,
  ])
    assert.equal(items.filter((text) => member.test(text)).length, 1, member.source);
}

async function checkChatRejection(page: Page, shot: (name: string) => Promise<void>) {
  const cash = page.locator('.lw-cash');
  const before = await cash.innerText();
  await page.locator('[data-tool=staff]').click();
  const staff = await assertOfficeSubpage(page, 'staff');
  await staff.locator('[data-room=growth]').click();
  const composer = staff.locator('textarea');
  await composer.fill('帮我写一份新提案');
  await composer.press('Enter');
  const card = staff.locator('[data-message=growth] [data-chat-proposal="4"]');
  await card.locator('[data-state=idea]').waitFor();
  const title = await card.locator('strong').innerText();
  assert.match(
    (await composer.getAttribute('placeholder')) ?? '',
    /这个不做了|Reject this proposal/,
  );

  const rejection = '这个方案不行，咱们不做了';
  await composer.fill(rejection);
  await composer.press('Enter');
  const receipt = staff.locator('[data-message=growth] [data-chat-rejection="4"]');
  await receipt.waitFor();
  assert.ok((await receipt.innerText()).includes(title));
  assert.match(await receipt.innerText(), /已驳回.*未扣款|Rejected.*No charge/);
  await card.locator('[data-state=rejected]').waitFor();
  await page.mouse.move(4, 4);
  await shot('chat-rejection');

  const draft = '下次可以试试哪些选题？';
  await composer.fill(draft);
  await receipt.click();
  const detail = page.locator('[data-project-detail="4"]');
  await detail.locator('[data-state=rejected]').waitFor();
  assert.equal(await detail.locator('h1').first().innerText(), title);
  assert.equal(await detail.locator('[data-action], progress').count(), 0);
  await page.keyboard.press('Escape');
  await receipt.waitFor();
  assert.ok(await receipt.evaluate((el) => el === document.activeElement));
  assert.equal(await composer.inputValue(), draft);

  await composer.fill(rejection);
  await composer.press('Enter');
  await staff.locator('[data-message=growth]').filter({ hasText: '不会重复处理' }).waitFor();
  assert.equal(await staff.locator('[data-chat-rejection]').count(), 1);
  assert.equal(await staff.locator('[data-chat-proposal]').count(), 1);
  await staff.locator('[data-action=office]').click();
  assert.equal(await cash.innerText(), before);
  assert.equal(await page.locator('[data-tool=ideas] i').innerText(), '1');
  assert.equal(await page.locator('[data-tool=projects] i').innerText(), '1');
}

async function checkChatPosts(
  page: Page,
  openComputer: (trigger: Locator) => Promise<Page>,
  shot: (name: string, target?: Page) => Promise<void>,
) {
  const cash = page.locator('.lw-cash');
  const before = await cash.innerText();
  await page.locator('[data-tool=staff]').click();
  const staff = await assertOfficeSubpage(page, 'staff');
  await staff.locator('[data-room=growth]').click();
  const composer = staff.locator('textarea');
  const receipts = staff.locator('[data-message=growth] [data-chat-post]');
  await composer.fill('列出 AI 娘配图');
  await composer.press('Enter');
  const assets = staff.locator('[data-chat-asset]');
  const deepseek = staff.locator('[data-chat-asset=deepseek]');
  await deepseek.waitFor();
  assert.deepEqual(
    await assets.evaluateAll((buttons) =>
      buttons.map((b) => b.getAttribute('data-chat-asset')).sort(),
    ),
    ['claude', 'deepseek', 'gemini', 'gpt', 'qwen'],
  );
  for (const asset of await assets.all()) {
    await asset.click({ trial: true });
    await asset.locator('img').evaluate((img: HTMLImageElement) => img.decode());
  }
  const selected = await deepseek
    .locator('img')
    .evaluate((img: HTMLImageElement) => img.currentSrc);
  await composer.fill('在论坛发帖：海边日记');
  await deepseek.click();
  assert.equal(await composer.inputValue(), '在论坛发帖：海边日记，配图 deepseek');
  assert.equal(await receipts.count(), 0);
  await shot('chat-assets');
  await composer.press('Enter');
  const first = receipts.first();
  await first.waitFor();
  assert.equal(await first.locator('strong').innerText(), '海边日记');
  assert.equal(await first.locator('img').evaluate((img: HTMLImageElement) => img.src), selected);
  const net = await openComputer(first);
  const diary = net.locator('[data-website=forum] [data-article^=live-] article');
  assert.equal(await diary.locator('h2').innerText(), '海边日记');
  assert.doesNotMatch(await diary.innerText(), /配图|deepseek/i);
  const photo = diary.locator('.tb-pictures img');
  await photo.evaluate((img: HTMLImageElement) => img.decode());
  assert.equal(await photo.evaluate((img: HTMLImageElement) => img.currentSrc), selected);
  await shot('post-asset', net);

  const posts = [
    ['video', 'blibili', '在B站发布一条视频', 'DeepSeek的海边办公日记', 'photo'],
    ['forum', 'baidu', '在贴吧发帖', '大家用什么工具写脚本', 'text'],
    ['shorts', 'douying', '在抖映发布短视频', 'Claude今天改完了吗', 'photo'],
    ['notes', 'xiaohongshu', '在小红薯发布笔记', '千问的江南茶馆', 'photo'],
    ['question', 'zhihu', '在知呼提问', '你如何搭建个人知识库', 'text'],
    ['notes', 'xiaohongshu', '在小红薯发布笔记', '夏日见面会', 'svg'],
  ] as const;
  for (const [i, [, , command, title, image]] of posts.entries()) {
    await composer.fill(command + '：' + title + (image === 'svg' ? '，配SVG海报' : ''));
    await composer.press('Enter');
    await receipts.nth(i + 1).waitFor();
    assert.equal(await receipts.count(), i + 2);
  }
  await shot('chat-posts');

  // 后续回执应复用已打开的电脑窗口，旧回执也必须指向各自的原帖。
  const address = net.locator('[data-browser=address]');
  const photos = new Set<string>();
  for (const [i, [site, host, , title, image]] of posts.entries()) {
    await receipts.nth(i + 1).click();
    const root = net.locator(`[data-website=${site}]`);
    const article = root.locator('[data-article^=live-]');
    await article.locator('article h2').filter({ hasText: title }).waitFor();
    const id = await article.getAttribute('data-article');
    assert.equal(await address.inputValue(), host + '.world/post/' + id);
    assert.match(await article.innerText(), /晨风网络/);
    const cover = article.locator(
      'article :is(.bv-screen img, .dy-art img, .xs-album img, .tb-pictures img, .zhi-photo)',
    );
    assert.equal(await cover.count(), image === 'text' ? 0 : 1, title);
    if (image !== 'text') {
      const src = await cover.evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        return img.clientWidth && img.clientHeight ? img.currentSrc : '';
      });
      assert.ok(src, title);
      if (image === 'svg') assert.match(src, /^data:image\/svg\+xml/);
      else photos.add(src);
    }
    await shot('post-' + (image === 'svg' ? 'svg' : site), net);

    await root.locator('[data-topic=own]').click();
    const entry = root.locator(`[data-entry=${id}]`);
    await entry.waitFor();
    assert.ok((await entry.innerText()).includes(title));
    const search = root.locator('.wn-search input');
    await search.fill(title);
    await search.press('Enter');
    await entry.waitFor();
    assert.equal(await root.locator('[data-entry^=live-]').count(), 1);
    await address.fill(title);
    await address.press('Enter');
    const result = net.locator(`[data-net=edge] [data-entry=${id}]`);
    await result.waitFor();
    assert.equal(await result.locator('.wn-thumb').count(), image === 'text' ? 0 : 1);
    await result.click();
    await article.waitFor();
  }
  assert.equal(photos.size, 3);
  assert.equal(net.url(), 'about:blank');
  await net.close();
  await staff.locator('[data-action=office]').click();
  assert.equal(await cash.innerText(), before);
  assert.ok(await page.locator('[data-day="3"]').isVisible());
}

async function checkChatAssets(
  page: Page,
  openComputer: (trigger: Locator) => Promise<Page>,
  shot: (name: string, target?: Page) => Promise<void>,
  importedId: string,
) {
  const source = (image: Locator) =>
    image.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      return img.naturalWidth && img.naturalHeight ? img.currentSrc : '';
    });
  const item = `[data-asset-item="${importedId}"]`;
  const gallery = await openComputer(page.locator('[data-tool=market]'));
  await gallery.locator('[data-app=assets]').click();
  const library = gallery.locator('[data-net=assets]');
  await library.locator('[data-asset-source=starter]').click();
  const pictures = library.locator('[data-asset-item]');
  await pictures.nth(10).waitFor();
  assert.equal(await pictures.count(), 11);
  await shot('asset-starter', gallery);
  await library.locator('[data-asset-search]').fill('DeepSeek');
  await pictures.filter({ hasText: 'DeepSeek' }).click();
  assert.equal(await pictures.count(), 1);
  const preview = library.locator('[data-asset-preview]');
  assert.ok(await source(preview.locator('img')));
  assert.equal(
    await library.locator('[data-asset-action=rename], [data-asset-action=trash]').count(),
    0,
  );
  await shot('asset-preview', gallery);
  await gallery.keyboard.press('Escape');
  await preview.waitFor({ state: 'hidden' });

  // 把刚才发布的 SVG 海报另存到个人图库，回到团队时仅附图，不自动发消息。
  await library.locator('[data-asset-source=generated]').click();
  await pictures.filter({ hasText: '夏日见面会' }).click();
  const generated = await source(preview.locator('img'));
  assert.match(generated, /^data:image\/svg\+xml/);
  await library.locator('[data-asset-action=save]').click();
  await library.locator('[data-asset-action=rename]').waitFor();
  const saved = await preview.getAttribute('data-asset-preview');
  assert.ok(saved && saved !== importedId);
  await Promise.all([
    gallery.waitForEvent('close'),
    library.locator('[data-asset-action=use]').click(),
  ]);
  const staff = await assertOfficeSubpage(page, 'staff');
  const attachment = staff.locator('[data-chat-attachment]');
  assert.equal(await source(attachment.locator('img')), generated);
  assert.equal(await staff.locator('[data-room=growth]').getAttribute('aria-pressed'), 'true');
  assert.equal(await staff.locator('[data-chat-post]').count(), 7);
  await staff.locator('[data-chat-remove-asset]').click();
  await attachment.waitFor({ state: 'hidden' });

  // 重启后用原编号找到上传图，重命名和换图都应保留当前私聊与草稿。
  await staff.locator('[data-room=assistant]').click();
  const title = '青柠女孩贴纸上新啦';
  const draft = '在小红薯发布笔记：' + title;
  const composer = staff.locator('textarea');
  await composer.fill(draft);
  const picker = await openComputer(staff.locator('[data-chat-pick-asset]'));
  await picker.locator('[data-asset-source=mine]').click();
  assert.equal(await source(picker.locator(`[data-asset-item="${saved}"] img`)), generated);
  await picker.locator(item).click();
  const uploaded = await source(picker.locator('[data-asset-preview] img[src]'));
  assert.ok(uploaded.startsWith('data:image/webp;base64,'));
  await picker.locator('[data-asset-action=rename]').click();
  const name = picker.locator('[data-asset-rename]');
  await name.fill('夏日见面会');
  await name.press('Enter');
  await picker.locator('[data-asset-error]').waitFor();
  const label = '晨风社团迎新贴纸';
  await name.fill(label);
  await name.press('Enter');
  await name.waitFor({ state: 'hidden' });
  await picker.locator('[data-asset-preview] h3').filter({ hasText: label }).waitFor();
  await shot('asset-library', picker);
  await Promise.all([
    picker.waitForEvent('close'),
    picker.locator('[data-asset-action=use]').click(),
  ]);
  assert.equal(await source(attachment.locator('img[src]')), uploaded);
  assert.equal(await staff.locator('[data-room=assistant]').getAttribute('aria-pressed'), 'true');
  assert.equal(await composer.inputValue(), draft);
  await staff.locator('[data-room=meeting]').click();
  assert.equal(await attachment.count(), 0);
  assert.equal(await composer.inputValue(), '');
  await staff.locator('[data-room=assistant]').click();
  assert.equal(await composer.inputValue(), draft);
  assert.equal(await source(attachment.locator('img[src]')), uploaded);
  await shot('chat-attachment');
  await composer.press('Enter');
  const receipt = staff
    .locator('[data-message=assistant] [data-chat-post]')
    .filter({ hasText: title });
  assert.equal(await source(receipt.locator('img[src^="data:image/webp"]')), uploaded);
  assert.equal(await attachment.count(), 0);

  const net = await openComputer(receipt);
  const article = net.locator('[data-website=notes] [data-article^=live-] article');
  const cover = article.locator('.xs-album img');
  assert.equal(await article.locator('h2').innerText(), title);
  assert.ok(!(await article.innerText()).includes(label));
  assert.equal(await source(cover), uploaded);
  await shot('post-attachment', net);

  // 回收只隐藏可选素材，已发布的帖子依旧可以加载原图。
  await net.locator('[data-browser=close]').click();
  await net.locator('[data-app=assets]').click();
  await net.locator('[data-asset-source=mine]').click();
  await net.locator(item).filter({ hasText: label }).click();
  await net.locator('[data-asset-action=trash]').click();
  await net.locator(item).waitFor({ state: 'hidden' });
  await receipt.click();
  assert.equal(await source(cover), uploaded);
  await net.locator('[data-browser=close]').click();
  await net.locator('[data-app=assets]').click();
  await net.locator('[data-asset-source=trash]').click();
  await net.locator(item).click();
  await net.locator('[data-asset-action=restore]').click();
  await net.locator('[data-asset-action=rename]').waitFor();
  await net.locator(`[data-asset-preview="${importedId}"] h3`).filter({ hasText: label }).waitFor();
  // 扶持素材是只读原图，重复另存应自动避开同名文件。
  for (const suffix of ['', ' (2)']) {
    await net.locator('[data-asset-source=starter]').click();
    await net.locator('[data-asset-item=deepseek]').click();
    const original = await source(net.locator('[data-asset-preview] img'));
    await net.locator('[data-asset-action=save]').click();
    await net.locator('[data-asset-action=rename]').waitFor();
    assert.equal(
      await net.locator('[data-asset-preview] h3').innerText(),
      'DeepSeek · 鲸鱼工作室' + suffix,
    );
    assert.equal(await source(net.locator('[data-asset-preview] img')), original);
  }
  await net.keyboard.press('F2');
  await net.locator('[data-asset-rename]').waitFor();
  await net.keyboard.press('Escape');
  await net.locator('[data-asset-action=rename]').waitFor();
  await net.close();
  await staff.locator('[data-action=office]').click();
}

async function checkReplyTableLayout(
  page: Page,
  nativeWindow: Awaited<ReturnType<ElectronApplication['browserWindow']>>,
  shot: (name: string) => Promise<void>,
) {
  const chat = page.locator('.lw-conversation');
  const log = chat.locator('[role=log]');
  const reply = log.locator('[data-message=assistant]').last();
  const card = reply.locator('.lw-im-bubble + figure');
  assert.equal(await card.locator('figcaption').innerText(), '不同支出下的现金余量');
  assert.deepEqual(await card.locator('th').allTextContents(), [
    '经营方案',
    '每日净支出',
    '可支撑天数',
    '两周后余量',
  ]);
  assert.equal(await card.locator('tbody tr').count(), 3);
  assert.equal(await card.locator('tbody tr').nth(1).locator('td').last().innerText(), '43,400 元');
  assert.equal(await log.locator('.lw-im-bubble table').count(), 0);
  const original = await nativeWindow.evaluate((win) => win.getContentSize() as [number, number]);
  async function resize(width: number, height: number) {
    // 原生窗口可能被显示器工作区约束，等渲染进程跟上实际窗口尺寸。
    const actual = await nativeWindow.evaluate(
      (win, size) => {
        win.setContentSize(size.width, size.height);
        return win.getContentSize()[0] as number;
      },
      { width, height },
    );
    await page.waitForFunction((w) => Math.abs(innerWidth - w) < 2, actual);
    await log.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    assert.ok(await log.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(
      await card.evaluate((el) => {
        const { left, right, bottom, top } = el.getBoundingClientRect();
        const log = el.closest('[role=log]')!.getBoundingClientRect();
        return left >= log.left && right <= log.right && bottom <= log.bottom && top >= log.top;
      }),
    );
    return actual;
  }
  try {
    await page.mouse.move(4, 4);
    const wide = await resize(2240, 1100);
    assert.ok(await chat.evaluate((el, w) => el.clientWidth > Math.min(1600, w * 0.8), wide));
    if (wide >= 1400)
      assert.ok(await reply.locator('.lw-im-bubble').evaluate((el) => el.clientWidth > 680));
    await shot('reply-table-wide');
    assert.ok((await resize(852, 940)) <= 860);
    await shot('reply-table-small');
  } finally {
    await nativeWindow.evaluate((win, [w, h]) => win.setContentSize(w, h), original);
  }
}

async function checkStreamingReplies(
  app: ElectronApplication,
  page: Page,
  shot: (name: string) => Promise<void>,
) {
  const saves = await page.evaluate(() =>
    window.limea.gameCenterRequest({
      op: 'game',
      game: 'limea-world',
      input: { op: 'list-matches' },
    }),
  );
  assert.ok(
    saves.op === 'list-matches' && saves.game === 'limea-world' && saves.matches.length === 1,
  );
  const result = await page.evaluate(
    (matchId) =>
      window.limea.gameCenterRequest({
        op: 'game',
        game: 'limea-world',
        input: { op: 'get-match', matchId },
      }),
    saves.matches[0]!.id,
  );
  assert.ok(result.op === 'match' && result.game === 'limea-world');
  let view = result.view;
  const nativeWindow = await app.browserWindow(page);
  const send = (view: WorldView) =>
    nativeWindow.evaluate(
      (win, { channel, view }) =>
        win.webContents.send(channel, { type: 'match', game: 'limea-world', view }),
      { channel: DESKTOP_IPC.gameCenterEvent, view },
    );
  await page.locator('[data-tool=staff]').click();
  const chat = page.locator('.lw-conversation');
  const log = chat.locator('[role=log]');
  const row = log.locator('[data-streaming]');
  const bubble = row.locator('.lw-im-bubble');
  for (const room of ['assistant', 'meeting'] as const) {
    const meeting = room === 'meeting';
    const contact = chat.locator(`[data-room=${room}]`);
    await contact.click();
    const before = await log.locator('[data-message=assistant]').count();
    const owner = {
      day: view.day,
      room,
      role: 'owner',
      text: meeting ? '会议安排？' : '我们现在的现金还能撑多久？帮我比较一下不同的支出方案。',
    } as const;
    const task: NonNullable<WorldView['task']> = {
      room,
      role: 'assistant',
      step: 1,
      total: 1,
      failed: false,
      pendingMessages: [owner],
    };
    const pending = { ...view, sequence: view.sequence + 1, task };
    const preview = (revision: number, text: string) =>
      send({ ...pending, task: { ...task, preview: { revision, text } } });
    await send(pending);
    await bubble.locator('.team-reply-dots').waitFor();
    const dots = bubble.locator('.team-reply-dots > span');
    assert.equal(await dots.count(), 3);
    assert.ok(
      await dots.evaluateAll((list) =>
        list.every((dot) => dot.clientWidth > 0 && dot.clientHeight > 0),
      ),
    );
    assert.equal(await bubble.locator('.team-reply-indicator').count(), meeting ? 0 : 1);
    assert.equal(await log.locator('[data-meeting-summary]').count(), 0);
    const original = await bubble.elementHandle();
    if (!meeting) await shot('reply-waiting');
    let revision = 0;
    if (!meeting) {
      for (const [activity, label] of [
        ['search', /搜索结果|search results/i],
        ['read', /网页内容|page details/i],
        ['table', /表格内容|summarizing the table/i],
        ['colleagues', /同事名单|team directory/i],
        ['workload', /工作安排|work schedules/i],
        ['correct', /重新整理答复|Revising the reply/i],
      ] as const) {
        await send({
          ...pending,
          task: { ...task, activity, preview: { revision: ++revision, text: '' } },
        });
        await bubble.locator('.lw-im-typing').filter({ hasText: label }).waitFor();
        await page.locator('.lw-notice[role=status]').filter({ hasText: label }).waitFor();
      }
    }
    const first = meeting ? '会议上' : '先预留';
    const second = first + (meeting ? '先讨论两个提案' : '月底的工资和房租');
    const corrected = first + (meeting ? '先核价' : '固定开支');
    await preview(revision + 1, first);
    await bubble.filter({ hasText: first }).waitFor();
    assert.equal(await log.locator('.team-reply-dots').count(), 0);
    await preview(revision + 2, second);
    await bubble.filter({ hasText: second }).waitFor();
    assert.ok(await bubble.evaluate((el, initial) => el === initial, original));
    assert.equal(await row.locator('[data-action=quote]').count(), 0);
    await original.dispose();
    if (meeting) await shot('reply-streaming');
    await preview(revision + 3, corrected);
    await bubble.filter({ hasText: corrected }).waitFor();

    await chat.locator(meeting ? '[data-room=assistant]' : '[data-room=meeting]').click();
    await preview(revision + 2, second);
    await send(pending);
    assert.equal(await row.count(), 0);
    assert.ok(!(await log.innerText()).includes(corrected));
    await contact.click();
    assert.equal(await bubble.innerText(), corrected);
    const latest = await bubble.elementHandle();

    const answer = meeting
      ? corrected + '，再决定预算。'
      : [
          '## 现在的现金够撑多久？',
          '先预留固定开支 **20,000 元**，账上的 97,000 元还剩 **77,000 元** 可以调度。如果每天净支出 2,400 元，能撑 **32 天**。',
          '### 今天先做两件事',
          '1. 等《周五去哪儿》上线，看首日的实际回款。',
          '2. 暂缓第二个项目，先找 10 位用户确认付费意愿。',
          '',
          '- 下表按没有新增回款估算。',
          '- 每天少花 800 元，就能多留出 16 天。',
        ].join('\n');
    if (!meeting) {
      await preview(revision + 4, answer);
      await bubble.locator('h2').waitFor();
      assert.equal(await bubble.locator('strong').last().innerText(), '32 天');
      assert.equal(await bubble.locator('ol li').count(), 2);
      assert.equal(await bubble.locator('ul li').count(), 2);
      assert.equal(await row.locator('figure, table').count(), 0);
    }
    const speakers = meeting ? worldStaff : (['assistant'] as const);
    const replies = speakers.map((role) => ({
      day: view.day,
      room,
      role,
      text: role === 'assistant' ? answer : '同意先核价。',
      ...(!meeting && role === 'assistant'
        ? {
            table: {
              title: '不同支出下的现金余量',
              columns: ['经营方案', '每日净支出', '可支撑天数', '两周后余量'],
              rows: [
                ['控制成本', '1,600 元', '48 天', '54,600 元'],
                ['维持现状', '2,400 元', '32 天', '43,400 元'],
                ['加大投放', '3,500 元', '22 天', '28,000 元'],
              ],
            },
          }
        : {}),
    }));
    view = {
      ...view,
      sequence: pending.sequence + 1,
      messages: [...view.messages, owner, ...replies],
    };
    await send(view);
    await row.waitFor({ state: 'detached' });
    const repliesInLog = log.locator('[data-message=assistant] .lw-im-bubble');
    assert.equal(await repliesInLog.count(), before + 1);
    if (meeting) assert.equal(await repliesInLog.last().innerText(), answer);
    else {
      assert.equal(await repliesInLog.last().locator('h2').innerText(), '现在的现金够撑多久？');
      await checkReplyTableLayout(page, nativeWindow, shot);
    }
    assert.ok(await repliesInLog.last().evaluate((el, initial) => el === initial, latest));
    await latest.dispose();
    if (meeting) {
      await assertMeetingSummary(chat, owner.text);
      const followup = {
        ...replies[0]!,
        role: 'assistant',
        followupFrom: 'product',
        text: '我核过了，先试售。',
      } as const;
      const following = {
        ...task,
        step: 5,
        total: 5,
        followupFrom: followup.followupFrom,
        pendingMessages: [owner, ...replies],
        preview: { revision: 1, text: followup.text },
      };
      await send({ ...pending, sequence: view.sequence + 1, task: following });
      await row.locator('.lw-im-followup').waitFor();
      await page
        .locator('.lw-notice[role=status]')
        .filter({ hasText: /5 \/ 5/ })
        .waitFor();
      view = { ...view, sequence: view.sequence + 2, messages: [...view.messages, followup] };
      await send(view);
      await row.waitFor({ state: 'detached' });
      assert.equal(await repliesInLog.last().innerText(), followup.text);
      assert.equal(await log.locator('.lw-im-followup').count(), 1);
      await assertMeetingSummary(chat, owner.text);
    }
  }
  const question = '需要包含差旅吗？';
  await send({
    ...view,
    sequence: view.sequence + 1,
    people: view.people.map((p) =>
      p.role === 'assistant' || p.role === 'studio'
        ? { ...p, characterId: 'fixture-' + p.role }
        : p,
    ),
    handoffs: [
      {
        id: 1,
        kind: 'proposal',
        from: 'assistant',
        to: 'studio',
        status: 'waiting',
        letters: [
          { day: view.day, from: 'assistant', to: 'studio', content: '请准备一份毕业跟拍报价。' },
          { day: view.day, from: 'studio', to: 'owner', content: question },
        ],
      },
    ],
    messages: [
      ...view.messages,
      { room: 'assistant', role: 'assistant', day: view.day, handoffId: 1, text: question },
    ],
  });
  await chat.locator('[data-room=assistant]').click();
  await chat.locator('[data-handoff="1"] summary').click();
  assert.equal(await chat.locator('[data-handoff-letter]').count(), 2);
  await chat.locator('[data-handoff-reply="1"]').click();
  await chat.locator('[data-handoff-draft="1"]').waitFor();
  await shot('employee-mail');
  await chat.locator('[data-handoff-cancel]').click();
  await page.locator('[data-action=office]').click();
  // 仅推送提醒状态验证入口和定位，不修改接下来要恢复的真实对局。
  await send({
    ...view,
    sequence: view.sequence + 2,
    day: 7,
    staffing: {
      hires: [
        { id: 'growth-1', role: 'growth', name: '苏梨', ability: 100, dailyWage: 130, hiredDay: 1 },
      ],
      care: { 'growth-1': { energy: 16, daysWorked: 6, raiseDue: 9 } },
    },
  });
  const alert = page.locator('[data-staff-notice="growth-1"]');
  await alert.waitFor();
  assert.match(await alert.innerText(), /苏梨.*9/s);
  await shot('employee-alert');
  await alert.click();
  await page.locator('[data-raise-due="growth-1"]').waitFor();
  await shot('employee-review');
  await page.locator('[data-action=office]').click();
}

async function assertOfficeControls(page: Page) {
  const { iconCount, sides, blocked } = await page
    .locator('.lw[data-page=office]')
    .evaluate(async (world) => {
      // 启动时游戏层从图标位置展开，等裁剪动画结束再检查两侧命中区域。
      const opening = world.closest('.gc-app-layer')!.getAnimations();
      await Promise.all(opening.map((a) => a.finished));
      const images = [...world.querySelectorAll<HTMLImageElement>('.lw-dock img[alt=""]')];
      await Promise.all(images.map((image) => image.decode()));
      const icons = images.filter((i) => i.clientWidth > 0).map((i) => i.currentSrc);
      const sides: Record<string, string> = {};
      const blocked: string[] = [];
      const bounds = world.getBoundingClientRect();
      const center = document.elementFromPoint(
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2,
      );
      if (center?.closest('.lw-dock')) blocked.push('office');
      for (const button of world.querySelectorAll<HTMLButtonElement>(
        '.lw-dock button, .lw-camera button',
      )) {
        const rect = button.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const tool = button.dataset.tool;
        if (!button.contains(document.elementFromPoint(x, y)))
          blocked.push(tool || button.title || button.className);
        if (tool) {
          const ratio = (x - bounds.left) / bounds.width;
          sides[tool] = ratio < 1 / 3 ? 'left' : ratio > 2 / 3 ? 'right' : 'center';
        }
      }
      return { iconCount: new Set(icons).size, sides, blocked };
    });
  assert.equal(iconCount, 8);
  assert.equal(await page.locator('[data-tool=assistant], [data-pin=assistant]').count(), 0);
  assert.deepEqual(blocked, []);
  assert.deepEqual(sides, {
    staff: 'left',
    ideas: 'left',
    projects: 'left',
    saves: 'left',
    market: 'right',
    money: 'right',
    history: 'right',
  });
}

test(
  'LimeA World · 游戏中心开局、独立子页面与电脑窗口、重点色同步、审批、重启续玩与跨月经营',
  { timeout: 150000 },
  async (t) => {
    const userData = await mkdtemp(join(tmpdir(), 'limea-world-'));
    const env: Record<string, string> = {
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
      LIMEA_USER_DATA_DIR: userData,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
    };
    for (const [k, v] of Object.entries(process.env))
      if (
        v !== undefined &&
        !(k in env) &&
        !['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL'].includes(k)
      )
        env[k] = v;
    const launch = async () =>
      electron.launch({
        executablePath: createRequire(import.meta.url)('electron'),
        args: [resolve('.')],
        env,
      });
    let latestTopic = '';
    let importedId = '';
    try {
      for (const restart of [false, true]) {
        const app = await launch();
        try {
          const main = await app.firstWindow();
          await main.waitForFunction(
            async () => (await window.limea.getStartupState()).phase === 'shell-ready',
          );
          const opened = app.waitForEvent('window');
          await main.locator('.workspace-root:visible .sidebar-game-center').click();
          const page = await opened;
          const errors: string[] = [];
          page.on('pageerror', (e) => errors.push(e.message));
          page.setDefaultTimeout(12000);
          const settled = async () => {
            await page.locator('.lw-page .lw-scroll').evaluate(async (el) => {
              await Promise.all(el.getAnimations().map((a) => a.finished));
            });
          };
          const shot = async (name: string, target = page) => {
            if (process.env.LIMEA_WORLD_CAPTURES)
              await target.screenshot({
                path: join(process.env.LIMEA_WORLD_CAPTURES, name + '.png'),
              });
          };
          const market = page.locator('[data-tool=market]');
          const openComputer = async (trigger = market) => {
            const [computer] = await Promise.all([
              app.waitForEvent('window', { timeout: 12000 }),
              trigger.click(),
            ]);
            computer.on('pageerror', (e) => errors.push(e.message));
            computer.setDefaultTimeout(12000);
            await computer.locator('[data-computer]').waitFor();
            return computer;
          };
          try {
            await page.locator('.game-tile[data-game-id="limea-world"]').waitFor();
            const size = (width: number, height: number) =>
              app.evaluate(
                ({ BrowserWindow }, s) => {
                  const game = BrowserWindow.getAllWindows().find((w) =>
                    w.webContents.getURL().includes('game-center'),
                  );
                  game?.setSize(s.width, s.height);
                },
                { width, height },
              );
            await size(1280, 820);
            if (!restart) {
              await shot('game-center');
              await page.locator('[data-game-id="limea-world"]').first().click();
              const picker = page.locator('.lw-pack input[type=file]');
              await page.locator('[data-pack=empty]').waitFor();
              await shot('pack-install');
              await picker.setInputFiles({
                name: 'incomplete.limeaworld',
                mimeType: 'application/octet-stream',
                buffer: Buffer.from('x'),
              });
              await page.locator('.lw-pack [role=alert]').waitFor();
              assert.equal(await page.locator('.lw-scene').count(), 0);
              const pack = process.env.LIMEA_WORLD_PACK;
              if (!pack) {
                await page.locator('.lw-pack footer button').first().click();
                await page.locator('.gc-app-layer').waitFor({ state: 'detached' });
                assert.deepEqual(errors, []);
                t.diagnostic(
                  '无外置资源包，已验证安装入口和损坏文件拒绝。设置 LIMEA_WORLD_PACK 可运行完整对局。',
                );
                return;
              }
              const previous = process.env.LIMEA_WORLD_PREVIOUS_PACK;
              if (previous) {
                await picker.setInputFiles(previous);
                await page.locator('[data-action=manage-pack]').click();
                await page.locator('[data-pack=manage]').waitFor();
                const from = (await identifyPack(previous)).version;
                const header = await page.locator('.lw-pack header').innerText();
                assert.ok(header.includes('V' + from + ' → V' + supportedPacks[0].version), header);
              }
              const imported = join(userData, 'test.limeaworld');
              await copyFile(pack, imported);
              await picker.setInputFiles(imported);
              await page.locator('[data-opening=mixed]').waitFor();
              await rm(imported);
              assert.equal(await page.locator('.game-center-back, .gc-statusbar-clock').count(), 0);
              assert.ok(await page.locator('.gc-home-indicator').isVisible());
              assert.equal(
                await page
                  .locator('.lw-viewport, .lw-scene, .lw-camera, [data-action=create]')
                  .count(),
                0,
              );
              assert.equal(await page.locator('[data-opening]').count(), 3);
              for (const selector of [
                '.lw-wordmark',
                '.lw-group',
                ...['mixed', 'software', 'media'].map(
                  (id) => '[data-opening=' + id + '] .lw-opening-art',
                ),
              ]) {
                const artwork = page.locator(selector);
                await artwork.evaluate((image: HTMLImageElement) => image.decode());
                assert.ok(await artwork.isVisible());
              }
              await shot('menu');
              await page.locator('[data-opening=software]').click();
              const company = page.locator('[data-company]');
              await company.fill('晨风网络');
              await page.keyboard.press('Escape');
              await page.locator('[data-action=archive]').click();
              assert.equal(await page.locator('.lw-archive button').count(), 0);
              await page.locator('[data-action=back-to-menu]').click();
              await size(840, 560);
              await page.waitForFunction(() => innerWidth < 900);
              await shot('menu-small');
              assert.ok(
                await page.locator('.lw-start').evaluate((el) => el.scrollWidth <= el.clientWidth),
              );
              await page.locator('[data-opening=media]').click();
              assert.equal(await company.inputValue(), '晨风网络');
              assert.equal(await page.locator('.lw-role-list select').count(), 4);
              assert.equal(await page.locator('.lw-scene').count(), 0);
              assert.ok(
                await page.locator('.lw-start').evaluate((el) => el.scrollWidth <= el.clientWidth),
              );
              await page.locator('[data-action=create]').click({ trial: true });
              await shot('create-small');
              await page.locator('[data-action=back-to-menu]').click();
              await page.locator('[data-opening=mixed]').click();
              await size(1280, 820);
              await page.waitForFunction(() => innerWidth > 1000);
              assert.equal(await company.inputValue(), '晨风网络');
              const initialLimit = page.locator('.lw-start [data-director-limit=total]');
              assert.equal(await initialLimit.inputValue(), '');
              await initialLimit.fill('-1');
              assert.equal(await page.locator('[data-action=create]').isDisabled(), true);
              await initialLimit.fill('500');
              const initialSpeech = page.locator('.lw-start [data-director-limit=speech]');
              assert.equal(await initialSpeech.inputValue(), '5');
              for (const invalid of ['', '0', '21', '1.5']) {
                await initialSpeech.fill(invalid);
                assert.equal(await page.locator('[data-action=create]').isDisabled(), true);
              }
              await initialSpeech.fill('7');
              await shot('create');
              await page.locator('[data-action=create]').click();
              await page.locator('[data-day="1"]').waitFor();
              await page.locator('.lw-camera, .lw-offline').waitFor();
              if (await page.locator('.lw-camera').count()) {
                const pin = page.locator('[data-pin=ideas]');
                await page.locator('.lw-camera button').first().click();
                const position = await pin.boundingBox();
                await pin.click();
                await page.locator('[data-action=office]').click();
                assert.deepEqual(await pin.boundingBox(), position);
                await page.locator('.lw-camera button').last().click();
              }
              await assertOfficeControls(page);
              await shot('office');
              {
                await page.locator('[data-action=market-brief]').click();
                const desk = await assertOfficeSubpage(page, 'money');
                await desk.locator('[data-market-verdict=running]').waitFor();
                const job = desk.locator('[data-market-offer="1"]');
                await job.locator('input').fill('2900');
                await job.locator('[data-action=bid]').click();
                await job.locator('[data-action=withdraw]').waitFor();
                await shot('market-quote');
                await job.locator('[data-action=withdraw]').click();
                await job.locator('[data-action=withdraw]').waitFor({ state: 'detached' });
                await desk.locator('[data-action=office]').click();
              }
              assert.match(await market.innerText(), /电脑|Computer/);
              assert.ok(await page.evaluate(() => 'limeaWorldComputer' in window));
              assert.ok(await main.evaluate(() => !('limeaWorldComputer' in window)));
              assert.ok(
                await main.evaluate(
                  (name) => window.open('about:blank', name, 'popup') === null,
                  computerFrame,
                ),
              );
              assert.ok(
                await page.evaluate(
                  (name) =>
                    window.open('about:blank', name, 'popup,width=800') === null &&
                    window.open('about:blank#other', name, 'popup') === null &&
                    window.open('about:blank', '_blank', 'popup') === null,
                  computerFrame,
                ),
              );
              const net = await openComputer();
              const computerWindow = await app.browserWindow(net);
              const gameWindow = await app.browserWindow(page);
              assert.ok(await page.locator('.lw-scene').isVisible());
              assert.equal(net.url(), 'about:blank');
              assert.match(await net.title(), /电脑|Computer/);
              assert.ok(
                await computerWindow.evaluate((win) => !win.getParentWindow() && win.isResizable()),
              );
              assert.equal(
                await net.evaluate(
                  () =>
                    !!window.opener ||
                    'limea' in window ||
                    'limeaReminders' in window ||
                    'limeaWorldComputer' in window,
                ),
                false,
              );
              assert.ok(await net.evaluate(() => window.open('about:blank', '_blank') === null));
              await net.evaluate(() => window.location.assign('data:text/plain,blocked'));
              const desk = await checkDesktop(net);
              await shot('desktop', net);
              importedId = await importAsset(net);
              await desk.locator('[data-app=projects]').click();
              await net.locator('[data-net=projects] [data-folder-empty]').waitFor();
              assert.equal(await net.locator('[data-project-folder]').count(), 0);
              await net.locator('[data-files=back]').click();
              await desk.locator('[data-app=market]').click();
              await net.locator('.wn-metrics').waitFor();
              await net.locator('[data-browser=close]').click();
              const home = await openEdge(net);
              assert.equal(net.url(), 'about:blank');
              await shot('edge', net);
              for (const host of [
                'apps.world',
                'job.world',
                'codeharbor.world',
                'names.world',
                'cloud.world',
                'ads.world',
                'creators.world',
              ]) {
                await home.locator('[data-service="' + host + '"]').click();
                const site = net.locator('[data-commerce="' + host + '"]');
                await site.waitFor();
                if (host === 'apps.world') {
                  await site.locator('[data-shop-try=rivalA]').click();
                  await site.locator('[data-shop-trial=rivalA]').waitFor();
                  await shot('commerce-apps', net);
                  await site.locator('[data-shop-buy=rivalA]').click();
                  await site.locator('[data-shop-buy=rivalA]').waitFor({ state: 'detached' });
                  await site.locator('[data-shop-tab=shopReceipts]').click();
                  await site.locator('[data-shop-refund]').click();
                  await site.locator('[data-shop-refund]').waitFor({ state: 'detached' });
                  await site.locator('[data-shop-tab=shopTools]').click();
                  await site.getByText(/明天可再购|Available again tomorrow/).waitFor();
                } else if (host === 'job.world' || host === 'codeharbor.world') {
                  await net.locator('[data-original="' + host + '"]').click();
                  await site.waitFor({ state: 'detached' });
                  await net.locator('[data-service="' + host + '"]').click();
                  await site.waitFor();
                } else {
                  await shot('commerce-' + host.split('.')[0], net);
                }
                await net.locator('[data-browser=home]').click();
              }
              const address = await checkAddressRow(net);
              await address.fill('谷歌');
              await address.press('Enter');
              await net.locator('[data-net=edge]').waitFor();
              await address.fill('私聊测试');
              await address.press('Enter');
              assert.equal(await net.locator('[data-entry]').count(), 0);
              await address.fill('毕业照');
              await address.press('Enter');
              await net.locator('[data-entry=live-0]').waitFor();
              await net.locator('[data-browser=home]').click();
              const video = await openVideo(net);
              await shot('video', net);
              const lead = video.locator('[data-entry]:visible').first();
              assert.equal(await lead.getAttribute('data-entry'), 'guide-100');
              await video.locator('[data-carousel=next]').click();
              assert.notEqual(await lead.getAttribute('data-entry'), 'guide-100');
              await video.locator('[data-carousel=prev]').click();
              await lead.click();
              const feature = video.locator('[data-article=guide-100]');
              assert.match(await feature.innerText(), /DeepSeek/i);
              const related = feature.locator(
                '[data-related] [data-entry], [data-related][data-entry]',
              );
              assert.ok((await related.count()) > 0);
              assert.equal(
                await feature.locator('[data-related] [data-entry=guide-100]').count(),
                0,
              );
              const featureUrl = await address.inputValue();
              await shot('video-detail', net);
              await checkDiscussion(net);
              const nextVideo = feature.locator('[data-related] [data-entry^=guide-]').first();
              const nextId = await nextVideo.getAttribute('data-entry');
              await nextVideo.click();
              await video.locator(`[data-discussion="${nextId}"]`).waitFor();
              assert.equal(await video.locator('[data-comment]:visible').count(), 3);
              const videoHome = video.locator('[data-video-home]');
              await videoHome.click();
              const cards = video.locator('.bv-card[data-entry]');
              const firstCard = await cards.first().getAttribute('data-entry');
              await video.locator('[data-shuffle]').click();
              assert.notEqual(await cards.first().getAttribute('data-entry'), firstCard);
              await video.locator('[data-carousel=next]').click();
              const rotated = await lead.getAttribute('data-entry');
              const shuffled = await cards.first().getAttribute('data-entry');
              const surface = net.locator('.wn-surface');
              await surface.evaluate((el) => {
                el.scrollTop = 180;
              });
              await cards.first().click();
              await video.locator('[data-article]').waitFor();
              await net.locator('[data-browser=back]').click();
              await video.locator('[data-carousel=next]').waitFor();
              assert.equal(await lead.getAttribute('data-entry'), rotated);
              assert.equal(await cards.first().getAttribute('data-entry'), shuffled);
              assert.ok(Math.abs((await surface.evaluate((el) => el.scrollTop)) - 180) <= 1);
              await video.locator('[data-topic=ai]').click();
              const ai = video.locator('[data-entry][data-category=ai]');
              await ai.first().waitFor();
              const titles = (await ai.allInnerTexts()).join(' ');
              for (const model of ['Claude', 'GPT', 'Gemini', '通义千问', 'DeepSeek'])
                assert.ok(titles.includes(model), model);
              await videoHome.click();
              await video.locator('[data-carousel=next]').waitFor();
              assert.equal(await lead.getAttribute('data-entry'), 'guide-100');
              assert.equal(await cards.first().getAttribute('data-entry'), firstCard);
              assert.equal(await surface.evaluate((el) => el.scrollTop), 0);
              const cardIds = await cards.evaluateAll((items) =>
                items.map((el) => el.getAttribute('data-entry')),
              );
              assert.equal(new Set(cardIds).size, cardIds.length);
              await video.locator('[data-topic=food]').click();
              await video.locator('[data-entry][data-category=food]').first().waitFor();
              assert.equal(
                await video.locator('[data-entry]:not([data-category=food])').count(),
                0,
              );
              await videoHome.click();
              await checkVideoChannels(video);
              const videoSearch = video.locator('.wn-search input');
              await videoSearch.fill('DeepSeek');
              await videoSearch.press('Enter');
              await video.locator('[data-entry=guide-100]').first().waitFor();
              await address.fill(featureUrl);
              await address.press('Enter');
              await feature.waitFor();
              await net.locator('[data-browser=back]').click();
              await video.locator('[data-entry=guide-100]').first().waitFor();
              assert.equal(await videoSearch.inputValue(), 'DeepSeek');
              await videoHome.click();
              await video.locator('[data-topic=live]').click();
              await video.locator('[data-entry=live-1]').waitFor();
              assert.equal(await video.locator('[data-entry^=guide-]').count(), 0);
              await videoHome.click();
              await video.locator('[data-carousel=next]').waitFor();
              await net.locator('[data-entry=live-1]').click();
              await net.locator('[data-article=live-1]').waitFor();
              assert.equal(await video.locator('[data-ad-slot]').count(), 2);
              assert.equal(await video.locator('[data-discussion], [data-danmaku]').count(), 0);
              const windowCount = app.windows().length;
              const titlebar = net.locator('.wn-titlebar');
              const controls = titlebar.locator('.app-window-control');
              assert.deepEqual(
                await titlebar.evaluate((bar) =>
                  [bar, ...bar.querySelectorAll('.app-window-control')].map((el) =>
                    getComputedStyle(el).getPropertyValue('-webkit-app-region'),
                  ),
                ),
                ['drag', 'no-drag', 'no-drag', 'no-drag'],
              );
              const gameState = () =>
                gameWindow.evaluate((win) => [win.isMaximized(), win.isMinimized()]);
              const originalState = await gameState();
              const maximize = titlebar.locator('.app-window-control[aria-pressed]');
              for (const maximized of [true, false]) {
                await maximize.click();
                await t.waitFor(async () => {
                  assert.equal(
                    await computerWindow.evaluate((win) => win.isMaximized()),
                    maximized,
                  );
                  assert.equal(await maximize.getAttribute('aria-pressed'), String(maximized));
                });
                assert.deepEqual(await gameState(), originalState);
              }
              await controls.first().click();
              await t.waitFor(async () =>
                assert.ok(await computerWindow.evaluate((win) => win.isMinimized())),
              );
              assert.deepEqual(await gameState(), originalState);
              await market.click();
              await t.waitFor(async () =>
                assert.ok(await computerWindow.evaluate((win) => !win.isMinimized())),
              );
              assert.equal(app.windows().length, windowCount);
              assert.ok(await net.locator('[data-article=live-1]').isVisible());
              await net.keyboard.press('Escape');
              await net.locator('[data-entry=live-1]').waitFor();
              await net.locator('[data-browser=next]').click();
              await net.locator('[data-article=live-1]').waitFor();
              await net.locator('[data-browser=back]').click();
              await net.locator('[data-browser=home]').click();
              await home.locator('[data-site=forum]').click();
              await net.locator('[data-website=forum]').waitFor();
              await shot('forum', net);
              const survey = await page.locator('.lw-ticker').innerText();
              assert.match(survey, /摄影师最近集中在(百渡贴吧|Blibili)/);
              const surveyOnForum = survey.includes('百渡贴吧');
              await checkForum(net, surveyOnForum);
              await net.locator('[data-topic=own]').click();
              assert.equal(await net.locator('[data-entry]').count(), 0);
              await net.locator('[data-topic=all]').click();
              await net.locator('[data-entry=live-0]').click();
              await net.locator('[data-article=live-0]').waitFor();
              assert.equal(await net.locator('[data-floors]').count(), 0);
              const postUrl = await address.inputValue();
              await net.locator('[data-browser=home]').click();
              await address.fill(postUrl);
              await address.press('Enter');
              await net.locator('[data-article=live-0]').waitFor();
              await checkSocialSites(net, shot);
              await checkWorldSites(net, computerWindow, shot);
              await net.locator('[data-browser=close]').click();
              await desk.waitFor();
              await page.locator('[data-tool=ideas]').click();
              const panel = await assertOfficeSubpage(page, 'ideas');
              await settled();
              const rows = panel.locator('button[data-project-id]');
              const proposal = panel.locator('[data-project-id="2"]');
              const detail = panel.locator('[data-project-detail="2"]');
              const approve = panel.locator('[data-action=approve]');
              assert.equal(await rows.count(), 2);
              assert.equal(await panel.locator('[data-project-detail]').count(), 0);
              assert.equal(await panel.locator('[data-pitch]').count(), 0);
              assert.equal(await approve.count(), 0);
              await shot('ideas');
              await proposal.click();
              await detail.waitFor();
              assert.equal(await page.locator('.lw-dock').count(), 0);
              assert.equal(await rows.count(), 0);
              const brief = detail.locator('[data-brief]');
              const summary = brief.locator('.lw-brief-lead');
              const description = await summary.innerText();
              assert.ok(description.length > 0);
              await brief.locator('img').evaluate((img: HTMLImageElement) => img.decode());
              assert.ok((await brief.locator('h2').count()) >= 2);
              assert.ok((await brief.locator('tbody tr').count()) >= 2);
              assert.ok(
                await brief.evaluate((article) => {
                  const ink = getComputedStyle(article).color;
                  return [...article.querySelectorAll('th, td')].every(
                    (cell) => getComputedStyle(cell).color === ink,
                  );
                }),
              );
              assert.ok((await brief.locator('li, blockquote').count()) >= 2);
              assert.equal(await brief.locator('a, button, input, iframe, script').count(), 0);
              assert.doesNotMatch(await brief.innerText(), /images\/train\.webp|##|\*\*/);
              await openEdge(net);
              await net.keyboard.press('Escape');
              await desk.waitFor();
              // 桌面的 Escape 在按下时就销毁系统窗口，无法向它继续派发抬键。
              await net.keyboard.down('Escape');
              await t.waitFor(() => assert.ok(net.isClosed()));
              assert.equal(await summary.innerText(), description);
              await settled();
              await shot('idea-detail');
              await brief.locator('table').scrollIntoViewIfNeeded();
              await shot('idea-table');
              await detail.evaluate((el) => el.scrollIntoView({ block: 'start' }));
              // 通过主窗口保存外观，切回同一份未审批提案，验证真实窗口的外观刷新。
              const original = await main.evaluate(() => window.limea.getAppearanceSettings());
              const mainWindow = await app.browserWindow(main);
              const session = await page.context().newCDPSession(page);
              await session.send('Emulation.setFocusEmulationEnabled', { enabled: false });
              const rgb = (hex: string) =>
                'rgb(' +
                hex
                  .slice(1)
                  .match(/../g)!
                  .map((part) => parseInt(part, 16))
                  .join(', ') +
                ')';
              const selectedColors = new Set<string>();
              for (const settings of [
                { ...original, accentColorId: 'indigo' as const },
                { ...original, accentColorId: 'custom' as const, customAccentColor: '#ffe5ab' },
                original,
              ]) {
                await mainWindow.evaluate((win) => win.focus());
                await t.waitFor(async () =>
                  assert.ok(await mainWindow.evaluate((win) => win.isFocused())),
                );
                // 同源弹窗关闭后，Playwright 偶尔仍模拟页面持续聚焦。仅此时补发返回事件。
                const emulated = await page.evaluate(() => document.hasFocus());
                await main.evaluate((next) => window.limea.saveAppearanceSettings(next), settings);
                await gameWindow.evaluate((win) => win.focus());
                await t.waitFor(async () =>
                  assert.ok(await gameWindow.evaluate((win) => win.isFocused())),
                );
                if (emulated)
                  await page.evaluate(() => window.dispatchEvent(new FocusEvent('focus')));
                const { primary, foreground } = resolveAccentPalette(settings);
                await page.waitForFunction(
                  (accent) =>
                    getComputedStyle(document.documentElement)
                      .getPropertyValue('--primary')
                      .trim() === accent,
                  primary,
                );
                const colors = await detail.evaluate((el) => {
                  const world = el.closest('.lw')!;
                  const css = (query: string) => getComputedStyle(world.querySelector(query)!);
                  return {
                    approval: css('[data-action=approve]').backgroundColor,
                    text: css('[data-action=approve]').color,
                    active: css('[data-channel][aria-pressed=true]').backgroundColor,
                    paper: getComputedStyle(world).backgroundColor,
                    grid: getComputedStyle(world).backgroundImage,
                  };
                });
                assert.equal(colors.approval, rgb(primary));
                assert.equal(colors.text, rgb(foreground));
                assert.equal(colors.paper, rgb('#f4f2ec'));
                assert.match(colors.grid, /linear-gradient/);
                selectedColors.add(colors.active);
                if (settings !== original) await shot('accent-' + settings.accentColorId);
              }
              assert.equal(selectedColors.size, 3);
              await session.detach();
              await detail.locator('[data-action=revise]').click();
              assert.ok(await detail.locator('[data-action=submit-revision]').isDisabled());
              await detail.locator('textarea').fill('优先做成本更低的版本');
              assert.ok(await detail.locator('[data-action=submit-revision]').isEnabled());
              await detail.locator('[data-action=cancel-revision]').click();
              assert.equal(await summary.innerText(), description);
              const cover = brief.locator('img');
              const alt = await cover.getAttribute('alt');
              await cover.dispatchEvent('error');
              assert.equal(await brief.locator('.lw-brief-alt').innerText(), alt);
              await panel.locator('[data-action=list]').click();
              await proposal.waitFor();
              assert.ok(!(await panel.innerText()).includes(description));
              await proposal.click();
              await approve.waitFor();
              await page.keyboard.press('Escape');
              await proposal.waitFor();
              assert.equal(await approve.count(), 0);
              await size(852, 570);
              await proposal.click();
              await approve.waitFor();
              const forum = detail.locator('[data-channel=forum]');
              const channel = (await forum.innerText()).trim().split(/\s/)[0]!;
              assert.ok(channel);
              assert.equal(await forum.getAttribute('aria-pressed'), 'false');
              await forum.click();
              assert.equal(await forum.getAttribute('aria-pressed'), 'true');
              assert.ok(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
              await shot('idea-detail-small');
              await approve.click();
              await rows.first().waitFor();
              assert.equal(await rows.count(), 1);
              assert.equal(await approve.count(), 0);
              await panel.locator('[data-action=office]').click();
              await size(1280, 820);
              await page.waitForFunction(() => innerWidth > 1000);
              await page.locator('[data-tool=staff]').click();
              const team = await assertOfficeSubpage(page, 'staff');
              const studio = team.locator('[data-room=studio]');
              const composer = team.locator('textarea');
              await studio.click();
              await composer.fill('帮我写一份新提案');
              await composer.press('Enter');
              const card = team.locator('[data-message=studio] [data-chat-proposal="3"]');
              await card.waitFor();
              assert.match(await card.innerText(), /小票管家/);
              assert.match(await card.innerText(), /9,000.*3\s*(?:天|days)/);
              await settled();
              await shot('chat-proposal');
              const draft = '如果只做小票识别，能提前几天上线？';
              await composer.fill(draft);
              await card.click();
              const fromChat = page.locator('[data-project-detail="3"]');
              await fromChat.locator('[data-brief] svg[role=img]').waitFor();
              const originalBrief = await fromChat.locator('[data-brief]').innerText();
              assert.equal(await fromChat.locator('[data-state=idea]').count(), 1);
              assert.ok(await fromChat.locator('[data-action=approve]').isEnabled());
              await settled();
              await shot('chat-proposal-detail');
              await page.locator('[data-action=chat]').click();
              await card.waitFor();
              assert.equal(await studio.getAttribute('aria-pressed'), 'true');
              assert.equal(await composer.inputValue(), draft);
              assert.ok(await card.evaluate((el) => el === document.activeElement));

              // 引用时带上稳定编号。修订回执和旧卡都指向同一个待批项目。
              await composer.fill('');
              await card.hover();
              await team
                .locator('[data-message=studio]:has([data-chat-proposal="3"]) [data-action=quote]')
                .click();
              const quote = await composer.inputValue();
              assert.match(quote, /^> .+ · (?:提案|Proposal) #3《小票管家》\n\n$/);
              await composer.fill(quote + '这个提案预算有点高，帮我改到 5000 元');
              await composer.press('Enter');
              const receipt = team.locator('[data-message=studio] [data-chat-revision="3"]');
              await receipt.waitFor();
              assert.match(await receipt.innerText(), /9,000[\s\S]*5,000/);
              assert.equal(await team.locator('[data-chat-proposal]').count(), 1);
              assert.match(await card.innerText(), /5,000.*2\s*(?:天|days)/);
              await page.mouse.move(4, 4);
              await shot('chat-revision');
              const followupDraft = '这版预算能覆盖哪些交付内容？';
              await composer.fill(followupDraft);
              await receipt.click();
              await fromChat.locator('[data-brief] svg[role=img]').waitFor();
              assert.equal(await fromChat.locator('[data-brief]').innerText(), originalBrief);
              const facts = fromChat.locator('.lw-proposal-facts dd');
              assert.match(await facts.nth(0).innerText(), /5,000/);
              assert.match(await facts.nth(1).innerText(), /^2\s*(?:天|days)$/);
              assert.equal(await fromChat.locator('[data-state=idea]').count(), 1);
              await settled();
              await shot('chat-revision-detail');
              await page.keyboard.press('Escape');
              await receipt.waitFor();
              assert.ok(await receipt.evaluate((el) => el === document.activeElement));
              assert.equal(await studio.getAttribute('aria-pressed'), 'true');
              assert.equal(await composer.inputValue(), followupDraft);
              await team.locator('[data-action=office]').click();
              assert.equal(await page.locator('[data-tool=ideas] i').innerText(), '2');
              assert.match(await page.locator('.lw-cash').innerText(), /97,000/);
              await size(852, 570);
              await page.waitForFunction(() => innerWidth <= 852);
              await page.locator('[data-tool=ideas]').click();
              await rows.first().waitFor();
              assert.equal(await rows.count(), 2);
              const revised = panel.locator('[data-project-id="3"]');
              assert.match(await revised.innerText(), /5,000[\s\S]*2\s*(?:天|days)/);
              await revised.click();
              const diagram = panel.locator('[data-brief] svg[role=img]');
              await diagram.waitFor();
              assert.equal(await diagram.locator('text').count(), 3);
              await shot('idea-figure');
              await panel.locator('[data-action=list]').click();
              await page.keyboard.press('Escape');
              await panel.waitFor({ state: 'detached' });
              assert.ok(await page.locator('.lw-scene').isVisible());
              assert.equal(await page.locator('[data-tool=ideas]:focus').count(), 1);
              assert.equal(await page.locator('[data-tool=projects] i').innerText(), '1');
              assert.match(await page.locator('.lw-cash').innerText(), /97,000/);
              await assertOfficeControls(page);
              await shot('office-small');
              const news = await openComputer(page.locator('.lw-ticker'));
              const surveySite = surveyOnForum ? 'forum' : 'video';
              await news.locator(`[data-website=${surveySite}] [data-article=live-2]`).waitFor();
              await news.locator('.wn-titlebar .app-window-control-close').click();
              await t.waitFor(() => assert.ok(news.isClosed()));
              assert.ok(await page.locator('.lw-scene').isVisible());
              const small = await openComputer();
              const smallWindow = await app.browserWindow(small);
              await smallWindow.evaluate((win) => win.setContentSize(852, 570));
              await small.waitForFunction(() => window.innerWidth <= 852);
              const smallDesk = await checkDesktop(small);
              assert.ok(await smallDesk.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
              await shot('desktop-small', small);
              await smallDesk.locator('[data-app=projects]').click();
              const folder = small.locator('[data-project-folder="2"]');
              await folder.waitFor();
              assert.equal(await small.locator('[data-project-folder="1"]').count(), 0);
              await shot('project-folders', small);
              await folder.click();
              const files = small.locator('[data-folder-detail="2"]');
              await files.locator('progress').waitFor();
              assert.ok((await files.innerText()).includes(description));
              await files
                .locator('[data-brief] img')
                .evaluate((img: HTMLImageElement) => img.decode());
              assert.equal(await files.locator('[data-action=approve]').count(), 0);
              assert.ok(await files.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
              await shot('project-files', small);
              await small.locator('[data-files=projects]').click();
              await folder.waitFor();
              await small.locator('[data-files=desktop]').click();
              await smallDesk.waitFor();
              for (const name of ['staff', 'money', 'history', 'saves', 'projects']) {
                const tool = page.locator(`[data-tool=${name}]`);
                await tool.click();
                const section = await assertOfficeSubpage(page, name);
                await shot(name + '-panel');
                if (name === 'staff') {
                  const chat = page.locator('.lw-conversation');
                  const product = chat.locator('[data-room=product]');
                  const assistant = chat.locator('[data-room=assistant]');
                  const meeting = chat.locator('[data-room=meeting]');
                  const log = chat.locator('[role=log]');
                  const input = chat.locator('textarea');
                  const messages = log.locator('[data-message]');
                  const topics = chat.locator('button[data-topic-prompt]');
                  const followups = chat.locator('button[data-followup]');
                  assert.deepEqual(
                    await chat
                      .locator('[data-room]')
                      .evaluateAll((items) => items.map((el) => el.getAttribute('data-room'))),
                    ['meeting', 'assistant', 'product', 'studio', 'growth'],
                  );
                  assert.equal(await meeting.getAttribute('aria-pressed'), 'true');
                  await settled();
                  await size(1280, 820);
                  await page.waitForFunction(() => innerWidth > 1000);
                  await chat
                    .locator('[data-meeting-welcome] img')
                    .evaluate((img: HTMLImageElement) => img.decode());
                  assert.equal(await topics.count(), 3);
                  assert.equal(await chat.locator('[data-meeting-summary]').count(), 0);
                  await shot('meeting-home');
                  await size(852, 570);
                  await page.waitForFunction(() => innerWidth <= 852);
                  assert.ok(await chat.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
                  assert.ok(await log.evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
                  await shot('meeting-home-small');
                  for (const topic of await topics.all()) await topic.click({ trial: true });
                  await product.click();
                  await input.fill('仅私聊可见');
                  await assistant.click();
                  assert.equal(await input.inputValue(), '');
                  await input.fill('帮我盘点一下待批提案');
                  await meeting.click();
                  assert.equal(await input.inputValue(), '');
                  await topics.first().click();
                  assert.match(await input.inputValue(), /9,000/);
                  assert.equal(await messages.count(), 0);
                  await input.fill('这周先做什么？');
                  await input.press('Enter');
                  await messages.nth(4).waitFor();
                  assert.deepEqual(
                    await messages.evaluateAll((items) =>
                      items.map((el) => el.getAttribute('data-message')),
                    ),
                    ['owner', 'assistant', 'product', 'studio', 'growth'],
                  );
                  assert.match(
                    await log.locator('[data-message=owner]').innerText(),
                    /这周先做什么/,
                  );
                  assert.doesNotMatch(await log.innerText(), /仅私聊可见/);
                  assert.equal(await chat.locator('[data-meeting-welcome]').count(), 0);
                  assert.equal(await followups.count(), 0);
                  await assertMeetingSummary(chat, '这周先做什么？');
                  await settled();
                  assert.ok(
                    await input.evaluate(
                      (el) =>
                        el.getBoundingClientRect().bottom <=
                        el.closest('.lw-page')!.getBoundingClientRect().bottom,
                    ),
                  );
                  await shot('team');
                  await product.click();
                  assert.equal(await input.inputValue(), '仅私聊可见');
                  assert.equal(await messages.count(), 0);
                  assert.equal(await chat.locator('[data-meeting-summary]').count(), 0);
                  await chat.locator('[data-action=send]').click();
                  await log.locator('[data-message=product]').waitFor();
                  assert.equal(await messages.count(), 2);
                  await shot('chat-small');
                  await size(1280, 820);
                  await shot('chat');
                  await input.fill(
                    [
                      '> 产品策划 · 核对预算',
                      '',
                      '# 项目安排',
                      '## 本周',
                      '1. **确认需求**',
                      '2. 核算成本',
                      '3. 制作样片',
                      '',
                      '### 需要的材料',
                      '- 用户访谈',
                      '- 收支记录',
                      '',
                      '|项目|预算|',
                      '|---|---|',
                      '|试点|3000|',
                      '',
                      '![桌面](images/desk.webp) ![站外](https://example.invalid/photo.jpg)',
                    ].join('\n'),
                  );
                  await input.press('Enter');
                  await messages.nth(3).waitFor();
                  const formatted = log.locator('[data-message=owner]').last();
                  assert.equal(
                    await formatted.locator('blockquote').innerText(),
                    '产品策划 · 核对预算',
                  );
                  assert.deepEqual(await formatted.locator('h1, h2, h3').allTextContents(), [
                    '项目安排',
                    '本周',
                    '需要的材料',
                  ]);
                  assert.equal(await formatted.locator('strong').innerText(), '确认需求');
                  assert.deepEqual(await formatted.locator('ol li').allTextContents(), [
                    '确认需求',
                    '核算成本',
                    '制作样片',
                  ]);
                  assert.deepEqual(await formatted.locator('ul li').allTextContents(), [
                    '用户访谈',
                    '收支记录',
                  ]);
                  assert.equal(await formatted.locator('img, table, figure, a').count(), 0);
                  await assistant.click();
                  assert.equal(await input.inputValue(), '帮我盘点一下待批提案');
                  assert.equal(await messages.count(), 0);
                  await input.press('Enter');
                  await log.locator('[data-message=assistant]').waitFor();
                  assert.equal(await messages.count(), 2);
                  assert.match(await log.innerText(), /帮我盘点一下待批提案/);
                  assert.equal(await followups.count(), 2);
                  await shot('assistant');
                  await followups.first().click();
                  const followup = await input.inputValue();
                  assert.match(followup, /97,000.*20,000/);
                  await log.locator('[data-message=assistant]').hover();
                  await log.locator('[data-message=assistant] [data-action=quote]').click();
                  const quoted = await input.inputValue();
                  assert.ok(quoted.includes(followup));
                  assert.match(quoted, /预留 20000/);
                  assert.equal(await messages.count(), 2);
                  const fullDraft = '字'.repeat(360);
                  await input.fill(fullDraft);
                  await followups.last().click();
                  assert.equal(await input.inputValue(), fullDraft);
                  await chat.locator('[role=alert]').waitFor();
                  await input.fill(quoted);
                  await meeting.click();
                  assert.equal(await input.inputValue(), '');
                  assert.equal(await messages.count(), 5);
                  assert.doesNotMatch(await log.innerText(), /仅私聊可见|帮我盘点一下待批提案/);
                  await shot('meeting');
                  await chat.locator('[data-action=topics]').click();
                  assert.equal(await topics.count(), 3);
                  await topics.last().click();
                  latestTopic = (await input.inputValue()).trim();
                  assert.match(latestTopic, /市场动态|market story/);
                  assert.equal(await messages.count(), 5);
                  await input.press('Enter');
                  await messages.nth(9).waitFor();
                  await assertMeetingSummary(chat, latestTopic);
                  await size(852, 570);
                  const smallHome = await openEdge(small);
                  await openVideo(small);
                  await shot('video-small', small);
                  await small.locator('[data-entry=guide-106]').click();
                  const discussion = small.locator('[data-discussion=guide-106]');
                  await discussion.locator('[data-pinned] button').click();
                  await discussion.evaluate((el) => el.scrollIntoView({ block: 'start' }));
                  assert.ok(
                    await small
                      .locator('.wn-surface')
                      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
                  );
                  await shot('video-comments-small', small);
                  await small.locator('[data-browser=home]').click();
                  await smallHome.locator('[data-site=forum]').click();
                  await small.locator('[data-website=forum]').waitFor();
                  assert.ok(
                    await small
                      .locator('.wn-surface')
                      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
                  );
                  await shot('forum-small', small);
                  for (const site of ['shorts', 'notes', 'question']) {
                    await small.locator('[data-browser=home]').click();
                    await smallHome.locator('[data-site=' + site + ']').click();
                    await small
                      .locator('[data-website=' + site + '] [data-entry]')
                      .first()
                      .waitFor();
                    assert.ok(
                      await small
                        .locator('.wn-surface')
                        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
                      site,
                    );
                    await shot(site + '-small', small);
                  }
                  const search = await checkAddressRow(small);
                  for (const query of ['仅私聊可见', '周五去哪儿', '咔嚓合影']) {
                    await search.fill(query);
                    await search.press('Enter');
                    await small.locator('[data-net=edge]').waitFor();
                    assert.equal(await small.locator('[data-entry]').count(), 0);
                  }
                  assert.equal(await messages.count(), 10);
                }
                if (name === 'projects') {
                  await section.locator('[data-project-id="2"]').click();
                  const project = section.locator('[data-project-detail="2"]');
                  await project.locator('progress').waitFor();
                  assert.equal(await page.locator('.lw-dock').count(), 0);
                  assert.ok((await project.innerText()).includes(channel));
                  assert.equal(await project.locator('[data-action=approve]').count(), 0);
                  await section.locator('[data-action=list]').click();
                  await section.locator('[data-project-id="2"]').waitFor();
                }
                await section.locator('[data-action=office]').click();
                await tool.waitFor();
                assert.ok(await tool.evaluate((el) => el === document.activeElement), name);
              }
              assert.ok(
                await page
                  .locator('.lw-dock')
                  .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
              );
              await page.locator('[data-action=advance]').click();
              await page.locator('[data-day="2"]').waitFor();
              assert.ok(await page.locator('.lw-scene').isVisible());
              assert.equal(await page.locator('.game-center-back').count(), 0);
              assert.ok(!small.isClosed());
              // 仅在本次启动最后一次真实操作后模拟进度帧，重启仍应读到原来的对话。
              await checkStreamingReplies(app, page, shot);
              await page.locator('.gc-home-indicator').click();
              await page.locator('.gc-app-layer').waitFor({ state: 'detached' });
              await page.locator('.gc-statusbar-clock').waitFor();
              await t.waitFor(() => assert.ok(small.isClosed()));
            } else {
              await page
                .locator('.game-tile[data-game-id="limea-world"] img')
                .evaluate((img: HTMLImageElement) => img.decode());
              await page.locator('.game-tile[data-game-id="limea-world"]').click();
              const recent = page.locator('[data-action=recent]');
              await recent.waitFor();
              assert.match(await recent.innerText(), /晨风网络/);
              await shot('menu-resume');
              await page.locator('[data-action=archive]').click();
              assert.equal(await page.locator('.lw-archive button').count(), 1);
              await shot('companies');
              await page.locator('[data-action=back-to-menu]').click();
              await recent.click();
              await page.locator('[data-day="2"] .lw-scene').waitFor();
              await page.locator('[data-tool=saves]').click();
              await page.locator('.lw-archive button').click();
              await recent.waitFor();
              assert.equal(await page.locator('.lw-scene').count(), 0);
              await page.locator('[data-action=manage-pack]').click();
              await page.locator('[data-pack=manage]').waitFor();
              await shot('pack-manage');
              await page.locator('.lw-pack input[type=file]').setInputFiles({
                name: 'bad.limeaworld',
                mimeType: 'application/octet-stream',
                buffer: Buffer.from('bad'),
              });
              await page.locator('.lw-pack [role=alert]').waitFor();
              await page.locator('.lw-pack footer button').first().click();
              await page.locator('[data-action=manage-pack]').click();
              await page.locator('[data-action=remove-pack]').click();
              await page.locator('[data-action=confirm-remove]').click();
              await page.locator('[data-pack=empty]').waitFor();
              await page
                .locator('.lw-pack input[type=file]')
                .setInputFiles(process.env.LIMEA_WORLD_PACK!);
              await page.locator('[data-opening=mixed]').waitFor();
              await page.locator('.gc-home-indicator').click();
              await page.locator('.gc-app-layer').waitFor({ state: 'detached' });
              await page.locator('[data-launch-id=continue]').click();
              await page.locator('[data-day="2"]').waitFor();
              assert.match(await page.locator('.lw-cash').innerText(), /97,000/);
              await page.locator('[data-tool=staff]').click();
              const staff = await assertOfficeSubpage(page, 'staff');
              await assertMeetingSummary(staff, latestTopic);
              assert.equal(await staff.locator('[role=log] [data-message]').count(), 10);
              await staff.locator('[data-room=assistant]').click();
              assert.equal(await staff.locator('textarea').inputValue(), '');
              assert.match(await staff.locator('[role=log]').innerText(), /帮我盘点一下待批提案/);
              assert.equal(await staff.locator('[data-message=assistant]').count(), 1);
              await staff.locator('[data-room=studio]').click();
              const restoredCard = staff.locator('[data-chat-proposal="3"]');
              await restoredCard.waitFor();
              assert.match(await restoredCard.innerText(), /5,000.*2\s*(?:天|days)/);
              assert.equal(await staff.locator('[data-chat-revision="3"]').count(), 1);
              const composer = staff.locator('textarea');
              assert.equal(await composer.inputValue(), '');
              assert.match((await composer.getAttribute('placeholder')) ?? '', /5,000/);
              const approval = '这个方案可以，就按这个来吧';
              await composer.fill(approval);
              await composer.press('Enter');
              const receipt = staff.locator('[data-message=studio] [data-chat-approval="3"]');
              await receipt.waitFor();
              assert.match(await receipt.innerText(), /小票管家/);
              assert.match(await receipt.innerText(), /已立项|Approved/);
              assert.match(await receipt.innerText(), /5,000.*(?:第 3 天发布|Launch on day 3)/);
              await restoredCard.locator('[data-state=active]').waitFor();
              await page.mouse.move(4, 4);
              await shot('chat-approval');

              const draft = '上线前还需要准备什么？';
              await composer.fill(draft);
              await receipt.click();
              const detail = page.locator('[data-project-detail="3"]');
              await detail.locator('progress').waitFor();
              assert.match(await detail.locator('.lw-proposal-facts').innerText(), /5,000/);
              assert.equal(await detail.locator('[data-action=approve]').count(), 0);
              await page.keyboard.press('Escape');
              await receipt.waitFor();
              assert.ok(await receipt.evaluate((el) => el === document.activeElement));
              assert.equal(await composer.inputValue(), draft);

              await composer.fill(approval);
              await composer.press('Enter');
              await staff
                .locator('[data-message=studio]')
                .filter({ hasText: '不会重复扣款' })
                .waitFor();
              assert.equal(await staff.locator('[data-chat-approval]').count(), 1);
              assert.equal(await staff.locator('[data-chat-proposal]').count(), 1);
              await restoredCard.click();
              await detail.locator('[data-state=active]').waitFor();
              assert.equal(await detail.locator('[data-action=approve]').count(), 0);
              await page.keyboard.press('Escape');
              await restoredCard.waitFor();
              await staff.locator('[data-action=office]').click();
              assert.match(await page.locator('.lw-cash').innerText(), /92,000/);
              assert.equal(await page.locator('[data-tool=ideas] i').innerText(), '1');
              assert.equal(await page.locator('[data-tool=projects] i').innerText(), '2');
              const net = await openComputer();
              const home = await openEdge(net);
              await home.locator('[data-site=forum]').click();
              await net.locator('[data-topic=own]').click();
              const published = net.locator('.wn-posts [data-entry]');
              assert.equal(await published.count(), 0);
              await net.locator('[data-browser=close]').click();
              await net.locator('[data-app=projects]').click();
              const folder = net.locator('[data-project-folder="2"]');
              await folder.click();
              const files = net.locator('[data-folder-detail="2"]');
              await files.locator('progress').waitFor();
              await page.locator('[data-action=advance]').click();
              await page.locator('[data-day="3"]').waitFor();
              await files.locator('[data-release-results]').waitFor();
              await files.locator('[data-brief] table').waitFor();
              assert.equal(await files.locator('progress').count(), 0);
              await shot('project-results', net);
              await net.keyboard.press('Escape');
              await folder.waitFor();
              await net.keyboard.press('Escape');
              await openEdge(net);
              await home.locator('[data-site=forum]').click();
              await net.locator('[data-topic=own]').click();
              await published.first().click();
              assert.match(await net.locator('[data-article] article').innerText(), /周五去哪儿/);
              assert.doesNotMatch(
                await net.locator('[data-article] article').innerText(),
                /到店暗号|train\.webp/,
              );
              await net.close();
              await checkChatRejection(page, shot);
              await checkChatPosts(page, openComputer, shot);
              await checkChatAssets(page, openComputer, shot, importedId);
              await page.locator('[data-tool=staff]').click();
              const officeStaff = await assertOfficeSubpage(page, 'staff');
              await officeStaff.locator('[data-action=staffing]').click();
              await officeStaff.locator('[data-hire="product-1"]').click();
              await officeStaff.locator('[data-worker="product-1"]').waitFor();
              assert.match(await officeStaff.locator('[data-staffing]').innerText(), /24,200/);
              await shot('hiring');
              assert.match(
                await officeStaff.locator('[data-energy="product-1"]').innerText(),
                /100/,
              );
              const raise = officeStaff.locator('[data-raise="product-1"]');
              await raise.click();
              assert.match(
                await officeStaff.locator('[data-raise-preview="product-1"]').innerText(),
                /150.*180.*840.*25,040/s,
              );
              await shot('raise-preview');
              await officeStaff.locator('[data-cancel-raise="product-1"]').click();
              assert.match(await officeStaff.locator('[data-staffing]').innerText(), /24,200/);
              await raise.click();
              await officeStaff.locator('[data-confirm-raise="product-1"]').click();
              await raise.waitFor({ state: 'detached' });
              assert.match(await officeStaff.locator('[data-staffing]').innerText(), /25,040/);
              await officeStaff.locator('[data-action=office]').click();
              await page.locator('[data-tool=ideas]').click();
              const pitches = await assertOfficeSubpage(page, 'ideas');
              await pitches.locator('[data-project-id="1"]').click();
              await pitches.locator('[data-project-workers]').selectOption('2');
              assert.match(await pitches.locator('[data-project-duration]').innerText(), /2/);
              assert.match(await pitches.locator('[data-project-due]').innerText(), /4/);
              await shot('staff-allocation');
              await pitches.locator('[data-action=list]').click();
              await pitches.locator('[data-action=office]').click();
              await page.locator('[data-tool=money]').click();
              const finance = await assertOfficeSubpage(page, 'money');
              await finance.locator('[data-action=buy-license]').click();
              await finance.locator('[data-action=buy-license]').waitFor({ state: 'detached' });
              await finance.locator('[data-market-page=reports]').click();
              await finance.locator('[data-market-report="2"]').waitFor();
              await shot('market-report');
              await finance.locator('[data-action=office]').click();
              for (let i = 4; i <= 30; i++) {
                await page.locator('[data-action=advance]').click();
                await page.locator(`[data-day="${i}"]`).waitFor();
                if (i === 4) {
                  const screen = await openComputer();
                  await openEdge(screen);
                  const url = screen.locator('[data-browser=address]');
                  const visit = async (text: string) => {
                    await url.fill(text);
                    await url.press('Enter');
                  };
                  await screen.locator('[data-service="job.world"]').click();
                  await screen.locator('[data-jobs-tab=staffing]').click();
                  await screen.locator('[data-worker="product-1"]').waitFor();
                  const rest = screen.locator('[data-rest="product-1"]');
                  await rest.click();
                  await rest.waitFor({ state: 'detached' });
                  assert.match(
                    await screen.locator('[data-worker="product-1"]').innerText(),
                    /今日休整|Resting today/,
                  );
                  await visit('names.world');
                  await screen.locator('[data-domain-input]').fill('qimu.top');
                  await screen.locator('[data-hosting=register]').click();
                  await screen.locator('[data-domain-lease]').waitFor();
                  await visit('cloud.world');
                  await screen.locator('[data-hosting=import]').setInputFiles({
                    name: 'home.html',
                    mimeType: 'text/html',
                    buffer: Buffer.from(
                      '<h1>小票管家</h1><p>让出差报销清单更整齐。</p><script>throw new Error("no-script")</script>',
                    ),
                  });
                  await screen.waitForFunction(() =>
                    document
                      .querySelector<HTMLTextAreaElement>('textarea[data-hosting-body]')
                      ?.value.includes('更整齐'),
                  );
                  await screen.locator('[data-hosting=publish]').click();
                  await screen.locator('[data-hosting=unpublish]').waitFor();
                  await shot('commerce-published', screen);
                  await visit('ads.world');
                  const campaign = screen.getByTestId('world-promotions');
                  await campaign.locator('select').last().selectOption('qimu.top');
                  await campaign.locator('form input[maxlength="24"]').fill('小票');
                  await campaign.getByTestId('promotion-create').click();
                  await campaign.getByTestId('promotion-stop-1').waitFor();
                  await shot('commerce-promotion', screen);
                  await visit('小票');
                  await screen.locator('[data-sponsor=search]').click();
                  const landing = screen.locator('[data-product-page]');
                  await landing.waitFor();
                  assert.match(await landing.innerText(), /更整齐/);
                  assert.doesNotMatch(await landing.innerText(), /no-script/);
                  assert.equal(await url.inputValue(), 'qimu.top');
                  await shot('commerce-product', screen);
                  await screen.close();
                }
                if (i === 10) {
                  await page.locator('[data-tool=staff]').click();
                  const chat = await assertOfficeSubpage(page, 'staff');
                  await chat.locator('[data-room=assistant]').click();
                  const editor = chat.locator('textarea');
                  await editor.fill('帮我比较一下 .com 和 .top，哪个连续用两期便宜？');
                  await editor.press('Enter');
                  await chat
                    .locator('[data-message=assistant]')
                    .filter({ hasText: 'names.world' })
                    .last()
                    .waitFor();
                  await chat.locator('[data-order-prompts]').click();
                  await chat.locator('[data-order-example=domain]').click();
                  assert.match(await editor.inputValue(), /注册/);
                  assert.equal(await chat.locator('[data-ticket]').count(), 0);
                  await editor.press('Enter');
                  await chat.locator('[data-ticket="1"] [data-delegate=authorize]').first().click();
                  const authorized = chat
                    .locator('[data-ticket="1"][data-status=authorized]')
                    .last();
                  await authorized.waitFor();
                  await authorized.locator('[data-delegate=revoke]').click();
                  await chat.locator('[data-ticket="1"][data-status=revoked]').last().waitFor();
                  await editor.fill('给项目 #3 做个官网，先出草稿');
                  await editor.press('Enter');
                  const draftCard = chat.locator('[data-draft="1"]').first();
                  await draftCard.locator('[data-delegate=publish]').waitFor();
                  await shot('delegation');
                  await draftCard.locator('[data-delegate=revise]').click();
                  await editor.fill('把官网草稿 #1 的标题改成「澄湾每日一页」');
                  await editor.press('Enter');
                  await chat.locator('[data-draft="2"] [data-delegate=publish]').first().click();
                  await chat
                    .locator('[data-draft="2"] [data-delegate=publish]')
                    .first()
                    .waitFor({ state: 'detached' });
                  await chat.locator('[data-action=office]').click();
                  await page.locator('[data-tool=history]').click();
                  const history = await assertOfficeSubpage(page, 'history');
                  await history.locator('[data-judgement]').first().waitFor();
                  const save = history.locator('[data-director-save]');
                  const limit = (name: string) =>
                    history.locator('[data-director-limit=' + name + ']');
                  assert.equal(await limit('total').inputValue(), '500');
                  assert.equal(await limit('team').inputValue(), '');
                  assert.equal(await limit('speech').inputValue(), '7');
                  await limit('speech').fill('0');
                  assert.equal(await save.isDisabled(), true);
                  await limit('speech').fill('2');
                  await save.click();
                  await history.locator('[data-director-save]:disabled').waitFor();
                  await settled();
                  assert.equal(await limit('speech').inputValue(), '2');
                  await limit('team').fill('2.5');
                  assert.equal(await save.isDisabled(), true);
                  await limit('team').fill('365');
                  await limit('world').fill('40');
                  await limit('site').fill('0');
                  await limit('daily').fill('6');
                  await save.click();
                  await history.locator('[data-director-save]:disabled').waitFor();
                  await settled();
                  await shot('director-limits');
                  await history.locator('[data-director-reset]').click();
                  await save.click();
                  await history.locator('[data-director-save]:disabled').waitFor();
                  await settled();
                  for (const name of ['total', 'team', 'world', 'site', 'daily'])
                    assert.equal(await limit(name).inputValue(), '');
                  assert.equal(await limit('speech').inputValue(), '2');
                  await shot('director');
                  await history.locator('[data-director-tab=directorTickets]').click();
                  await history.locator('[data-ticket="1"][data-status=revoked]').waitFor();
                  assert.match(
                    await history.locator('[data-draft="2"]').innerText(),
                    /澄湾每日一页/,
                  );
                  await shot('receipts');
                  await history.locator('[data-action=office]').click();
                }
                if (i === 9) {
                  const screen = await openComputer();
                  const windowHandle = await app.browserWindow(screen);
                  await windowHandle.evaluate((win) => win.setContentSize(852, 570));
                  await screen.waitForFunction(() => window.innerWidth <= 852);
                  const edge = await openEdge(screen);
                  await edge.locator('[data-service="apps.world"]').click();
                  await screen.locator('[data-shop-product="3"]').waitFor();
                  await screen.locator('[data-shop-tab=shopSales]').click();
                  const shop = screen.locator('[data-commerce="apps.world"]');
                  const filter = shop.locator('input[type=search]');
                  await filter.fill('qimu.top');
                  const item = shop.locator('[data-sale]').first();
                  await item.locator('summary').click();
                  assert.match(await item.innerText(), /更整齐/);
                  await shot('commerce-receipt', screen);
                  assert.ok(await shop.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
                  await filter.fill('zz-no-registered-order');
                  assert.equal(await shop.locator('[data-sale]').count(), 0);
                  await screen.close();
                }
              }
              const advance = page.locator('[data-action=advance]');
              assert.match(await advance.innerText(), /月末结算|Settle month/);
              await page.locator('[data-tool=ideas]').click();
              await pitches.locator('[data-project-id="1"]').click();
              await pitches.locator('[data-project-workers]').selectOption('2');
              assert.match(await pitches.locator('[data-project-due]').innerText(), /31/);
              await pitches.locator('[data-action=approve]').click();
              await pitches.locator('[data-action=office]').click();
              await advance.click();
              await page.locator('[data-day="31"]').waitFor();
              assert.match(await advance.innerText(), /第 2 月|Month 2/);
              assert.match(await advance.innerText(), /推进一天|Next day/);
              await page.locator('[data-action=market-brief]').click();
              const desk = await assertOfficeSubpage(page, 'money');
              await desk.locator('[data-market-verdict=running]').waitFor();
              const month = desk.locator('[data-market-month="30"]');
              assert.match(await month.locator('[data-monthly-payroll]').innerText(), /25,040/);
              assert.match(await desk.locator('[data-expected-payroll]').innerText(), /60.*25,400/);
              await settled();
              await shot('month');
              await desk.locator('[data-market-page=reports]').click();
              await desk.locator('[data-market-report="30"]').waitFor();
              await desk.locator('[data-action=office]').click();
              await advance.click();
              await page.locator('[data-day="32"]').waitFor();
              await page.locator('[data-tool=projects]').click();
              const delivered = await assertOfficeSubpage(page, 'projects');
              await delivered.locator('[data-project-id="1"] [data-state=sold]').waitFor();
              await delivered.locator('[data-action=office]').click();
              await page.locator('[data-tool=money]').click();
              await desk.locator('[data-market-page=months]').click();
              assert.match(await month.locator('[data-monthly-payroll]').innerText(), /25,040/);
            }
            assert.deepEqual(errors, []);
          } catch (err) {
            await shot('error');
            console.error(errors, (await page.locator('body').innerText()).slice(-700));
            throw err;
          }
        } finally {
          await app.close();
        }
      }
    } finally {
      await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
