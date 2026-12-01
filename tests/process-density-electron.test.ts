import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import electronPath from 'electron';
import { _electron as electron, type Locator, type Page } from 'playwright';
import { protocolStream } from './fixtures/model-protocol-stream.ts';
import { nativeSearchStream } from './fixtures/native-search-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { createProjectFromOpenMenu } from './fixtures/create-project.ts';
import { selectCarouselCharacter } from './fixtures/select-carousel-character.ts';
import { seedProcessDensity } from './fixtures/process-density.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';

declare const window: Window & { limea: DesktopApi };

const electronExecutable: string = electronPath as unknown as string;
const toolPreambleInstruction =
  /省略计划、进度预告和过渡语|Omit plans, progress announcements, and transition text/;

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

async function ready(page: Page) {
  page.setDefaultTimeout(12_000);
  await page.waitForFunction(
    async () => (await window.limea.getStartupState()).phase === 'shell-ready',
  );
  await page.waitForSelector('.cy-composer textarea');
  await page.waitForFunction(async () => {
    try {
      await window.limea.listModelServices();
      return true;
    } catch {
      return false;
    }
  });
}

async function launchProcessDensity(
  context: TestContext,
  directory: string,
  root: string,
  server: Server,
  { nativeSearch = false, compact = false }: { nativeSearch?: boolean; compact?: boolean } = {},
) {
  if (compact) await seedProcessDensity(directory, 'compact');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LIMEA_DISABLE_SANDBOX_SETUP: '1',
    LIMEA_USER_DATA_DIR: directory,
    LIMEA_SKIP_FIRST_LAUNCH: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;

  const launch = once(server.listen(0, '127.0.0.1'), 'listening').then(() =>
    electron.launch({ executablePath: electronExecutable, args: [resolve('.')], env }),
  );
  context.after(async () => {
    try {
      const application = await launch.catch(() => undefined);
      await application?.close();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      const child = relative(resolve(tmpdir()), resolve(directory));
      assert.ok(
        child.startsWith('limea-process-density-') && !child.startsWith('..') && !isAbsolute(child),
      );
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });

  const application = await launch;
  const page = await application.firstWindow();
  await ready(page);
  assert.equal(
    (await page.evaluate(() => window.limea.getAppearanceSettings())).processDensity,
    compact ? 'compact' : 'standard',
  );
  await page.evaluate(
    async ({ baseURL, nativeSearch }) => {
      const providerId = nativeSearch ? 'deepseek' : 'minimax-cn';
      const apiModelId = nativeSearch ? 'deepseek-v4-pro' : 'MiniMax-M3';
      const channel = (await window.limea.listModelServices())
        .flatMap((vendor) => vendor.channels)
        .find((item) => item.providerId === providerId)!;
      const model = channel.models.find((item) => item.apiModelId === apiModelId)!;
      await window.limea.saveModelSettings({
        name: 'Density',
        providerId,
        protocol: nativeSearch ? 'responses' : 'chat-completions',
        baseURL,
        makeActive: true,
        apiKey: 'density-test-only',
        defaultOfferingId: model.offeringId,
        models: [
          {
            offeringId: model.offeringId,
            settings: { maxOutputTokens: 128 },
            ...(nativeSearch ? { metadata: { nativeWebSearch: true } } : {}),
          },
        ],
      });
    },
    { baseURL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1', nativeSearch },
  );
  await page.reload();
  await ready(page);
  await application.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await page.getByRole('button', { name: /^选择目录:/ }).click();
  await createProjectFromOpenMenu(page);
  return page;
}

function planStream(callId: string, active: number) {
  return readProtocolStream(
    'chat-completions',
    {
      items: Array.from({ length: 10 }, (_, index) => ({
        content:
          index === 0 ? '读取项目文件' : index === 9 ? '搜索文档' : '准备第 ' + (index + 1) + ' 步',
        status: index === active ? 'in_progress' : index < active ? 'completed' : 'pending',
      })),
    },
    { name: 'Todo', callId },
  );
}

test(
  '精简过程将状态和成功计数放在同一行，展开时间线查看具体操作和失败，详细模式可查看中间正文',
  { timeout: 90_000 },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-process-density-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    await writeFile(join(root, 'notes.txt'), 'hello\n');
    await writeFile(join(root, 'readme.md'), '# readme\n');

    const finalText = ['全部完成🌱'];
    const partialFinal = protocolStream('chat-completions', { chunks: finalText, finish: false });
    const steps = [
      protocolStream('chat-completions', { chunks: ['先整理计划'], finish: false }) +
        planStream('todo-1', 0),
      readProtocolStream('chat-completions', { file_path: 'notes.txt' }, { callId: 'read-1' }),
      planStream('todo-2', 9),
      readProtocolStream(
        'chat-completions',
        { file_path: join(root, 'notes.txt') },
        { callId: 'read-2' },
      ),
      readProtocolStream(
        'chat-completions',
        { items: [{ content: '无效更新', status: 'invalid' }] },
        { name: 'Todo', callId: 'todo-invalid' },
      ),
      readProtocolStream(
        'chat-completions',
        { pattern: '**/*.md' },
        { name: 'Glob', callId: 'glob-1' },
      ),
      planStream('todo-3', 10),
      protocolStream('chat-completions', { chunks: finalText }),
      readProtocolStream(
        'chat-completions',
        { items: [{ content: '另一条无效更新', status: 'invalid' }] },
        { name: 'Todo', callId: 'todo-only-failure' },
      ),
      protocolStream('chat-completions', { chunks: ['没有成功更新'] }),
      planStream('todo-only-success', 10),
      protocolStream('chat-completions', { chunks: ['仅更新计划'] }),
      protocolStream('chat-completions', { chunks: ['详细模式正文'] }),
    ];
    const startCompactResponse = gate();
    const startDetailedResponse = gate();
    const afterFirstRead = gate();
    const afterFailedUpdate = gate();
    const finishFinal = gate();
    context.after(() => {
      startCompactResponse.open();
      startDetailedResponse.open();
      afterFirstRead.open();
      afterFailedUpdate.open();
      finishFinal.open();
    });
    const requestPrompts: boolean[] = [];
    const server = createServer(async (incoming, response) => {
      const body = Buffer.concat(await Array.fromAsync(incoming)).toString('utf8');
      const index = requestPrompts.push(toolPreambleInstruction.test(body)) - 1;
      if (index === 0) await startCompactResponse.promise;
      if (index === 2) await afterFirstRead.promise;
      if (index === 6) await afterFailedUpdate.promise;
      if (index === steps.length - 1) await startDetailedResponse.promise;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const stream = steps[Math.min(index, steps.length - 1)]!;
      if (index === 7) {
        response.write(partialFinal);
        await finishFinal.promise;
        response.end(stream.slice(partialFinal.length));
      } else {
        response.end(stream);
      }
    });
    const page = await launchProcessDensity(context, directory, root, server, { compact: true });
    await page.locator('.cy-composer textarea').fill('整理一下');
    await page.locator('.cy-composer textarea').press('Enter');

    const assistant = page.locator('.chat-message-row[data-role="assistant"]');
    const processRows = assistant.locator('.chat-process-trigger, .chat-process-summary');
    const generating = page.locator('.chat-thinking');
    const compactWaiting = page.locator('.chat-process-summary.chat-activity');
    await compactWaiting.locator('[data-animation="grid"][data-animated]').waitFor();
    await compactWaiting.getByText('正在生成', { exact: true }).waitFor();
    assert.match(
      await compactWaiting.locator('.chat-activity-time').innerText(),
      /^已运行 \d+ 秒$/,
    );
    assert.ok(
      await compactWaiting.evaluate((row) => {
        const status = row.querySelector('.chat-activity-text')!.getBoundingClientRect();
        const elapsed = row.querySelector('.chat-activity-time')!.getBoundingClientRect();
        return Math.abs(status.right - elapsed.left) <= 1;
      }),
      '没有计数时耗时应紧跟状态',
    );
    assert.equal(await compactWaiting.locator('.chat-process-chevron').count(), 0);
    assert.equal(await compactWaiting.locator('.chat-activity-counts').count(), 0);
    assert.equal(await processRows.count(), 1);
    assert.equal(await generating.count(), 0, '精简模式首包前只有一个状态行');
    startCompactResponse.open();

    const plan = page.locator('.chat-plan');
    const active = plan.locator('.chat-plan-item[data-state="active"]');
    const activity = page.locator('.chat-process-trigger.chat-activity');
    const indicator = activity.locator('.chat-activity-icon');
    const status = activity.locator('.chat-activity-text');
    const counts = activity.locator('.chat-activity-counts');
    const timeline = page.locator('.chat-process-timeline');
    await counts.filter({ hasText: '已读取 1 个文件' }).waitFor();
    await status.filter({ hasText: /^正在生成$/ }).waitFor();
    assert.equal(await processRows.count(), 1);
    assert.equal(requestPrompts[0], true, '精简模式下发工具时应加入系统提示');
    assert.equal(await plan.locator('.chat-plan-title').innerText(), '还剩 10 步');
    assert.equal(await active.innerText(), '读取项目文件');
    assert.equal(await activity.getAttribute('aria-expanded'), 'false');
    assert.equal(await timeline.count(), 0);
    await indicator.and(page.locator('[data-animation="grid"][data-animated]')).waitFor();
    assert.equal(await indicator.getAttribute('aria-hidden'), 'true');
    const gridRoute = await indicator.evaluate(async (icon) => {
      const cells = [...icon.querySelectorAll('.chat-activity-grid-cell')];
      const animations = icon.getAnimations({ subtree: true });
      for (const animation of animations) animation.pause();
      await Promise.all(animations.map((animation) => animation.ready));
      const brightest = Array.from({ length: 17 }, (_, index) => {
        for (const animation of animations) animation.currentTime = index * 240;
        return cells.findIndex((cell) => Number(getComputedStyle(cell).opacity) > 0.98);
      });
      for (const animation of animations) animation.play();
      return brightest;
    });
    assert.deepEqual(gridRoute, [6, 3, 0, 1, 4, 7, 8, 5, 2, 5, 8, 7, 4, 1, 0, 3, 6]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(
      await indicator.evaluate((icon) => icon.getAnimations({ subtree: true }).length),
      0,
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    afterFirstRead.open();

    await counts.filter({ hasText: '已读取 1 个文件，已搜索 1 次文件' }).waitFor();
    await status.filter({ hasText: /^正在生成$/ }).waitFor();
    const activityLayout = await activity.evaluate((row) => {
      const status = row.querySelector<HTMLElement>('.chat-activity-text')!;
      const counts = row.querySelector<HTMLElement>('.chat-activity-counts')!;
      const elapsed = row.querySelector<HTMLElement>('.chat-activity-time')!;
      const arrow = row.querySelector<SVGElement>('.chat-process-chevron')!;
      const parts = [status, elapsed, arrow];
      const initialWidths = parts.map((part) => part.getBoundingClientRect().width);
      const rowBounds = row.getBoundingClientRect();
      const wideElapsed = elapsed.getBoundingClientRect();
      const wideArrow = arrow.getBoundingClientRect();
      const countText = document.createRange();
      countText.selectNodeContents(counts);
      const wideCounts = countText.getBoundingClientRect();
      const elapsedFollowsCounts = Math.abs(wideCounts.right - wideElapsed.left) <= 1;
      const arrowFollowsElapsed =
        Math.abs(
          wideArrow.left - wideElapsed.right - parseFloat(getComputedStyle(row).columnGap),
        ) <= 1;
      const wideHasSpareSpace = rowBounds.right - wideArrow.right > 24;
      const occupiedWidth = wideArrow.right - rowBounds.left;
      const countsWidth = counts.getBoundingClientRect().width;
      const originalWidth = row.style.inlineSize;
      // 固定区域按实际字体测量，让中间计数只余 24 像素，避免依赖测试机的窗口和字体。
      row.style.inlineSize = `${occupiedWidth - countsWidth + 24}px`;
      try {
        const bounds = row.getBoundingClientRect();
        const statusBounds = status.getBoundingClientRect();
        const elapsedBounds = elapsed.getBoundingClientRect();
        const arrowBounds = arrow.getBoundingClientRect();
        const countsBounds = counts.getBoundingClientRect();
        const centerY = (rect: DOMRect) => rect.top + rect.height / 2;
        return {
          elapsedFollowsCounts,
          arrowFollowsElapsed,
          wideHasSpareSpace,
          countsEllipsized:
            counts.clientWidth > 0 &&
            counts.scrollWidth > counts.clientWidth &&
            getComputedStyle(counts).textOverflow === 'ellipsis',
          fixedPartsFit: [statusBounds, elapsedBounds, arrowBounds].every(
            (rect, index) =>
              Math.abs(rect.width - initialWidths[index]!) <= 1 &&
              rect.left >= bounds.left - 1 &&
              rect.right <= bounds.right + 1 &&
              Math.abs(centerY(rect) - centerY(bounds)) <= 1,
          ),
          partsInOrder:
            statusBounds.right <= countsBounds.left + 1 &&
            Math.abs(countsBounds.right - elapsedBounds.left) <= 1 &&
            elapsedBounds.right <= arrowBounds.left + 1,
        };
      } finally {
        row.style.inlineSize = originalWidth;
      }
    });
    assert.deepEqual(activityLayout, {
      elapsedFollowsCounts: true,
      arrowFollowsElapsed: true,
      wideHasSpareSpace: true,
      countsEllipsized: true,
      fixedPartsFit: true,
      partsInOrder: true,
    });
    assert.equal(await plan.locator('.chat-plan-title').innerText(), '还剩 1 步');
    const rowBounds = await activity.boundingBox();
    const planBounds = await plan.boundingBox();
    assert.ok(rowBounds && planBounds && planBounds.y >= rowBounds.y + rowBounds.height);
    assert.equal(await active.innerText(), '搜索文档');
    assert.equal(await active.locator('.text-shimmer').count(), 1);
    assert.equal(
      await active.evaluate((item) => {
        const list = item.closest('.chat-plan-list')!;
        const itemBox = item.getBoundingClientRect();
        const listBox = list.getBoundingClientRect();
        return (
          list.scrollTop > 0 && itemBox.top >= listBox.top && itemBox.bottom <= listBox.bottom + 1
        );
      }),
      true,
      '进行中的最后一项应自动滚进卡片视口',
    );
    assert.equal(await page.locator('.chat-process-pinned .chat-tool').count(), 0);
    assert.equal(await page.getByText('先整理计划', { exact: true }).count(), 0);
    assert.doesNotMatch(await activity.innerText(), /notes\.txt|\*\*\/\*\.md|未成功/);
    if (process.env.LIMEA_DENSITY_SHOT)
      await assistant.first().screenshot({
        path: process.env.LIMEA_DENSITY_SHOT.replace('.png', '-running.png'),
      });
    await activity.press('Enter');
    await timeline.locator('.chat-tool[data-renderer="search"]').waitFor();
    assert.equal(await plan.isVisible(), true);
    await activity.press('Enter');
    await timeline.waitFor({ state: 'hidden' });
    assert.equal(await plan.isVisible(), true, '收起时间线时仍显示计划卡');
    for (const { label, animation, duration } of [
      { label: '莫比乌斯环', animation: 'mobius', duration: 2400 },
      { label: '圆环', animation: 'ring', duration: 900 },
    ]) {
      await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
      await page.getByRole('button', { name: '外观', exact: true }).click();
      const select = page.getByRole('combobox', { name: '活动动画', exact: true });
      if (animation === 'mobius') assert.equal(await select.innerText(), '九宫格');
      await select.click();
      await page.getByRole('option', { name: label, exact: true }).click();
      await page.waitForFunction(
        async (value) => (await window.limea.getAppearanceSettings()).processAnimation === value,
        animation,
      );
      await page.getByRole('button', { name: '返回工作区', exact: true }).click();
      await indicator.and(page.locator(`[data-animation="${animation}"][data-animated]`)).waitFor();
      assert.deepEqual(
        await indicator.evaluate((icon) =>
          icon
            .getAnimations({ subtree: true })
            .filter(
              (motion) =>
                motion instanceof CSSAnimation && motion.animationName.startsWith('chat-activity-'),
            )
            .map((motion) => motion.effect?.getTiming().duration),
        ),
        [duration],
      );
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(
        await indicator.evaluate((icon) =>
          icon
            .getAnimations({ subtree: true })
            .some(
              (motion) =>
                motion instanceof CSSAnimation && motion.animationName.startsWith('chat-activity-'),
            ),
        ),
        false,
      );
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    }
    afterFailedUpdate.open();

    await assistant.getByText(finalText[0]!, { exact: true }).waitFor();
    await status.filter({ hasText: /^正在回复$/ }).waitFor();
    assert.equal(await activity.count(), 1, '模型仍在运行时正文应已流式显示');
    finishFinal.open();
    const firstTurn = assistant.filter({ hasText: finalText[0]! });
    const worked = firstTurn.getByRole('button', { name: /^已工作/ });
    const summary = firstTurn.locator('.chat-summary');
    await worked.and(page.locator('[aria-expanded="false"]')).waitFor();
    assert.equal(await plan.count(), 0);
    assert.equal(await activity.count(), 0);
    assert.equal(await summary.count(), 0);
    assert.equal(await timeline.count(), 0);
    const failedTodo = '.chat-tool[data-renderer="todo"][data-status="failed"]';
    assert.equal(await page.locator(failedTodo).count(), 0);
    if (process.env.LIMEA_DENSITY_SHOT)
      await firstTurn.screenshot({ path: process.env.LIMEA_DENSITY_SHOT });

    await worked.click();
    await summary.and(page.locator('button[aria-expanded="false"]')).waitFor();
    assert.equal(
      await summary.locator('.chat-summary-text').innerText(),
      '已完成 10/10 步 · 读取 1 个文件，搜索 1 次文件',
    );
    assert.equal(await timeline.count(), 0);
    if (process.env.LIMEA_DENSITY_SHOT)
      await firstTurn.screenshot({
        path: process.env.LIMEA_DENSITY_SHOT.replace('.png', '-summary.png'),
        animations: 'disabled',
      });
    await summary.press('Enter');
    await timeline.locator(failedTodo).waitFor();
    await timeline.locator('.chat-tool[data-renderer="search"]').waitFor();
    assert.equal(await timeline.getByText('先整理计划', { exact: true }).count(), 0);
    assert.deepEqual(
      await timeline
        .locator('.chat-tool')
        .evaluateAll((tools) => tools.map((tool) => tool.getAttribute('data-renderer'))),
      ['read', 'read', 'todo', 'search'],
    );
    if (process.env.LIMEA_DENSITY_SHOT)
      await firstTurn.screenshot({
        path: process.env.LIMEA_DENSITY_SHOT.replace('.png', '-expanded.png'),
        animations: 'disabled',
      });
    await worked.press('Enter');
    await summary.waitFor({ state: 'hidden' });
    await worked.click();
    await timeline.locator(failedTodo).waitFor();
    await summary.click();
    await timeline.waitFor({ state: 'hidden' });
    await worked.click();

    await page.locator('.cy-composer textarea').fill('再试一次');
    await page.locator('.cy-composer textarea').press('Enter');
    const failedTurn = assistant.filter({ hasText: '没有成功更新' });
    const failedWorked = failedTurn.getByRole('button', { name: /^已工作/ });
    await failedWorked.waitFor();
    assert.equal(await failedTurn.locator(failedTodo).count(), 0);
    await failedWorked.click();
    const failedSummary = failedTurn.getByRole('button', { name: /^查看过程/ });
    await failedSummary.waitFor();
    assert.equal(await failedTurn.locator(failedTodo).count(), 0);
    await failedSummary.click();
    await failedTurn.locator('.chat-process-timeline').locator(failedTodo).waitFor();

    await page.locator('.cy-composer textarea').fill('只更新待办');
    await page.locator('.cy-composer textarea').press('Enter');
    const planOnly = assistant.filter({ hasText: '仅更新计划' });
    const planOnlyWorked = planOnly.getByRole('button', { name: /^已工作/ });
    await planOnlyWorked.and(page.locator('[aria-expanded="false"]')).waitFor();
    assert.equal(await planOnly.locator('.chat-summary').count(), 0);
    await planOnlyWorked.press('Enter');
    await planOnly.locator('.chat-summary').getByText('已完成 10/10 步', { exact: true }).waitFor();
    assert.equal(await planOnly.locator('button.chat-summary').count(), 0);
    assert.equal(await planOnly.locator('.chat-process-timeline').count(), 0);

    await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    await page.locator('[aria-labelledby="process-density-title"]').click();
    await page.getByRole('option', { name: '详细', exact: true }).click();
    await page.waitForFunction(
      async () => (await window.limea.getAppearanceSettings()).processDensity === 'detailed',
    );
    await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    const trigger = firstTurn.locator('.chat-process-trigger');
    await trigger.waitFor();
    if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
    await firstTurn.locator('.chat-tool[data-renderer="todo"]').first().waitFor();
    await firstTurn.getByText('先整理计划', { exact: true }).waitFor();
    assert.equal(
      await page.locator('.chat-summary, .chat-plan, .chat-process-timeline').count(),
      0,
    );
    assert.equal(await firstTurn.locator('.chat-tool').count(), 7);

    await page.locator('.cy-composer textarea').fill('验证详细模式');
    await page.locator('.cy-composer textarea').press('Enter');
    await generating.locator('[data-animation="ring"][data-animated]').waitFor();
    startDetailedResponse.open();
    await assistant.getByText('详细模式正文', { exact: true }).waitFor();
    await generating.waitFor({ state: 'hidden' });
    assert.equal(requestPrompts.at(-1), false, '详细模式沿用原有系统提示');
    await page.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });

    await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    await page.getByRole('button', { name: '恢复全部外观默认值', exact: true }).click();
    await page.waitForFunction(async () => {
      const appearance = await window.limea.getAppearanceSettings();
      return appearance.processAnimation === 'grid' && appearance.processDensity === 'standard';
    });
    assert.equal(
      await page.getByRole('combobox', { name: '活动动画', exact: true }).innerText(),
      '九宫格',
    );
  },
);

test(
  '只有原生搜索时也展示精简活动和摘要，晚于正文的完成事件计入',
  { timeout: 90_000 },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-process-density-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    const search = nativeSearchStream({ completeAfterText: true });
    const finishSearch = gate();
    context.after(() => finishSearch.open());
    let receivedHostedSearch = false;
    let receivedPreambleInstruction = false;
    const server = createServer(async (incoming, response) => {
      let body = '';
      for await (const chunk of incoming) body += chunk.toString();
      const request = JSON.parse(body) as { tools: { type: string }[] };
      receivedHostedSearch = request.tools.some((tool) => tool.type.startsWith('web_search'));
      receivedPreambleInstruction = toolPreambleInstruction.test(body);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(search.started);
      await finishSearch.promise;
      response.end(search.remaining);
    });
    const page = await launchProcessDensity(context, directory, root, server, {
      compact: true,
      nativeSearch: true,
    });
    await page.locator('.cy-composer textarea').fill('搜索资料');
    await page.locator('.cy-composer textarea').press('Enter');

    const activity = page.locator('.chat-process-trigger.chat-activity');
    await activity.getByText('正在搜索网页', { exact: true }).waitFor();
    assert.equal(receivedHostedSearch, true);
    assert.equal(receivedPreambleInstruction, true);
    assert.equal(await activity.locator('.chat-activity-counts').count(), 0);
    assert.equal(await activity.getAttribute('aria-expanded'), 'false');
    finishSearch.open();

    const summary = page.locator('.chat-summary');
    const worked = page.getByRole('button', { name: /^已工作/ });
    await worked.and(page.locator('[aria-expanded="false"]')).waitFor();
    assert.equal(await summary.count(), 0);
    await page.locator('.chat-assistant-content').getByText('结果', { exact: true }).waitFor();
    const source = page.locator('.chat-native-sources').getByRole('link', { name: /官方来源/ });
    assert.equal(await source.getAttribute('href'), 'https://example.com/source');
    await worked.click();
    await summary.getByText('搜索 1 次网页', { exact: true }).waitFor();
    assert.equal(await page.locator('.chat-process-timeline').count(), 0);
    await summary.click();
    const searchRow = page.locator('.chat-process-timeline .chat-native-search');
    await searchRow.getByText('已完成', { exact: true }).waitFor();
    assert.equal(await searchRow.count(), 1);
    assert.equal(await page.locator('.chat-process-timeline .chat-tool').count(), 0);
  },
);

