import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { protocolStream, stripRuntimeNotices } from './fixtures/model-protocol-stream.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
declare const window: Window & { limea: DesktopApi };

async function createProfile(prefix: string) {
  const profile = await mkdtemp(join(tmpdir(), prefix));
  // Packaged builds intentionally ignore LIMEA_SKIP_FIRST_LAUNCH.
  if (process.env['LIMEA_FILE_TEST_EXECUTABLE']) {
    await mkdir(join(profile, 'settings'));
    await writeFile(
      join(profile, 'settings', 'first-launch.json'),
      JSON.stringify({ version: 1, status: 'skipped' }),
    );
  }
  return profile;
}

test('真实桌面文件撤销通道：卡片空轮次、缺失轮次与未知撤销记录', { timeout: 90_000 }, async () => {
  const profile = await createProfile('limea-file-changes-electron-');
  let application: ElectronApplication | undefined;
  try {
    const env: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    application = await electron.launch({
      executablePath:
        process.env['LIMEA_FILE_TEST_EXECUTABLE'] ??
        (createRequire(import.meta.url)('electron') as string),
      args: process.env['LIMEA_FILE_TEST_EXECUTABLE']
        ? [`--user-data-dir=${profile}`]
        : [resolve(process.env['LIMEA_FILE_TEST_APP'] ?? '.')],
      env,
    });
    const page = await application.firstWindow();
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    // 后台进程在 shell-ready 之后才接上数据库，反复探到通路可用为止。
    let online = false;
    for (let attempt = 0; attempt < 60 && !online; attempt++) {
      online = await page.evaluate(async () => {
        try {
          await window.limea.getFileChanges({ sessionId: 'probe', runId: 'probe' });
          return true;
        } catch {
          return false;
        }
      });
      if (!online) await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.equal(online, true, '聊天后台始终未就绪');

    const empty = await page.evaluate(() =>
      window.limea.getFileChanges({ sessionId: 'missing-session', runId: 'missing-run' }),
    );
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.files, []);
    assert.equal(empty.netAdded, 0);
    assert.equal(empty.netDeleted, 0);
    assert.equal(
      await page.evaluate(() =>
        window.limea.getLatestFileChanges({ sessionId: 'missing-session' }),
      ),
      null,
    );

    const missingDiff = await page.evaluate(() =>
      window.limea.getFileChangeDiff({
        sessionId: 'missing-session',
        runId: 'missing-run',
        path: 'README.md',
      }),
    );
    assert.equal(missingDiff.status, 'unavailable');
    assert.equal(missingDiff.reason, 'run-missing');
    assert.deepEqual(missingDiff.hunks, []);

    const preview = await page.evaluate(() =>
      window.limea.previewFileChangesRewind({
        sessionId: 'missing-session',
        runId: 'missing-run',
      }),
    );
    assert.equal(preview.canApply, false);
    assert.equal(preview.reason, 'run_missing');
    assert.deepEqual(preview.files, []);

    const rejection = await page.evaluate(async () => {
      try {
        await window.limea.rewindFileChanges({
          sessionId: 'missing-session',
          runId: 'missing-run',
          rewindId: 'missing-rewind',
        });
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    assert.match(rejection ?? '', /run_missing|run-missing/);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true });
  }
});

test(
  '真实桌面文件改动：逐轮卡片、工具更新、快照差异、隔离恢复与失败取消',
  { timeout: 120_000 },
  async () => {
    const profile = await createProfile('limea-file-changes-visible-');
    const changePrompt = '文件改动卡片真实回归';
    const secondPrompt = '第二轮文件改动卡片回归';
    const plainPrompt = '无文件改动隔离会话';
    const cancelPrompt = '文件写入后取消任务';
    const failurePrompt = '文件写入后续写失败';
    const continueAfterEdit = Promise.withResolvers<void>();
    const finishAfterWrite = Promise.withResolvers<void>();
    const continueAfterCancel = Promise.withResolvers<void>();
    const continueBeforeFailure = Promise.withResolvers<void>();
    const fixtureErrors: string[] = [];
    const pageErrors: string[] = [];
    let requestCount = 0;
    let application: ElectronApplication | undefined;
    // 两个屏障都在真实工具结果抵达模型服务后才阻塞：卡片必须在整轮结束前更新。
    const server = createServer(async (request, response) => {
      try {
        let text = '';
        for await (const chunk of request) text += chunk;
        const body = JSON.parse(text);
        requestCount++;
        const messages = stripRuntimeNotices(body.messages);
        const lastUser = messages.findLastIndex((message) => message.role === 'user');
        const user = messages[lastUser];
        assert.ok(user);
        const send = (content: string) => {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(content);
        };
        if (user.content === plainPrompt) {
          send(protocolStream('chat-completions', { chunks: ['此会话没有修改文件'] }));
          return;
        }
        const results = messages.slice(lastUser + 1).filter((message) => message.role === 'tool');
        for (const result of results) {
          assert.equal(typeof result.content, 'string');
          assert.ok(
            ['text', 'file-mutation'].includes(JSON.parse(result.content as string).type),
            `文件工具未成功返回结构化结果：${String(result.content)}`,
          );
        }
        if (user.content === secondPrompt) {
          if (results.length === 0)
            send(
              readProtocolStream(
                'chat-completions',
                { file_path: 'second.txt', content: '第二轮独立文件\n' },
                { name: 'Write', callId: 'second-write' },
              ),
            );
          else {
            assert.equal(results.length, 1);
            send(
              protocolStream('chat-completions', {
                chunks: [
                  '第二轮文件已保存\n\n' +
                    Array.from(
                      { length: 12 },
                      (_, index) =>
                        `第 ${index + 1} 段：本轮只新增 second.txt，第一轮的 notes.txt 与 created.txt 改动继续保留在各自回复下方。`,
                    ).join('\n\n'),
                ],
              }),
            );
          }
          return;
        }
        if (user.content === cancelPrompt || user.content === failurePrompt) {
          const cancelled = user.content === cancelPrompt;
          if (results.length === 0) {
            send(
              readProtocolStream(
                'chat-completions',
                {
                  file_path: cancelled ? 'cancelled.txt' : 'failed.txt',
                  content: '工具已经保存的内容\n',
                },
                { name: 'Write', callId: cancelled ? 'cancel-write' : 'failed-write' },
              ),
            );
          } else {
            assert.equal(results.length, 1);
            await (cancelled ? continueAfterCancel.promise : continueBeforeFailure.promise);
            if (cancelled)
              send(protocolStream('chat-completions', { chunks: ['取消后的迟到回复'] }));
            else {
              // 400 不触发 SDK 的可重试错误退避，稳定覆盖“已写入，模型续写失败”。
              response.writeHead(400, { 'content-type': 'application/json' });
              response.end(
                JSON.stringify({ error: { message: 'intentional continuation failure' } }),
              );
            }
          }
          return;
        }
        assert.equal(user.content, changePrompt);
        switch (results.length) {
          case 0:
            send(
              readProtocolStream(
                'chat-completions',
                { file_path: 'notes.txt' },
                { callId: 'read' },
              ),
            );
            break;
          case 1:
            send(
              readProtocolStream(
                'chat-completions',
                { file_path: 'notes.txt', old_string: '初始行', new_string: '助手修改行' },
                { name: 'Edit', callId: 'edit' },
              ),
            );
            break;
          case 2:
            await continueAfterEdit.promise;
            send(
              readProtocolStream(
                'chat-completions',
                { file_path: 'created.txt', content: '新文件首行\n新文件尾行\n' },
                { name: 'Write', callId: 'write' },
              ),
            );
            break;
          case 3:
            await finishAfterWrite.promise;
            send(protocolStream('chat-completions', { chunks: ['文件改动已保存'] }));
            break;
          default:
            throw new Error(`文件工具意外重复执行：${results.length}`);
        }
      } catch (error) {
        fixtureErrors.push(error instanceof Error ? error.message : String(error));
        if (!response.headersSent) response.writeHead(500);
        response.end('file change fixture failed');
      }
    });
    const ready = async (page: Page, configured = true) => {
      page.setDefaultTimeout(15_000);
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.waitForFunction(
        async () => (await window.limea.getStartupState()).phase === 'shell-ready',
      );
      // shell-ready 先于后台通路；getSkills 经过同一后台就绪屏障。
      await page.evaluate(() => window.limea.getSkills());
      await page.waitForSelector('.cy-composer textarea');
      if (configured)
        await page.waitForFunction(() => {
          const input = document.querySelector<HTMLTextAreaElement>('.cy-composer textarea');
          return input && !input.disabled && !input.readOnly;
        });
    };
    const launch = async (configured = true) => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        LIMEA_USER_DATA_DIR: profile,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.ELECTRON_RENDERER_URL;
      application = await electron.launch({
        executablePath:
          process.env['LIMEA_FILE_TEST_EXECUTABLE'] ??
          (createRequire(import.meta.url)('electron') as string),
        args: process.env['LIMEA_FILE_TEST_EXECUTABLE']
          ? [`--user-data-dir=${profile}`]
          : [resolve(process.env['LIMEA_FILE_TEST_APP'] ?? '.')],
        env,
      });
      const page = await application.firstWindow();
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setBounds({ width: 1600, height: 1000 }),
      );
      await ready(page, configured);
      return page;
    };
    // waitForFunction 的异步谓词返回 Promise，会被当作 truthy 立即通过；桥接轮询只能放在 Node 侧。
    const pollUntil = async (check: () => Promise<boolean>, message: string) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await check()) return;
        await new Promise((accept) => setTimeout(accept, 200));
      }
      assert.fail(message);
    };
    const expectSummary = async (
      page: Page,
      total: number,
      identity?: { runId: string; messageId: string },
    ) => {
      const selector = identity
        ? `.chat-message-row[data-message-id="${identity.messageId}"][data-run-id="${identity.runId}"] .file-change-summary`
        : '.chat-message-row[data-role="assistant"] .file-change-summary';
      await page.waitForFunction(
        ({ selector, count }) =>
          document
            .querySelector(`${selector} .file-change-summary-toggle`)
            ?.textContent?.includes(`${count} 个文件已更改`),
        { selector, count: total },
      );
      const summary = page.locator(selector);
      assert.equal(await summary.count(), 1);
      assert.equal(await summary.isVisible(), true);
      assert.equal(await page.locator('.cy-composer .file-change-summary').count(), 0);
      assert.ok(
        await summary.evaluate((element) =>
          element
            .closest('.chat-message-row[data-message-id][data-run-id]')
            ?.getAttribute('data-run-id'),
        ),
        '文件改动卡片必须归属一条带轮次标识的助手回复',
      );
      return summary;
    };
    const detailsText = (page: Page) =>
      page
        .locator('.file-change-details')
        .evaluate((element) =>
          [
            (element as HTMLElement).innerText,
            ...Array.from(element.querySelectorAll('.file-change-diff-rich'), (diff) =>
              Array.from(
                diff.shadowRoot?.querySelectorAll('[data-code]') ?? [],
                (code) => code.textContent ?? '',
              ).join('\n'),
            ),
          ].join('\n'),
        );
    const expectSnapshot = async (page: Page) => {
      const details = page.locator('.file-change-details');
      await details.waitFor({ state: 'visible' });
      const heading = details.locator('.file-change-review-file-heading[title="notes.txt"]');
      await heading.waitFor();
      if ((await heading.getAttribute('aria-expanded')) !== 'true') await heading.click();
      await page.waitForFunction(() => {
        const diff = document
          .querySelector('.file-change-review-file-heading[title="notes.txt"]')
          ?.closest('.file-change-review-file')
          ?.querySelector('.file-change-diff-rich')?.shadowRoot;
        return (
          Array.from(diff?.querySelectorAll('[data-line-type="change-deletion"]') ?? []).some(
            (line) => line.textContent?.includes('初始行'),
          ) &&
          Array.from(diff?.querySelectorAll('[data-line-type="change-addition"]') ?? []).some(
            (line) => line.textContent?.includes('助手修改行'),
          )
        );
      });
      assert.ok(!(await detailsText(page)).includes('磁盘之后已修改'));
    };
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      let page = await launch(false);
      const root = await page.evaluate(
        async () => (await window.limea.getWorkspaces()).defaultWorkspace.root,
      );
      await writeFile(join(root, 'notes.txt'), '初始行\n保留行\n');
      await page.evaluate(
        async (baseURL) => {
          const channel = (await window.limea.listModelServices())
            .flatMap((vendor) => vendor.channels)
            .find((item) => item.providerId === 'minimax-cn')!;
          const model = channel.models.find((item) => item.apiModelId === 'MiniMax-M3')!;
          await window.limea.saveModelSettings({
            name: 'File change local test',
            providerId: channel.providerId,
            protocol: 'chat-completions',
            baseURL,
            makeActive: true,
            apiKey: 'file-change-test-only',
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 128 } }],
          });
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      );
      await page.reload();
      await ready(page);
      await page.getByRole('combobox', { name: /^权限:/ }).click();
      await page.getByRole('option', { name: /^完全访问/ }).click();
      await page.locator('.cy-composer textarea').fill(changePrompt);
      await page.locator('.cy-composer textarea').press('Enter');

      // 整轮结束前不出现改动卡片；等界面进入本轮、Edit 快照落库后，再打开审查面板验证实时改动。
      await page.getByRole('button', { name: '停止', exact: true }).waitFor();
      await page.locator('.chat-message-row[data-role="assistant"]').first().waitFor();
      let firstCard = null;
      for (let attempt = 0; attempt < 100 && !firstCard; attempt++) {
        firstCard = await page.evaluate(async () => {
          const session = (await window.limea.listSessions()).items[0];
          return session
            ? await window.limea.getLatestFileChanges({ sessionId: session.sessionId })
            : null;
        });
        if (!firstCard) await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.ok(firstCard, 'Edit 快照未在整轮结束前写入');
      assert.equal(firstCard.netAdded, 1);
      assert.equal(firstCard.netDeleted, 1);
      const expand = page.getByRole('button', { name: '展开右侧栏', exact: true });
      if (await expand.isVisible()) await expand.click();
      await page.getByRole('button', { name: '审查', exact: true }).click();
      await expectSnapshot(page);
      assert.equal(await page.locator('.file-change-review-file-heading').count(), 1);
      assert.equal(await page.getByRole('button', { name: '停止', exact: true }).isVisible(), true);
      assert.equal(await page.locator('.file-change-summary').count(), 0);
      continueAfterEdit.resolve();
      // 详情在 Write 前已经打开，新文件须自动出现，不能依赖用户关闭后重开。
      await page.locator('.file-change-review-file-heading[title="created.txt"]').waitFor();
      assert.equal(await page.locator('.file-change-review-file-heading').count(), 2);
      finishAfterWrite.resolve();
      const identity = await page.evaluate(async () => {
        const session = (await window.limea.listSessions()).items[0];
        const message = (await window.limea.listMessages({ sessionId: session.sessionId })).items
          .filter((message) => message.role === 'assistant')
          .at(-1)!;
        return {
          sessionId: session.sessionId,
          runId: message.runId,
          messageId: message.messageId,
        };
      });
      await pollUntil(
        () =>
          page.evaluate(async ({ sessionId, runId }) => {
            const api = (window as unknown as { limea: DesktopApi }).limea;
            return (await api.listMessages({ sessionId })).items.some(
              (message) => message.runId === runId && message.status === 'complete',
            );
          }, identity),
        '本轮未进入完成终态',
      );
      await page.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });
      const summary = await expectSummary(page, 2);
      assert.match(await summary.innerText(), /\+3/);
      assert.match(await summary.innerText(), /-1/);
      await summary.locator('.file-change-summary-toggle').click();
      await summary.locator('.file-change-file[title="notes.txt"]').waitFor();
      await summary.locator('.file-change-file[title="created.txt"]').waitFor();
      assert.equal(await summary.locator('.file-change-file').count(), 2);
      const card = await page.evaluate(
        ({ sessionId, runId }) => window.limea.getFileChanges({ sessionId, runId }),
        identity,
      );
      assert.equal(card.total, 2);
      assert.equal(card.netAdded, 3);
      assert.equal(card.netDeleted, 1);
      assert.deepEqual(card.files.map((file) => file.path).sort(), ['created.txt', 'notes.txt']);
      assert.equal(await readFile(join(root, 'notes.txt'), 'utf8'), '助手修改行\n保留行\n');
      assert.equal(await readFile(join(root, 'created.txt'), 'utf8'), '新文件首行\n新文件尾行\n');
      const database = new DatabaseSync(join(profile, 'storage/limea.sqlite'), { readOnly: true });
      try {
        const records = database
          .prepare('SELECT state FROM file_change_snapshots WHERE session_id=? AND run_id=?')
          .all(identity.sessionId, identity.runId);
        assert.equal(records.length, 2);
        assert.ok(records.every((record) => record.state === 'committed'));
      } finally {
        database.close();
      }

      // 编辑之后有人继续修改磁盘，详情仍应来自保存的本轮快照。
      await writeFile(join(root, 'notes.txt'), '磁盘之后已修改\n');
      await summary.locator('.file-change-summary-open').click();
      await expectSnapshot(page);
      const titleBounds = await page.getByRole('tab', { name: '审查', exact: true }).boundingBox();
      const toggleBounds = await page
        .getByRole('button', { name: '收起右侧栏', exact: true })
        .boundingBox();
      const countsBounds = await page
        .locator('.file-change-details-status .file-change-counts')
        .boundingBox();
      assert.ok(titleBounds && toggleBounds && countsBounds);
      assert.ok(titleBounds.x + titleBounds.width <= toggleBounds.x);
      assert.ok(countsBounds.y >= toggleBounds.y + toggleBounds.height);
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/file-change-card.png') });

      await page.getByRole('button', { name: '关闭标签：审查', exact: true }).click();
      await page.getByRole('button', { name: '审查', exact: true }).click();
      await page.locator('.file-change-review-file-heading[title="notes.txt"]').waitFor();

      await page.locator('.cy-composer textarea').fill(secondPrompt);
      await page.locator('.cy-composer textarea').press('Enter');
      await page.waitForFunction(
        async ({ sessionId, runId }) =>
          (await window.limea.listMessages({ sessionId })).items.some(
            (message) =>
              message.role === 'assistant' &&
              message.runId !== runId &&
              message.status === 'complete',
          ),
        identity,
      );
      await page.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });
      const secondIdentity = await page.evaluate(async ({ sessionId }) => {
        const message = (await window.limea.listMessages({ sessionId })).items
          .filter((message) => message.role === 'assistant')
          .at(-1)!;
        return { sessionId, runId: message.runId, messageId: message.messageId };
      }, identity);
      assert.notEqual(secondIdentity.runId, identity.runId);
      assert.notEqual(secondIdentity.messageId, identity.messageId);
      assert.equal(await readFile(join(root, 'second.txt'), 'utf8'), '第二轮独立文件\n');
      // 审查已打开时，新一轮写入自动成为当前差异，不需要返回入口重开。
      await page.locator('.file-change-review-file-heading[title="second.txt"]').waitFor();
      assert.equal(await page.locator('.file-change-review-file-heading').count(), 1);

      const expectBothRounds = async (page: Page) => {
        const first = await expectSummary(page, 2, identity);
        const second = await expectSummary(page, 1, secondIdentity);
        assert.equal(await page.locator('.file-change-summary').count(), 2);
        assert.match(await first.innerText(), /\+3/);
        assert.match(await first.innerText(), /-1/);
        assert.match(await second.innerText(), /\+1/);
        assert.match(await second.innerText(), /-0/);
        // 真实滚动往返后仍分别打开各自轮次，不能让后来的回复覆盖历史卡片。
        await page.locator('.chat-scroll').evaluate((element) => {
          element.scrollTop = 0;
        });
        await first.scrollIntoViewIfNeeded();
        await first.locator('.file-change-summary-open').click();
        await expectSnapshot(page);
        assert.equal(await page.locator('.file-change-review-file-heading').count(), 2);
        assert.equal(
          await page.locator('.file-change-review-file-heading[title="second.txt"]').count(),
          0,
        );
        await second.scrollIntoViewIfNeeded();
        await second.locator('.file-change-summary-open').click();
        const details = page.locator('.file-change-details');
        const secondHeading = details.locator(
          '.file-change-review-file-heading[title="second.txt"]',
        );
        await secondHeading.waitFor();
        assert.equal(await details.locator('.file-change-review-file-heading').count(), 1);
        if ((await secondHeading.getAttribute('aria-expanded')) !== 'true')
          await secondHeading.click();
        await page.waitForFunction(() => {
          const diff = document
            .querySelector('.file-change-review-file-heading[title="second.txt"]')
            ?.closest('.file-change-review-file')
            ?.querySelector('.file-change-diff-rich')?.shadowRoot;
          return Array.from(
            diff?.querySelectorAll('[data-line-type="change-addition"]') ?? [],
          ).some((line) => line.textContent?.includes('第二轮独立文件'));
        });
        assert.ok(!(await detailsText(page)).includes('notes.txt'));
        // 审查入口只打开最新一轮，不沿用刚刚手工选中的历史轮次。
        await page.getByRole('button', { name: '关闭标签：审查', exact: true }).click();
        await page.getByRole('button', { name: '审查', exact: true }).click();
        await page.locator('.file-change-review-file-heading[title="second.txt"]').waitFor();
        assert.equal(await page.locator('.file-change-review-file-heading').count(), 1);
        assert.equal(
          await page.locator('.file-change-review-file-heading[title="notes.txt"]').count(),
          0,
        );
      };
      await expectBothRounds(page);
      await page.screenshot({ path: resolve('artifacts/file-change-per-turn.png') });

      const addPanel = async (name: string) => {
        await page.getByRole('button', { name: '添加工作区标签', exact: true }).click();
        await page
          .locator('.workspace-tab-menu')
          .getByRole('button', { name, exact: true })
          .click();
      };
      const secondHeading = page.locator('.file-change-review-file-heading[title="second.txt"]');
      await secondHeading.click();
      await page.locator('.file-change-diff-view').waitFor();
      await page.getByRole('button', { name: '差异显示设置', exact: true }).click();
      await page.getByRole('radio', { name: '单栏', exact: true }).click();
      await page.getByRole('switch', { name: '自动换行', exact: true }).click();
      await page.keyboard.press('Escape');
      await addPanel('文件');
      await page.locator('.file-explorer [data-key="second.txt"]').click();
      await page.locator('.file-code-line code').filter({ hasText: '第二轮独立文件' }).waitFor();
      assert.equal(await page.getByRole('tab', { name: 'second.txt', exact: true }).count(), 1);
      await addPanel('文件');
      assert.equal(await page.getByRole('tab', { name: '文件', exact: true }).count(), 1);
      await page.locator('.file-explorer [data-key="notes.txt"]').click();
      await page.locator('.file-code-line code').filter({ hasText: '磁盘之后已修改' }).waitFor();
      assert.equal(await page.locator('.workspace-tabs-list').count(), 1);
      assert.equal(await page.getByRole('tab').count(), 4);
      await page.getByRole('tab', { name: 'second.txt', exact: true }).click();
      await page.locator('.file-code-line code').filter({ hasText: '第二轮独立文件' }).waitFor();
      await page.screenshot({ path: resolve('artifacts/workspace-tabs.png') });
      await page.getByRole('tab', { name: 'second.txt', exact: true }).focus();
      await page.keyboard.press('Home');
      await page.waitForFunction(
        () =>
          document
            .querySelector('[role="tab"][aria-label="审查"]')
            ?.getAttribute('aria-selected') === 'true',
      );
      assert.equal(await secondHeading.getAttribute('aria-expanded'), 'true');
      assert.equal(
        await page.locator('.file-change-diff-view').getAttribute('data-layout'),
        'unified',
      );
      assert.equal(await page.locator('.file-change-diff-view').getAttribute('data-wrap'), 'true');
      await addPanel('浏览器');
      await page.locator('.browser-panel .browser-empty').waitFor();
      await page.getByRole('tab', { name: 'second.txt', exact: true }).click({ button: 'middle' });
      assert.equal(await page.getByRole('tab', { name: 'second.txt', exact: true }).count(), 0);
      assert.equal(
        await page.getByRole('tab', { name: '浏览器', exact: true }).getAttribute('aria-selected'),
        'true',
      );
      await page.getByRole('tab', { name: 'notes.txt', exact: true }).click({ button: 'middle' });
      await page.getByRole('tab', { name: '浏览器', exact: true }).focus();
      await page.keyboard.press('Delete');
      assert.equal(
        await page.getByRole('tab', { name: '文件', exact: true }).getAttribute('aria-selected'),
        'true',
      );
      await page.getByRole('button', { name: '关闭标签：文件', exact: true }).click();
      assert.equal(
        await page.getByRole('tab', { name: '审查', exact: true }).getAttribute('aria-selected'),
        'true',
      );

      await page.getByRole('button', { name: /^新建会话/ }).click();
      assert.equal(await page.locator('.file-change-summary').count(), 0);
      assert.equal(await page.locator('.file-change-details').count(), 0);
      const launcherBounds = await page.locator('.details-launcher-content').boundingBox();
      const panelBounds = await page.locator('.workspace-details').boundingBox();
      assert.ok(launcherBounds && panelBounds);
      assert.ok(
        Math.abs(
          launcherBounds.y + launcherBounds.height / 2 - panelBounds.y - panelBounds.height / 2,
        ) < 2,
      );
      await page.screenshot({ path: resolve('artifacts/workspace-tabs-launcher.png') });
      await page.getByRole('button', { name: '审查', exact: true }).click();
      await page.getByText('当前会话还没有已记录的文件改动', { exact: true }).waitFor();
      await page.getByRole('button', { name: '关闭标签：审查', exact: true }).click();
      assert.equal(await page.getByRole('tab').count(), 0);
      await page.waitForFunction(() =>
        document.activeElement?.classList.contains('details-launcher-entry'),
      );
      await page.locator('.cy-composer textarea').fill(plainPrompt);
      await page.locator('.cy-composer textarea').press('Enter');
      await page
        .locator('.chat-assistant-content')
        .filter({ hasText: '此会话没有修改文件' })
        .waitFor();
      await page.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.file-change-summary').count(), 0);
      await page.getByRole('button', { name: '审查', exact: true }).click();
      await page.getByText('当前会话还没有已记录的文件改动', { exact: true }).waitFor();
      await page.getByRole('button', { name: '关闭标签：审查', exact: true }).click();
      const settledRequestCount = requestCount;

      for (let index = 0; index < 2; index++) {
        await page.locator(`.sidebar-session[title="${changePrompt}"]`).click();
        await expectBothRounds(page);
        await page.locator(`.sidebar-session[title="${plainPrompt}"]`).click();
        await page
          .locator('.chat-assistant-content')
          .filter({ hasText: '此会话没有修改文件' })
          .waitFor();
        assert.equal(await page.locator('.file-change-summary').count(), 0);
        assert.equal(await page.locator('.file-change-details').count(), 0);
      }
      await page.reload();
      await ready(page);
      await page.locator(`.sidebar-session[title="${changePrompt}"]`).click();
      await expectBothRounds(page);

      await application!.close();
      application = undefined;
      page = await launch();
      await page.locator(`.sidebar-session[title="${changePrompt}"]`).click();
      await expectBothRounds(page);
      assert.equal(
        requestCount,
        settledRequestCount,
        '恢复历史只读已保存快照，不重新调用模型或工具',
      );

      for (const cancelled of [true, false]) {
        const prompt = cancelled ? cancelPrompt : failurePrompt;
        await page.getByRole('button', { name: /^新建会话/ }).click();
        await page.locator('.cy-composer textarea').fill(prompt);
        await page.locator('.cy-composer textarea').press('Enter');
        // 卡片要等整轮结束才出现，这里用已落库的 Write 终态确认文件写入。
        await pollUntil(
          () =>
            page.evaluate(async (title) => {
              const api = (window as unknown as { limea: DesktopApi }).limea;
              const session = (await api.listSessions()).items.find(
                (session) => session.title === title,
              );
              if (!session) return false;
              const message = (await api.listMessages({ sessionId: session.sessionId })).items
                .filter((message) => message.role === 'assistant')
                .at(-1);
              return Boolean(
                message?.parts.some(
                  (part) => part.tool?.name === 'Write' && part.tool.status === 'succeeded',
                ),
              );
            }, prompt),
          'Write 工具终态未在整轮结束前落库',
        );
        const terminalIdentity = await page.evaluate(async (title) => {
          const api = (window as unknown as { limea: DesktopApi }).limea;
          const session = (await api.listSessions()).items.find(
            (session) => session.title === title,
          )!;
          const message = (await api.listMessages({ sessionId: session.sessionId })).items
            .filter((message) => message.role === 'assistant')
            .at(-1)!;
          return { sessionId: session.sessionId, runId: message.runId };
        }, prompt);
        if (cancelled) {
          await page.getByRole('button', { name: '停止', exact: true }).click();
          continueAfterCancel.resolve();
        } else continueBeforeFailure.resolve();
        await pollUntil(
          () =>
            page.evaluate(async ({ sessionId }) => {
              const api = (window as unknown as { limea: DesktopApi }).limea;
              return (await api.listMessages({ sessionId })).items.some(
                (message) => message.role === 'assistant' && message.status === 'interrupted',
              );
            }, terminalIdentity),
          '本轮未进入中断终态',
        );
        await page.getByRole('button', { name: '停止', exact: true }).waitFor({ state: 'hidden' });
        await expectSummary(page, 1);
        const terminalCard = await page.evaluate(
          (input) => window.limea.getFileChanges(input),
          terminalIdentity,
        );
        assert.equal(terminalCard.total, 1);
        assert.equal(terminalCard.files[0].path, cancelled ? 'cancelled.txt' : 'failed.txt');
        await page.reload();
        await ready(page);
        await page.locator(`.sidebar-session[title="${prompt}"]`).click();
        await expectSummary(page, 1);
      }
      assert.deepEqual(fixtureErrors, []);
      assert.deepEqual(pageErrors, []);
    } catch (error) {
      console.error({ requestCount, fixtureErrors, pageErrors });
      throw error;
    } finally {
      continueAfterEdit.resolve();
      finishAfterWrite.resolve();
      continueAfterCancel.resolve();
      continueBeforeFailure.resolve();
      await application?.close().catch(() => undefined);
      server.closeAllConnections();
      await new Promise<void>((accept) => server.close(() => accept()));
      await rm(profile, { recursive: true, force: true });
    }
  },
);
