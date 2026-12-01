import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { openDatabase } from '../src/infrastructure/database/open-database.ts';
import type { KnowledgeStore } from '../src/application/ports/knowledge-store.ts';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { citationFor } from '../src/application/knowledge/knowledge-helpers.ts';

declare const window: Window & { limea: DesktopApi };

function pdfBytes() {
  const stream = 'BT /F1 18 Tf 48 120 Td (Managed PDF original) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 180] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let output = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(output));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(output);
  output += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output);
}

test('知识管理真实IPC、列表分页、离线PDF原页和原会话继续', { timeout: 120000 }, async () => {
  await mkdir(resolve('artifacts'), { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), 'limea-knowledge-ui-'));
  let app: ElectronApplication | undefined;
  const errors: string[] = [];
  try {
    const storage = join(profile, 'storage');
    await mkdir(storage);
    const database = await openDatabase({
      databasePath: join(storage, 'limea.sqlite'),
      migrationsDirectory: resolve('src/infrastructure/database/migrations'),
    });
    try {
      const store = database.store as unknown as KnowledgeStore;
      const now = Date.now();
      await store.saveKnowledgeBase({
        base: {
          baseId: 'base_ui',
          name: '桌面知识库',
          purpose: '验证受管预览',
          language: 'zh-CN',
          status: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        },
        expectedRevision: null,
      });
      for (let index = 0; index < 51; index++)
        await store.saveKnowledgeBase({
          base: {
            baseId: `zbase_${String(index).padStart(2, '0')}`,
            name: `页外知识库${index}`,
            purpose: '',
            language: 'zh-CN',
            status: 'active',
            revision: 1,
            createdAt: now,
            updatedAt: now,
          },
          expectedRevision: null,
        });
      database.store.createSession({
        sessionId: 'knowledge_chat',
        title: '知识整理原会话',
        conversationMode: 'chat',
      });
      for (let index = 0; index < 21; index++) {
        const id = String(index).padStart(2, '0');
        const isPdf = index === 0;
        const text = isPdf
          ? 'Managed PDF original'
          : `素材内容 ${index}\n` + '长原文回查😀。'.repeat(3000);
        const bytes = isPdf ? pdfBytes() : Buffer.from(text);
        await store.beginKnowledgeSource({
          source: {
            sourceId: `source_${id}`,
            baseId: 'base_ui',
            name: isPdf ? '受管PDF原文.pdf' : `素材${id}.txt`,
            currentVersionId: null,
            status: 'active',
            createdAt: now,
            updatedAt: now,
          },
          version: {
            versionId: `version_${id}`,
            sourceId: `source_${id}`,
            baseId: 'base_ui',
            format: isPdf ? 'pdf' : 'text',
            byteLength: bytes.length,
            hash: '',
            status: 'staging',
            operationKey: `import_${id}`,
            fingerprint: `fingerprint_${id}`,
            originalPath: `E:\\missing\\${id}`,
            createdAt: now,
            sealedAt: null,
            error: null,
          },
        });
        await store.writeKnowledgeSourceBytes({ versionId: `version_${id}`, ordinal: 0, bytes });
        await store.sealKnowledgeSource({
          versionId: `version_${id}`,
          hash: createHash('sha256').update(bytes).digest('hex'),
          now,
        });
        await store.saveKnowledgeExtraction({
          extraction: {
            extractionId: `extract_${id}`,
            versionId: `version_${id}`,
            baseId: 'base_ui',
            extractor: 'desktop-test',
            encoding: isPdf ? null : 'utf8',
            status: 'complete',
            current: true,
            pageCount: isPdf ? 1 : null,
            limitations: [],
            createdAt: now,
            finishedAt: now,
          },
          blocks: [
            {
              blockId: `block_${id}`,
              extractionId: `extract_${id}`,
              versionId: `version_${id}`,
              baseId: 'base_ui',
              ordinal: 0,
              text,
              status: 'text',
              ...(isPdf ? { page: 1 } : { startLine: 1 }),
            },
          ],
        });
      }
      await store.createKnowledgeTask({
        taskId: 'task_ui',
        baseId: 'base_ui',
        sessionId: 'knowledge_chat',
        goal: '继续核对桌面素材',
        status: 'pending',
        generation: 1,
        inputRevision: 1,
        ruleVersion: '1',
        manifestIds: [],
        versionIds: ['version_00'],
        ranges: [],
        exclusions: [],
        runIds: [],
        issues: ['还未处理全部范围'],
        createdAt: now,
        updatedAt: now,
      });
      const citation = await citationFor(store, 'base_ui', {
        versionId: 'version_00',
        extractionId: 'extract_00',
        blockId: 'block_00',
        start: 0,
        end: 20,
      });
      await store.saveKnowledgeReceipt({
        receiptId: 'receipt_ui',
        baseId: 'base_ui',
        taskId: null,
        sessionId: 'knowledge_chat',
        runId: null,
        kind: 'source',
        ranges: [
          {
            versionId: citation.versionId,
            extractionId: citation.extractionId,
            blockId: citation.blockId,
            start: citation.start,
            end: citation.end,
          },
        ],
        pageId: null,
        revisionId: null,
        checkpointId: null,
        content: citation.quote,
        citations: [citation],
        createdAt: now,
      });
      const seed = new DatabaseSync(join(storage, 'limea.sqlite'));
      try {
        seed.exec('BEGIN');
        const partialTask = {
          ...(await store.getKnowledgeTask('task_ui'))!,
          taskId: 'task_partial_ui',
          goal: '已完成本次可处理范围',
          status: 'partial',
          exclusions: ['本次明确排除图表识别'],
        };
        seed
          .prepare('INSERT INTO knowledge_tasks VALUES(?,?,?,?,?,?,?)')
          .run(
            partialTask.taskId,
            partialTask.baseId,
            partialTask.sessionId,
            partialTask.status,
            partialTask.generation,
            partialTask.inputRevision,
            JSON.stringify(partialTask),
          );
        seed
          .prepare(
            "INSERT INTO runs(run_id,session_id,request_key,input_message_id,output_message_id,status,started_at,finished_at,permission_mode,policy_version) VALUES (?,?,?,?,?,'completed',?,?,'request',1)",
          )
          .run('run_ui', 'knowledge_chat', 'request_ui', 'user_ui', 'assistant_ui', now, now + 1);
        const message = seed.prepare(
          "INSERT INTO messages(message_id,session_id,run_id,sequence,role,status,revision,content,created_at,updated_at) VALUES (?,'knowledge_chat','run_ui',?,?,'complete',1,?,?,?)",
        );
        const content = `[已保存来源](knowledge:${citation.citationId})\n\n[编造来源](knowledge:forged_citation)`;
        message.run('user_ui', 1, 'user', '查询来源', now, now);
        message.run('assistant_ui', 2, 'assistant', content, now, now + 1);
        seed
          .prepare(
            "INSERT INTO message_parts(message_id,part_id,ordinal,kind,content,state,started_at,ended_at) VALUES ('assistant_ui','assistant_text',0,'text',?,'complete',?,?)",
          )
          .run(content, now, now + 1);
        seed.prepare("UPDATE sessions SET next_sequence=3 WHERE session_id='knowledge_chat'").run();
        seed.prepare('INSERT INTO knowledge_pages VALUES(?,?,?,?,?)').run(
          'page_ui',
          'base_ui',
          'revision_ui',
          'model',
          JSON.stringify({
            pageId: 'page_ui',
            baseId: 'base_ui',
            title: '受管知识页',
            revisionId: 'revision_ui',
            maintenance: 'model',
            stale: false,
            createdAt: now,
            updatedAt: now,
          }),
        );
        seed.prepare('INSERT INTO knowledge_page_revisions VALUES(?,?,?,?)').run(
          'revision_ui',
          'page_ui',
          'base_ui',
          JSON.stringify({
            revisionId: 'revision_ui',
            pageId: 'page_ui',
            baseId: 'base_ui',
            title: '受管知识页',
            content:
              '# 页面正文\n\n![远程图片占位](https://knowledge-preview.invalid/pixel.png)\n\n[远程网页](https://knowledge-preview.invalid/page)',
            citations: [citation],
            links: [],
            author: 'model',
            taskId: null,
            createdAt: now,
          }),
        );
        seed.exec('COMMIT');
      } finally {
        seed.close();
      }
    } finally {
      database.close();
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    const page = await app.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    const bases = await page.evaluate(() =>
      window.limea.knowledgeRequest({ action: 'listBases', limit: 20 }),
    );
    assert.equal(bases.bases!.items[0]!.name, '桌面知识库');
    await assert.rejects(
      page.evaluate(() =>
        window.limea.knowledgeRequest({
          action: 'readSourceBytes',
          baseId: 'base_wrong',
          sourceVersionId: 'version_00',
          offset: 0,
          length: 5,
        }),
      ),
    );
    await page.locator('.sidebar-settings').first().click();
    await page.getByRole('button', { name: '知识库', exact: true }).click();
    const settings = page.locator('.knowledge-settings-page');
    await settings.getByRole('button', { name: '更多知识库', exact: true }).click();
    const outside = settings.getByRole('button', { name: '打开 页外知识库50', exact: true });
    await outside.click();
    await settings.getByText('尚无素材。请在聊天中提供路径导入。', { exact: true }).waitFor();
    await settings.getByRole('button', { name: '刷新', exact: true }).click();
    await settings.getByRole('heading', { name: '页外知识库50', exact: true }).waitFor();
    await settings.getByRole('button', { name: '返回知识库', exact: true }).click();
    await outside.waitFor();
    assert.equal(await outside.evaluate((button) => button === document.activeElement), true);
    assert.ok(await settings.evaluate((root) => root.scrollTop > 0), '返回恢复已加载列表的位置');
    assert.equal(
      await settings.locator('.knowledge-welcome-icon').count(),
      1,
      '有知识库时顶部介绍仍保留',
    );
    await settings.getByRole('button', { name: '打开 桌面知识库', exact: true }).click();
    await settings.getByText('受管PDF原文.pdf', { exact: true }).waitFor();
    assert.equal(await settings.locator('.knowledge-row').count(), 20);
    await settings.screenshot({ path: resolve('artifacts/knowledge-populated.png') });
    await settings.getByRole('button', { name: '下一页', exact: true }).click();
    await settings.getByText('素材20.txt', { exact: true }).waitFor();
    await settings.getByRole('button', { name: '回到开头', exact: true }).click();
    await settings.getByText('受管PDF原文.pdf', { exact: true }).waitFor();
    await settings
      .locator('.knowledge-row')
      .filter({ hasText: '受管PDF原文.pdf' })
      .getByRole('button', { name: '原文', exact: true })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Managed PDF original', { exact: true }).waitFor();
    await page.waitForFunction(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('.knowledge-pdf-preview canvas');
      if (!canvas || !canvas.width || canvas.hidden) return false;
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 150 && data[i + 3]! > 0) dark++;
      return dark > 40;
    });
    await page.screenshot({ path: resolve('artifacts/knowledge-pdf-preview.png') });
    await page.keyboard.press('Escape');
    await settings.getByRole('tab', { name: '知识页', exact: true }).click();
    await settings.getByRole('button', { name: '查看', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('heading', { name: '页面正文', exact: true })
      .waitFor();
    assert.equal(
      await page.getByRole('dialog').locator('img[src^="https:"]').count(),
      0,
      '知识页不自动加载远程图片',
    );
    assert.equal(
      await page.getByRole('dialog').locator('.site-icon').count(),
      0,
      '知识页不自动获取远程站点图标',
    );
    await page.getByRole('dialog').getByText('远程图片占位', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await settings.getByRole('tab', { name: '整理任务', exact: true }).click();
    await settings.getByText('继续核对桌面素材', { exact: true }).waitFor();
    const partialRow = settings
      .locator('.knowledge-task-row')
      .filter({ hasText: '已完成本次可处理范围' });
    await partialRow.getByText('部分完成', { exact: false }).waitFor();
    assert.equal(
      await partialRow.getByRole('button', { name: '去聊天继续', exact: true }).count(),
      0,
      '部分完成任务与其他终态一样不提供继续入口',
    );
    assert.equal(
      await partialRow.getByRole('button', { name: '详情', exact: true }).count(),
      1,
      '终态成果仍可回查',
    );
    await settings.getByRole('button', { name: '去聊天继续', exact: true }).click();
    await page.waitForFunction(() => {
      const root = document.querySelector('.workspace-root[data-conversation-mode="chat"]');
      return (
        root &&
        !root.hasAttribute('hidden') &&
        root
          .querySelector('.cy-composer .knowledge-input-context')
          ?.textContent?.includes('继续整理') &&
        root
          .querySelector('.cy-composer .ant-sender-input-slot')
          ?.textContent?.includes('继续上次的整理')
      );
    });
    const sessions = await page.evaluate(() =>
      window.limea.listSessions({ conversationMode: 'chat', limit: 20 }),
    );
    assert.equal(sessions.items.length, 1, '继续只准备原会话草稿，不创建模型运行或隐藏聊天');
    const messages = await page.evaluate(() =>
      window.limea.listMessages({ sessionId: 'knowledge_chat', limit: 10 }),
    );
    assert.equal(messages.items.length, 2, '继续草稿不产生新的用户消息或模型运行');
    const chat = page.locator('.workspace-root[data-conversation-mode="chat"]');
    await chat.locator('.knowledge-input-label').click();
    const taskInfo = page.locator('.knowledge-input-popover');
    assert.match((await taskInfo.textContent())!, /继续核对桌面素材/);
    assert.equal(
      await taskInfo.getByRole('button', { name: '切换知识库', exact: true }).count(),
      0,
      '继续任务固定原目标',
    );
    await page.keyboard.press('Escape');
    await chat.getByRole('link', { name: '已保存来源', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByText('当前版本 · 已核验引用位置', { exact: true })
      .waitFor();
    await page.keyboard.press('Escape');
    await chat.getByRole('link', { name: '编造来源', exact: true }).click();
    await page.getByRole('dialog').getByRole('alert').waitFor();
    assert.equal(app.context().pages().length, 1, '受管引用和编造引用不打开浏览器页面');
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    const boundary = relative(tmpdir(), profile);
    assert.ok(boundary && !boundary.startsWith('..') && !isAbsolute(boundary));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('知识库总览、独立管理、草稿隔离、启停删除和窄窗导入', { timeout: 120000 }, async () => {
  await mkdir(resolve('artifacts'), { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), 'limea-knowledge-design-'));
  let app: ElectronApplication | undefined;
  const errors: string[] = [];
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_SKIP_FIRST_LAUNCH: '1',
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve(process.env['LIMEA_TEST_APP_DIR'] ?? '.')],
      env,
    });
    const page = await app.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setSize(1440, 960);
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.sidebar-settings').first().click();
    await page.getByRole('button', { name: '知识库', exact: true }).click();
    const settings = page.locator('.knowledge-settings-page');
    await settings.getByRole('button', { name: '创建第一个知识库', exact: true }).waitFor();
    assert.equal(await settings.getByRole('combobox').count(), 0, '没有知识库时不显示空选择框');
    await settings.screenshot({ path: resolve('artifacts/knowledge-empty.png') });
    await settings.getByRole('button', { name: '创建第一个知识库', exact: true }).click();
    const configuration = page.locator('.knowledge-configuration-page');
    await configuration.getByRole('heading', { name: '新建知识库', exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0, '新建知识库使用页面而非弹窗');
    await configuration.getByRole('textbox', { name: '知识库名称' }).fill('未保存的草稿');
    await configuration.getByRole('button', { name: '返回知识库', exact: true }).click();
    assert.equal(
      (await page.evaluate(() => window.limea.knowledgeRequest({ action: 'listBases' }))).bases!
        .items.length,
      0,
      '返回不创建知识库',
    );
    assert.equal(
      await settings
        .getByRole('button', { name: '创建第一个知识库' })
        .evaluate((button) => button === document.activeElement),
      true,
      '返回后恢复创建入口焦点',
    );
    await settings.getByRole('button', { name: '创建第一个知识库', exact: true }).click();
    await configuration.getByRole('textbox', { name: '知识库名称' }).fill('产品研究');
    await configuration
      .getByRole('textbox', { name: '用途', exact: true })
      .fill('整理同类产品的功能与用户反馈。');
    await configuration.screenshot({ path: resolve('artifacts/knowledge-configuration.png') });
    await configuration.getByRole('button', { name: '新建知识库', exact: true }).click();
    await settings.getByRole('button', { name: '打开 产品研究', exact: true }).waitFor();
    assert.equal(await settings.locator('.knowledge-welcome-icon').count(), 1);
    assert.equal(await settings.getByRole('tab').count(), 0, '总览不混入单库内容');
    assert.equal(
      await settings
        .getByRole('button', { name: '打开 产品研究', exact: true })
        .evaluate((button) => button === document.activeElement),
      true,
    );
    await page.keyboard.press('Enter');
    await settings.getByRole('heading', { name: '产品研究', exact: true }).waitFor();
    assert.equal(await settings.locator('.knowledge-welcome').count(), 0, '管理页留空间给内容');
    assert.equal(
      await settings.getByRole('textbox', { name: '资料路径' }).count(),
      0,
      '路径按需展开',
    );
    await settings.getByRole('tab', { name: '设置', exact: true }).click();
    const form = settings.locator('.knowledge-config-form');
    assert.equal(
      await form.getByRole('textbox', { name: '用途', exact: true }).inputValue(),
      '整理同类产品的功能与用户反馈。',
    );
    await form.getByRole('textbox', { name: '知识库名称' }).fill('不应保存的名称');
    await form.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await form.getByRole('textbox', { name: '知识库名称' }).inputValue(), '产品研究');
    await form.getByRole('textbox', { name: '知识库名称' }).fill('产品研究与规划');
    await form.getByRole('textbox', { name: '用途', exact: true }).fill('持续整理产品规划资料。');
    const failureDb = new DatabaseSync(join(profile, 'storage', 'limea.sqlite'));
    try {
      failureDb.exec(
        "CREATE TRIGGER reject_knowledge_edit BEFORE UPDATE ON knowledge_bases BEGIN SELECT RAISE(FAIL, 'test-save-failure'); END",
      );
      await form.getByRole('button', { name: '保存', exact: true }).click();
      await form.getByRole('alert').waitFor();
      assert.equal(
        await form.getByRole('textbox', { name: '知识库名称' }).inputValue(),
        '产品研究与规划',
        '保存失败保留输入',
      );
      assert.equal(
        (await page.evaluate(() => window.limea.knowledgeRequest({ action: 'listBases' }))).bases!
          .items[0]!.name,
        '产品研究',
        '保存失败不改变已持久化名称',
      );
    } finally {
      failureDb.exec('DROP TRIGGER IF EXISTS reject_knowledge_edit');
      failureDb.close();
    }
    await form.getByRole('button', { name: '保存', exact: true }).click();
    await settings.getByRole('heading', { name: '产品研究与规划', exact: true }).waitFor();
    const saved = await page.evaluate(() => window.limea.knowledgeRequest({ action: 'listBases' }));
    assert.equal(saved.bases!.items.length, 1, '编辑更新原知识库');
    assert.equal(saved.bases!.items[0]!.purpose, '持续整理产品规划资料。');
    await settings.getByRole('button', { name: '停用', exact: true }).click();
    await settings.getByRole('button', { name: '启用', exact: true }).waitFor();
    assert.equal(
      await settings.getByRole('button', { name: '基于此库提问', exact: true }).isDisabled(),
      true,
    );
    await settings.getByRole('button', { name: '返回知识库', exact: true }).click();
    await settings
      .getByRole('button', { name: '打开 产品研究与规划', exact: true })
      .getByText('已停用', { exact: true })
      .waitFor();
    await settings.getByRole('button', { name: '打开 产品研究与规划', exact: true }).click();
    await settings.getByRole('tab', { name: '设置', selected: true }).waitFor();
    await settings.getByRole('button', { name: '启用', exact: true }).click();
    await settings.getByRole('button', { name: '停用', exact: true }).waitFor();
    await form.getByRole('textbox', { name: '用途', exact: true }).fill('尚未保存的用途');
    await settings.getByRole('tab', { name: '素材', exact: true }).click();
    await settings
      .locator('.knowledge-library-heading')
      .getByRole('button', { name: '添加资料', exact: true })
      .click();
    assert.equal(
      await settings
        .getByRole('textbox', { name: '资料路径' })
        .evaluate((input) => input === document.activeElement),
      true,
    );
    await settings.getByRole('textbox', { name: '资料路径' }).fill('E:\\previous-library');
    await settings.getByRole('tab', { name: '素材', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await settings.getByRole('tab', { name: '知识页', selected: true }).waitFor();
    await page.keyboard.press('ArrowRight');
    await settings.getByRole('tab', { name: '整理任务', selected: true }).waitFor();
    await settings.getByRole('button', { name: '返回知识库', exact: true }).click();
    const longName = '学习资料与产品研究'.repeat(8);
    await settings.getByRole('button', { name: '新建知识库', exact: true }).click();
    await configuration.getByRole('textbox', { name: '知识库名称' }).fill(longName);
    await configuration.getByRole('button', { name: '新建知识库', exact: true }).click();
    await settings.getByRole('button', { name: `打开 ${longName}`, exact: true }).waitFor();
    assert.equal(await settings.locator('.knowledge-library-card').count(), 2);
    assert.equal(await settings.locator('.knowledge-welcome-icon').count(), 1);
    const rows = await settings.locator('.knowledge-library-card').evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, bottom: rect.bottom, width: rect.width };
      }),
    );
    assert.equal(rows[0]!.x, rows[1]!.x);
    assert.equal(rows[0]!.width, rows[1]!.width);
    assert.ok(rows[1]!.y > rows[0]!.bottom, '知识库单列排列');
    await settings.screenshot({ path: resolve('artifacts/knowledge-overview.png') });
    await settings.getByRole('button', { name: `打开 ${longName}`, exact: true }).click();
    await settings.getByRole('tab', { name: '素材', selected: true }).waitFor();
    assert.equal(
      await settings.getByRole('textbox', { name: '资料路径' }).count(),
      0,
      '新库不继承另一库的路径',
    );
    await settings.getByRole('textbox', { name: '搜索此库' }).fill('unmatched-term');
    await settings.getByRole('button', { name: '搜索此库' }).click();
    await settings.getByRole('heading', { name: '没有匹配内容。' }).waitFor();
    await settings.getByRole('button', { name: '返回知识库', exact: true }).click();
    await settings.getByRole('button', { name: '打开 产品研究与规划', exact: true }).click();
    await settings.getByRole('tab', { name: '整理任务', selected: true }).waitFor();
    assert.equal(
      await settings.getByRole('textbox', { name: '资料路径' }).inputValue(),
      'E:\\previous-library',
    );
    assert.equal(await settings.getByRole('textbox', { name: '搜索此库' }).inputValue(), '');
    await settings.getByRole('tab', { name: '设置', exact: true }).click();
    assert.equal(
      await form.getByRole('textbox', { name: '用途', exact: true }).inputValue(),
      '尚未保存的用途',
    );
    await settings.getByRole('button', { name: '返回知识库', exact: true }).click();
    await settings.getByRole('button', { name: `打开 ${longName}`, exact: true }).click();
    await settings.getByRole('heading', { name: '没有匹配内容。' }).waitFor();
    assert.equal(
      await settings.getByRole('textbox', { name: '搜索此库' }).inputValue(),
      'unmatched-term',
    );
    await settings.getByRole('button', { name: '返回列表' }).click();
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setMinimumSize(700, 600);
      window.setSize(900, 820);
    });
    await page.waitForFunction(() => innerWidth <= 900);
    assert.equal(
      await settings.evaluate((root) => root.scrollWidth > root.clientWidth),
      false,
      '窄窗口长名称不造成横向溢出',
    );
    await settings.screenshot({ path: resolve('artifacts/knowledge-narrow.png') });
    await settings.getByRole('tab', { name: '设置', exact: true }).click();
    assert.equal(
      await settings.evaluate((root) => root.scrollWidth > root.clientWidth),
      false,
      '设置表单在窄窗口内不横向溢出',
    );
    await settings.screenshot({ path: resolve('artifacts/knowledge-configuration-narrow.png') });
    await settings
      .locator('.knowledge-library-heading')
      .getByRole('button', { name: '添加资料', exact: true })
      .click();
    await settings.getByRole('textbox', { name: '资料路径' }).fill('E:\\study-notes');
    await settings.getByRole('button', { name: '在聊天中整理', exact: true }).click();
    await page.waitForFunction(() => {
      const root = document.querySelector('.workspace-root[data-conversation-mode="work"]');
      return (
        root &&
        !root.hasAttribute('hidden') &&
        root
          .querySelector('.cy-composer .knowledge-input-context')
          ?.textContent?.includes('知识库整理') &&
        root
          .querySelector('.cy-composer .ant-sender-input-slot')
          ?.textContent?.includes('整理这些资料')
      );
    });
    const sessions = await page.evaluate(() =>
      window.limea.listSessions({ conversationMode: 'work', limit: 20 }),
    );
    assert.equal(sessions.items.length, 0, '导入入口只准备草稿，不发送消息或启动模型');
    await page.reload();
    await page.waitForFunction(
      async () => (await window.limea.getStartupState()).phase === 'shell-ready',
    );
    await page.locator('.sidebar-settings').first().click();
    await page.getByRole('button', { name: '知识库', exact: true }).click();
    await settings
      .getByRole('button', { name: '打开 产品研究与规划', exact: true })
      .getByText('持续整理产品规划资料。', { exact: true })
      .waitFor();
    await settings.getByRole('button', { name: `打开 ${longName}`, exact: true }).click();
    await settings.getByRole('tab', { name: '设置', exact: true }).click();
    await settings.getByRole('button', { name: '删除知识库', exact: true }).click();
    const deletion = page.getByRole('dialog');
    await deletion
      .getByText('0 个素材 · 0 个知识页 · 0 个任务 · 0 字节原文', { exact: true })
      .waitFor();
    const deleteButton = deletion.getByRole('button', { name: '删除知识库', exact: true });
    assert.equal(await deleteButton.isDisabled(), true, '未确认名称不能删除');
    await deletion.getByRole('textbox').fill('错误的名称');
    assert.equal(await deleteButton.isDisabled(), true);
    await page.keyboard.press('Escape');
    assert.equal(
      (await page.evaluate(() => window.limea.knowledgeRequest({ action: 'listBases' }))).bases!
        .items.length,
      2,
      '取消保留知识库',
    );
    await settings.getByRole('button', { name: '删除知识库', exact: true }).click();
    await deletion.getByRole('textbox').fill(longName);
    await deleteButton.click();
    await settings.getByRole('button', { name: '打开 产品研究与规划', exact: true }).waitFor();
    assert.equal(await settings.locator('.knowledge-library-card').count(), 1);
    assert.equal(await settings.locator('.knowledge-welcome-icon').count(), 1);
    assert.equal(
      (await page.evaluate(() => window.limea.knowledgeRequest({ action: 'listBases' }))).bases!
        .items.length,
      1,
    );

    await page
      .locator('.settings-navigation:visible')
      .getByRole('button', { name: '外观', exact: true })
      .click();
    await page.getByRole('combobox', { name: '明暗主题' }).click();
    await page.getByRole('option', { name: '浅色', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.locator('.settings-back:visible').click();
    await page.locator('button.sidebar-profile:visible').click();
    const language = page.getByRole('menuitem', { name: /^界面语言/ });
    await language.focus();
    await language.press('ArrowRight');
    const english = page.getByRole('menuitemradio', { name: 'English', exact: true });
    await english.focus();
    await english.press('Enter');
    await page.waitForFunction(() => document.documentElement.lang === 'en-US');
    await page.locator('.workspace-root:visible .sidebar-settings').click();
    await page
      .locator('.settings-navigation:visible')
      .getByRole('button', { name: 'Knowledge base', exact: true })
      .click();
    await settings.getByRole('heading', { name: 'Your knowledge bases', exact: true }).waitFor();
    await settings
      .getByRole('button', { name: 'Open 产品研究与规划', exact: true })
      .getByText('Enabled', { exact: true })
      .waitFor();
    assert.equal(await settings.evaluate((root) => root.scrollWidth > root.clientWidth), false);
    await settings.screenshot({ path: resolve('artifacts/knowledge-overview-light-en.png') });
    await settings.getByRole('button', { name: 'Open 产品研究与规划', exact: true }).click();
    await settings.getByRole('tab', { name: 'Settings', exact: true }).click();
    await form.getByRole('textbox', { name: 'Purpose', exact: true }).waitFor();
    assert.equal(await settings.evaluate((root) => root.scrollWidth > root.clientWidth), false);
    await settings.screenshot({ path: resolve('artifacts/knowledge-settings-light-en.png') });
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    const boundary = relative(tmpdir(), profile);
    assert.ok(boundary && !boundary.startsWith('..') && !isAbsolute(boundary));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