test(
  'Chat 和 Learn 的交互卡可直接操作，完成后的问答和抽查记录收进第二层',
  { timeout: 90_000 },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-process-density-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    const answerText = '这轮学习已完成';
    const streams = [
      readProtocolStream(
        'chat-completions',
        {
          questions: [
            {
              id: 'topic',
              question: '想聊什么？',
              type: 'single',
              options: [{ label: '函数' }, { label: '对象' }],
            },
          ],
        },
        { name: 'Ask', callId: 'chat-ask' },
      ),
      protocolStream('chat-completions', { chunks: ['收到，开始聊函数'] }),
      readProtocolStream(
        'chat-completions',
        {
          questions: [
            {
              id: 'object',
              question: '哪个是对象？',
              type: 'single',
              options: [{ label: '有属性的值' }, { label: '数字字面量' }],
            },
          ],
        },
        { name: 'PopQuiz', callId: 'learn-quiz' },
      ),
    ];
    let requests = 0;
    const server = createServer(async (incoming, response) => {
      const body = Buffer.concat(await Array.fromAsync(incoming)).toString('utf8');
      const step = requests++;
      if (step === 3) {
        const { messages } = JSON.parse(body) as { messages: { role: string; content: string }[] };
        const submitted = messages.findLast((message) => message.role === 'tool');
        const { quizId } = JSON.parse(submitted?.content ?? '{}') as { quizId?: string };
        if (!quizId) {
          response.writeHead(400).end('Missing quiz answer');
          return;
        }
        streams.push(
          readProtocolStream(
            'chat-completions',
            {
              action: 'grade',
              quizId,
              grades: [{ id: 'object', verdict: 'correct', explanation: '对象可以有属性。' }],
            },
            { name: 'PopQuiz', callId: 'learn-grade' },
          ),
          protocolStream('chat-completions', { chunks: [answerText] }),
        );
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(streams[step]);
    });
    const page = await launchProcessDensity(context, directory, root, server, { compact: true });
    const workspace = () => page.locator('.workspace-root:visible');
    const switchTo = async (name: 'Chat' | 'Learn') => {
      await workspace().locator('.cy-mode-switch').getByText(name, { exact: true }).click();
      await page
        .locator(`.workspace-root[data-conversation-mode="${name.toLowerCase()}"]:visible`)
        .waitFor();
    };
    const send = async (prompt: string) => {
      const input = workspace().locator('.cy-composer textarea');
      await input.fill(prompt);
      await input.press('Enter');
    };
    const submit = async (question: string) => {
      const card = workspace().locator('.ask-card');
      const options = card.getByRole('group', { name: question, exact: true });
      await options.waitFor();
      await workspace()
        .locator('.chat-activity-text')
        .filter({ hasText: /^等待回答$/ })
        .waitFor();
      assert.equal(await workspace().locator('.chat-process-timeline').count(), 0);
      await options.getByRole('radio').first().check();
      await card.getByRole('button', { name: '提交', exact: true }).click();
    };
    const openHistory = async (responseText: string, renderer: string) => {
      const turn = workspace().locator('.chat-message-row[data-role="assistant"]');
      const worked = turn.getByRole('button', { name: /^已工作/, expanded: false });
      await worked.waitFor();
      const answer = turn
        .locator('.chat-assistant-content')
        .getByText(responseText, { exact: true });
      await answer.waitFor();
      const history = turn.locator(renderer);
      await history.waitFor({ state: 'hidden' });
      await worked.click();
      const summary = turn.getByRole('button', { name: /^查看过程/, expanded: false });
      await summary.waitFor();
      assert.equal(await history.count(), 0);
      await summary.click();
      return turn.locator('.chat-process-timeline');
    };

    await switchTo('Chat');
    await send('先向我确认聊天主题');
    await submit('想聊什么？');
    const askRow = '[data-renderer="ask"]';
    const chatHistory = await openHistory('收到，开始聊函数', askRow);
    await chatHistory.locator(askRow).locator('.chat-tool-trigger').click();
    await chatHistory.locator('.ask-history').getByText('函数', { exact: true }).waitFor();

    await page.evaluate(() => window.limea.characterLibrary({ type: 'create', name: '学习搭档' }));
    await switchTo('Learn');
    await selectCarouselCharacter(workspace(), '学习搭档');
    await send('请抽查我对对象的理解');
    await submit('哪个是对象？');
    const review = workspace().locator('.quiz-review-card');
    const resume = review.getByRole('button', { name: '继续学习', exact: true });
    await resume.waitFor();
    await workspace()
      .locator('.chat-activity-text')
      .filter({ hasText: /^等待继续学习$/ })
      .waitFor();
    assert.equal(await workspace().locator('.chat-process-timeline').count(), 0);
    assert.equal(requests, 4);
    await resume.click();
    await review.waitFor({ state: 'hidden' });

    const quizRow = '[data-renderer="pop-quiz"]';
    const gradeRow = '[data-renderer="pop-quiz-grading"]';
    const learnHistory = await openHistory(answerText, `${quizRow}, ${gradeRow}`);
    assert.equal(await learnHistory.locator(quizRow).count(), 1);
    await learnHistory.locator(gradeRow).locator('.chat-tool-trigger').click();
    await learnHistory.getByText('对象可以有属性。', { exact: true }).waitFor();
    assert.equal(requests, 5);
  },
);

