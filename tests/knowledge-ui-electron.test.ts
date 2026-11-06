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
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve('.')],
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
    await settings.getByRole('combobox', { name: '选择知识库', exact: true }).click();
    await page.getByRole('option', { name: '页外知识库50', exact: true }).click();
    await settings.getByText('尚无素材。请在聊天中提供路径导入。', { exact: true }).waitFor();
    await settings.getByRole('button', { name: '刷新', exact: true }).click();
    await settings.getByRole('button', { name: '更多知识库', exact: true }).waitFor();
    await settings
      .getByRole('combobox', { name: '选择知识库', exact: true })
      .filter({ hasText: '页外知识库50' })
      .waitFor();
    await settings.getByRole('combobox', { name: '选择知识库', exact: true }).click();
    await page.getByRole('option', { name: '桌面知识库', exact: true }).click();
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
        root.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.value.includes('task_ui')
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

test('知识库页内配置、创建与修改持久化、键盘切换和窄窗导入草稿', { timeout: 90000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'limea-knowledge-design-'));
  let app: ElectronApplication | undefined;
  const errors: string[] = [];
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LIMEA_USER_DATA_DIR: profile,
      LIMEA_DISABLE_SANDBOX_SETUP: '1',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.ELECTRON_RENDERER_URL;
    app = await electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as string,
      args: [resolve('.')],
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
    await settings.getByRole('heading', { name: '产品研究', exact: true }).waitFor();
    await settings.getByText('整理同类产品的功能与用户反馈。', { exact: true }).waitFor();
    await settings.screenshot({ path: resolve('artifacts/knowledge-library-empty.png') });
    await settings.getByRole('button', { name: '修改知识库', exact: true }).click();
    await configuration.getByRole('heading', { name: '知识库配置', exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0, '修改知识库同样使用页内配置');
    assert.equal(
      await configuration.getByRole('textbox', { name: '用途', exact: true }).inputValue(),
      '整理同类产品的功能与用户反馈。',
    );
    await configuration.getByRole('textbox', { name: '知识库名称' }).fill('不应保存的名称');
    await configuration.getByRole('button', { name: '取消', exact: true }).click();
    await settings.getByRole('heading', { name: '产品研究', exact: true }).waitFor();
    await settings.getByRole('button', { name: '修改知识库', exact: true }).click();
    await configuration.getByRole('textbox', { name: '知识库名称' }).fill('产品研究与规划');
    await configuration
      .getByRole('textbox', { name: '用途', exact: true })
      .fill('持续整理产品规划资料。');
    await configuration.getByRole('button', { name: '保存', exact: true }).click();
    await settings.getByRole('heading', { name: '产品研究与规划', exact: true }).waitFor();
    const saved = await page.evaluate(() => window.limea.knowledgeRequest({ action: 'listBases' }));
    assert.equal(saved.bases!.items.length, 1, '编辑更新原知识库');
    assert.equal(saved.bases!.items[0]!.purpose, '持续整理产品规划资料。');
    await settings.getByRole('button', { name: '添加资料', exact: true }).click();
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
    const longName = '学习资料与产品研究'.repeat(8);
    await settings.getByRole('button', { name: '新建知识库', exact: true }).click();
    await configuration.getByRole('textbox', { name: '知识库名称' }).fill(longName);
    await configuration.getByRole('button', { name: '新建知识库', exact: true }).click();
    await settings.getByRole('heading', { name: longName, exact: true }).waitFor();
    await settings.getByRole('tab', { name: '素材', selected: true }).waitFor();
    assert.equal(await settings.getByRole('textbox', { name: '资料路径' }).inputValue(), '');
    await settings.getByRole('textbox', { name: '搜索此库' }).fill('unmatched-term');
    await settings.getByRole('button', { name: '搜索此库' }).click();
    await settings.getByRole('heading', { name: '没有匹配内容。' }).waitFor();
    await settings.getByRole('button', { name: '返回列表' }).click();
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setMinimumSize(700, 600);
      window.setSize(900, 820);
    });
    await page.waitForFunction(() => innerWidth <= 900);
    await settings.getByRole('button', { name: '添加资料', exact: true }).waitFor();
    assert.equal(
      await settings.evaluate((root) => root.scrollWidth > root.clientWidth),
      false,
      '窄窗口长名称不造成横向溢出',
    );
    await settings.screenshot({ path: resolve('artifacts/knowledge-narrow.png') });
    await settings.getByRole('button', { name: '修改知识库', exact: true }).click();
    await configuration.getByRole('heading', { name: '知识库配置', exact: true }).waitFor();
    assert.equal(
      await configuration.evaluate((root) => root.scrollWidth > root.clientWidth),
      false,
      '配置页面在窄窗口内不横向溢出',
    );
    await configuration.screenshot({
      path: resolve('artifacts/knowledge-configuration-narrow.png'),
    });
    await configuration.getByRole('button', { name: '返回知识库', exact: true }).click();
    await settings.getByRole('textbox', { name: '资料路径' }).fill('E:\\study-notes');
    await settings.getByRole('button', { name: '在聊天中整理', exact: true }).click();
    await page.waitForFunction(() => {
      const root = document.querySelector('.workspace-root[data-conversation-mode="work"]');
      return (
        root &&
        !root.hasAttribute('hidden') &&
        root
          .querySelector<HTMLTextAreaElement>('.cy-composer textarea')
          ?.value.includes('E:\\study-notes')
      );
    });
    const sessions = await page.evaluate(() =>
      window.limea.listSessions({ conversationMode: 'work', limit: 20 }),
    );
    assert.equal(sessions.items.length, 0, '导入入口只准备草稿，不发送消息或启动模型');
    assert.deepEqual(errors, []);
  } finally {
    await app?.close();
    const boundary = relative(tmpdir(), profile);
    assert.ok(boundary && !boundary.startsWith('..') && !isAbsolute(boundary));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