test(
  '标准档先流式显示普通文字，按工具分组，收起过程时保留已显示的答复',
  { timeout: 90_000 },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-process-density-'));
    const root = join(directory, 'workspace');
    await mkdir(root);
    await writeFile(join(root, 'notes.txt'), '笔记内容\n');
    await writeFile(join(root, 'reference.md'), '参考内容\n');

    const prompt = '核对笔记和引用';
    const firstNote = '我先读取笔记和引用。';
    const secondNote = '我再核对一遍笔记。';
    const answerStart = '两份文件均已核对。';
    const answer = answerStart + '没有发现缺项。';
    const firstTool = gate();
    const finishFirstTools = gate();
    const secondTool = gate();
    const finishAnswer = gate();
    const finishInterrupted = gate();
    context.after(() => {
      firstTool.open();
      finishFirstTools.open();
      secondTool.open();
      finishAnswer.open();
      finishInterrupted.open();
    });

    const protocol = 'chat-completions';
    const read = (file: string, callId: string, chatToolIndex = 0, finish = true) =>
      readProtocolStream(protocol, { file_path: file }, { callId, chatToolIndex, finish });
    const secondRead = read('reference.md', 'reference', 1);
    const secondReadPartial = read('reference.md', 'reference', 1, false);
    const finalPartial = protocolStream(protocol, { chunks: [answerStart], finish: false });
    const finalStream = protocolStream(protocol, {
      chunks: [answerStart, '没有发现缺项。'],
    });
    const requestPrompts: unknown[][] = [];
    const server = createServer(async (incoming, response) => {
      const body = Buffer.concat(await Array.fromAsync(incoming)).toString('utf8');
      const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] };
      const instructions = messages
        .filter(({ role }) => role === 'system' || role === 'developer')
        .map(({ content }) => content);
      const step = requestPrompts.push(instructions) - 1;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      switch (step) {
        case 0:
          response.write(protocolStream(protocol, { chunks: [firstNote], finish: false }));
          await firstTool.promise;
          response.write(read('notes.txt', 'notes-first', 0, false) + secondReadPartial);
          await finishFirstTools.promise;
          response.end(secondRead.slice(secondReadPartial.length));
          break;
        case 1:
          response.write(protocolStream(protocol, { chunks: [secondNote], finish: false }));
          await secondTool.promise;
          response.end(read('notes.txt', 'notes-second'));
          break;
        case 2:
          response.write(finalPartial);
          await finishAnswer.promise;
          response.end(finalStream.slice(finalPartial.length));
          break;
        case 3:
          response.end(protocolStream(protocol, { chunks: ['详细档对照答复'] }));
          break;
        case 4:
          response.end(read('notes.txt', 'notes-without-preamble'));
          break;
        case 5:
          response.write(
            protocolStream(protocol, { chunks: ['中断前的文字保留。'], finish: false }),
          );
          await finishInterrupted.promise;
          response.end();
          break;
        default:
          response.end(protocolStream(protocol, { chunks: ['多余请求'] }));
      }
    });
    const page = await launchProcessDensity(context, directory, root, server);
    const composer = page.locator('.cy-composer textarea');
    const turn = page.locator('.chat-message-row[data-role="assistant"]').first();
    const groupSelector = '.chat-process[data-density="standard"][data-standard-group]';
    const groups = turn.locator(groupSelector);
    const summary = turn.locator(
      '.chat-process[data-density="standard"]:not([data-standard-group])',
    );
    const preamble = turn.getByText(firstNote, { exact: true });
    const nextPreamble = turn.getByText(secondNote, { exact: true });
    const order = () =>
      turn
        .locator('.chat-assistant-content[data-part-id], ' + groupSelector)
        .evaluateAll((items) =>
          items.map((item) =>
            item.hasAttribute('data-standard-group') ? '过程组件' : item.textContent,
          ),
        );
    const expectCompletedCounts = async (row: Locator) => {
      const counts = '.chat-activity-body > .chat-activity-counts:first-child';
      await row
        .locator(counts)
        .filter({ hasText: /^读取 2 个文件$/ })
        .waitFor();
      assert.match(
        (await row.locator(counts + ' + .chat-activity-time').innerText()).trim(),
        /^(?:·\s*)?\d+ 秒$/,
      );
      assert.equal(await row.locator('.chat-activity-text, .chat-activity-icon').count(), 0);
    };

    await composer.fill(prompt);
    await composer.press('Enter');
    await preamble.waitFor();
    const workingStatus = turn.locator('.chat-standard-avatar').getByRole('status');
    await workingStatus.getByText('正在工作', { exact: true }).waitFor();
    await workingStatus.locator('[data-animation="ring"]').waitFor();
    assert.equal(await groups.count(), 0, '工具增量尚未到达时应已显示文字');
    assert.equal(await summary.count(), 0);
    assert.ok(requestPrompts[0]?.length, '对照系统提示应来自真实模型请求');
    assert.doesNotMatch(JSON.stringify(requestPrompts[0]), toolPreambleInstruction);

    firstTool.open();
    const firstStatus = groups.first().locator('.chat-process-trigger');
    await firstStatus.waitFor();
    assert.doesNotMatch(
      await firstStatus.innerText(),
      /正在读取|读取 [12] 个文件|已完成/,
      '仅收到工具参数时还没有执行工具',
    );
    assert.deepEqual(await order(), [firstNote, '过程组件']);
    finishFirstTools.open();

    await nextPreamble.waitFor();
    await expectCompletedCounts(firstStatus);
    assert.deepEqual(await order(), [firstNote, '过程组件', secondNote]);
    secondTool.open();

    const finalBlock = turn.locator('.chat-assistant-content[data-part-id]').filter({
      has: page.getByText(answerStart, { exact: true }),
    });
    await finalBlock.waitFor();
    const finalNode = await finalBlock.elementHandle();
    assert.ok(finalNode);
    assert.equal(await summary.count(), 0, '收到正文增量时还不能收起这轮过程');
    assert.deepEqual(await order(), [firstNote, '过程组件', secondNote, '过程组件', answerStart]);
    await firstStatus.focus();
    finishAnswer.open();

    const summaryTrigger = summary.locator(':scope > .chat-process-trigger');
    await summaryTrigger.and(page.locator('[aria-expanded="false"]')).waitFor();
    await expectCompletedCounts(summaryTrigger);
    await workingStatus.waitFor({ state: 'hidden' });
    assert.equal(
      await summaryTrigger.evaluate((button) => document.activeElement === button),
      true,
      '自动折叠移除过程按钮时应将键盘焦点交给汇总按钮',
    );
    assert.equal(await preamble.count(), 0);
    assert.equal(await nextPreamble.count(), 0);
    assert.equal(
      await finalNode.evaluate(
        (node, expected) => node.isConnected && node.textContent === expected,
        answer,
      ),
      true,
      '折叠前序过程时应保留已显示的答复节点',
    );
    await summaryTrigger.click();
    await preamble.waitFor();
    assert.deepEqual(await order(), [firstNote, '过程组件', secondNote, '过程组件', answer]);

    await page.reload();
    await ready(page);
    const session = page.locator('.sidebar-project-session').filter({
      has: page.locator('.sidebar-session-title').filter({ hasText: prompt }),
    });
    if (!(await summaryTrigger.isVisible())) await session.click();
    await summaryTrigger.and(page.locator('[aria-expanded="false"]')).waitFor();
    await expectCompletedCounts(summaryTrigger);
    await summaryTrigger.click();
    await preamble.waitFor();
    assert.deepEqual(await order(), [firstNote, '过程组件', secondNote, '过程组件', answer]);

    const changeDensity = async (density: 'standard' | 'detailed') => {
      await page.getByRole('button', { name: '打开设置', exact: true }).first().click();
      await page.getByRole('button', { name: '外观', exact: true }).click();
      await page.locator('[aria-labelledby="process-density-title"]').click();
      await page
        .getByRole('option', { name: density === 'standard' ? '标准' : '详细', exact: true })
        .click();
      await page.waitForFunction(
        async (value) => (await window.limea.getAppearanceSettings()).processDensity === value,
        density,
      );
      await page.getByRole('button', { name: '返回工作区', exact: true }).click();
    };
    await changeDensity('detailed');
    await composer.fill('对照详细档提示词');
    await composer.press('Enter');
    await page.getByText('详细档对照答复', { exact: true }).waitFor();
    await page.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(requestPrompts.length, 4);
    const standardPrompt = JSON.stringify(requestPrompts[0]);
    const detailedPrompt = JSON.stringify(requestPrompts[3]);
    const todoPlan = /开工前先用 Todo|Before starting work, use Todo/;
    const todoProgress =
      /一项待办完成并通过 Todo 更新后|After finishing a todo item and updating Todo/;
    assert.match(standardPrompt, todoPlan);
    assert.match(standardPrompt, todoProgress);
    assert.doesNotMatch(detailedPrompt, todoPlan);
    assert.doesNotMatch(detailedPrompt, todoProgress);

    await changeDensity('standard');
    await composer.fill('这次直接读取文件');
    await composer.press('Enter');
    const interruptedTurn = page.locator('.chat-message-row[data-role="assistant"]').last();
    const partialAnswer = interruptedTurn.getByText('中断前的文字保留。', { exact: true });
    await partialAnswer.waitFor();
    const stoppedGroupTrigger = interruptedTurn.locator(groupSelector + ' .chat-process-trigger');
    await stoppedGroupTrigger.focus();
    await partialAnswer.click();
    assert.equal(
      await stoppedGroupTrigger.evaluate((button) => document.activeElement === button),
      false,
    );
    await page.getByRole('button', { name: '停止', exact: true }).dispatchEvent('click');
    const interruptedHeader = interruptedTurn
      .locator('.chat-process[data-interrupted]')
      .locator(':scope > .chat-process-trigger');
    await interruptedHeader.getByText('已中断', { exact: true }).waitFor();
    assert.equal(
      await interruptedHeader.evaluate((button) => document.activeElement === button),
      false,
      '用户点击正文离开过程按钮后，收尾不应抢走焦点',
    );
    await partialAnswer.waitFor();
    assert.equal(requestPrompts.length, 6);
    finishInterrupted.open();
  },
);
