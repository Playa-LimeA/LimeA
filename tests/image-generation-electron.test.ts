import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import { readProtocolStream } from './fixtures/read-protocol-stream.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

for (const protocol of ['chat-completions', 'anthropic'] as const)
  test('生图设置、逐张调用、参考图和历史图库 ' + protocol, { timeout: 90000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'limea-image-generation-'));
    const count = protocol === 'anthropic' ? 4 : 2;
    const imageModel = protocol === 'anthropic' ? 'storefront-image-v2' : 'gpt-image-1';
    const question =
      count === 4
        ? '参考上传的商品照生成四张图，第二张参考第一张。'
        : '生成两张图，第二张参考第一张。';
    const portrait = await sharp({
      create: { width: 120, height: 900, channels: 3, background: '#348652' },
    })
      .png()
      .toBuffer();
    const landscape = await sharp({
      create: { width: 1200, height: 90, channels: 3, background: '#517099' },
    })
      .png()
      .toBuffer();
    const editHashes: string[] = [];
    let firstRef = '';
    const finish = Promise.withResolvers<void>();
    const calls: string[] = [];
    const errors: string[] = [];
    let step = 0;
    const server = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        if (req.url?.includes('/images/')) {
          calls.push(req.url);
          assert.equal(req.headers.authorization, 'Bearer fixture-image');
          if (req.url.endsWith('/edits')) {
            assert.match(String(req.headers['content-type']), /multipart/);
            const form = await new Response(Uint8Array.from(body), {
              headers: { 'content-type': String(req.headers['content-type']) },
            }).formData();
            const file = form.get('image[]') ?? form.get('image');
            assert.ok(file instanceof Blob);
            editHashes.push(
              createHash('sha256')
                .update(new Uint8Array(await file.arrayBuffer()))
                .digest('hex'),
            );
            assert.equal(form.get('n'), '1');
            assert.equal(form.get('model'), imageModel);
          } else {
            const request = JSON.parse(body.toString());
            assert.equal(request.n, 1);
            assert.equal(request.model, imageModel);
          }
          res.setHeader('content-type', 'application/json');
          res.setHeader('x-request-id', 'req-fixture-image-end');
          res.end(
            JSON.stringify({
              data: [{ b64_json: (calls.length % 2 ? portrait : landscape).toString('base64') }],
            }),
          );
          return;
        }
        const payload = body.toString();
        const parsed = JSON.parse(payload);
        assert.ok(
          parsed.tools.some(
            (tool: { name?: string; function?: { name: string } }) =>
              (tool.name ?? tool.function?.name) === 'GenerateImage',
          ),
        );
        step++;
        res.setHeader('content-type', 'text/event-stream');
        if (step === 1) {
          const attachment = payload.match(/attachment:[a-f0-9-]{36}/)?.[0];
          if (count === 4) assert.ok(attachment, '应向聊天模型公开已绑定图片的引用');
          res.end(
            readProtocolStream(
              protocol,
              {
                prompt: 'A product cover',
                ...(count === 4 ? { referenceImages: [attachment] } : {}),
              },
              { name: 'GenerateImage', callId: 'image-first' },
            ),
          );
        } else if (step === 2) {
          const ref = payload.match(/generated:[a-f0-9-]{36}/)?.[0];
          assert.ok(ref, '第二步必须能引用已成功的第一张图');
          firstRef = ref;
          res.end(
            readProtocolStream(
              protocol,
              { prompt: 'Keep the product and change the scene', referenceImages: [ref] },
              { name: 'GenerateImage', callId: 'image-second' },
            ),
          );
        } else if (step <= count)
          res.end(
            readProtocolStream(
              protocol,
              { prompt: 'Product detail ' + step },
              { name: 'GenerateImage', callId: 'image-' + step },
            ),
          );
        else {
          await finish.promise;
          res.end(
            protocolStream(protocol, { chunks: ['套图已完成\n\n![商品主图](' + firstRef + ')'] }),
          );
        }
      } catch (e) {
        errors.push(String(e));
        res.writeHead(400);
        res.end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const base = 'http://127.0.0.1:' + addr.port + '/v1';
    let app: ElectronApplication | undefined;
    async function launch(debug: '1' | 'verbose' | '0') {
      const env = {
        ...process.env,
        LIMEA_USER_DATA_DIR: dir,
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
        LIMEA_MODEL_HTTP_DEBUG: debug,
      };
      delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE;
      delete (env as NodeJS.ProcessEnv).ELECTRON_RENDERER_URL;
      app = await electron.launch({
        executablePath: electronPath as unknown as string,
        args: [resolve('.')],
        env,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(14000);
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.waitForFunction(
        async () =>
          (await (window as unknown as { limea: DesktopApi }).limea.getStartupState()).phase ===
          'shell-ready',
      );
      return page;
    }
    try {
      const page = await launch(count === 2 ? '1' : 'verbose');
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: '服务配置', exact: true }).click();
      const toggle = page.getByRole('switch', { name: '启用生图工具' });
      await toggle.click();
      await page.locator('#generation-endpoint').fill(base);
      await page.locator('#generation-key').fill('fixture-image');
      const modelField = page.getByRole('textbox', { name: '生图模型', exact: true });
      assert.equal(await modelField.inputValue(), 'gpt-image-1.5');
      await page.getByRole('button', { name: '选择生图模型' }).click();
      await page.getByRole('menuitemradio', { name: 'gpt-image-1', exact: true }).click();
      assert.equal(await modelField.inputValue(), 'gpt-image-1');
      await page.getByRole('button', { name: '保存并启用' }).click();
      const save = page.getByRole('button', { name: '保存设置', exact: true });
      await save.waitFor();
      if (protocol === 'anthropic') {
        await modelField.focus();
        await modelField.press('ControlOrMeta+a');
        await modelField.pressSequentially(imageModel);
        assert.equal(await modelField.inputValue(), imageModel);
        await save.click();
        await page.waitForFunction(
          async (expected) =>
            (await (window as unknown as { limea: DesktopApi }).limea.getImageGenerationSettings())
              .model === expected,
          imageModel,
        );
      }
      await page.evaluate(
        async ({ base, protocol }) => {
          const api = (window as unknown as { limea: DesktopApi }).limea;
          const c = await api.getImageGenerationSettings();
          if (!c.hasKey || c.maxReferences !== 0 || 'credential' in c)
            throw new Error('自定义服务的初始能力或凭据投影错误');
          await api.saveImageGenerationSettings({
            endpoint: c.endpoint,
            enabled: true,
            model: c.model,
            references: 'images',
            expectedRevision: c.revision,
          });
          const providerId = protocol === 'anthropic' ? 'anthropic' : 'deepseek';
          const channel = (await api.listModelServices())
            .flatMap((p) => p.channels)
            .find((c) => c.providerId === providerId)!;
          const model = channel.models.find(
            (m) =>
              m.apiModelId === (protocol === 'anthropic' ? 'claude-fable-5-1' : 'deepseek-v4-pro'),
          )!;
          await api.saveDefaultPermission('auto');
          await api.saveModelSettings({
            name: 'Offline image test',
            providerId,
            protocol,
            baseURL: base,
            apiKey: 'fixture-chat',
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: { maxOutputTokens: 512 } }],
          });
        },
        { base, protocol },
      );
      await page.reload();
      const composer = page.locator('.cy-composer textarea');
      if (count === 4) {
        await app!.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
        }, resolve('docs/assets/readme/avatar/hotaru.png'));
        await page.locator('.composer-add-trigger').click();
        await page.getByRole('menuitem', { name: '上传附件' }).click();
        await page.locator('.composer-attachment[data-status="ready"]').waitFor();
      }
      await composer.fill(question);
      await composer.press('Enter');
      await page.getByRole('button', { name: '允许本次运行', exact: true }).click();
      const gallery = page.getByRole('region', { name: '本轮生成的图片' });
      await gallery.getByRole('tab').nth(1).click();
      await gallery
        .getByRole('tab', { selected: true })
        .filter({ has: page.locator('img') })
        .waitFor();
      finish.resolve();
      await page.getByTestId('chat').getByText('套图已完成', { exact: true }).waitFor();
      await page.getByTestId('chat').getByText('商品主图', { exact: true }).waitFor();
      const reply = page.locator('article').filter({ has: gallery });
      await reply.locator('.chat-message-actions').waitFor({ state: 'attached' });
      assert.ok(
        await reply.evaluate((article) => {
          const host = article.querySelector('.chat-generation-gallery')!;
          const contents = [...article.querySelectorAll('.chat-assistant-content')];
          const actions = article.querySelector('.chat-message-actions')!;
          const precedes = (a: Element, b: Element) =>
            Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
          return (
            contents.length > 0 &&
            contents.every((part) => precedes(part, host)) &&
            !host.closest('.chat-process') &&
            precedes(host, actions)
          );
        }),
      );
      await gallery.getByRole('tab', { selected: true, name: /^2 ·/ }).waitFor();
      assert.equal(await gallery.getByRole('tab').count(), count);
      const frame = gallery.locator('.original-image img');
      await frame.waitFor();
      const decodedSize = async (image: HTMLImageElement) => {
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      };
      assert.deepEqual(await frame.evaluate(decodedSize), [1200, 90]);
      assert.deepEqual(
        await gallery.locator('.thumbnail img').first().evaluate(decodedSize),
        [120, 900],
      );
      assert.equal(await frame.evaluate((el) => getComputedStyle(el).objectFit), 'contain');
      for (const selector of [
        '.gallery-viewport',
        '.preview-frame',
        '.thumbnail',
        '.thumbnail img',
      ]) {
        assert.equal(
          await gallery
            .locator(selector)
            .first()
            .evaluate((el) => getComputedStyle(el).backgroundColor),
          'rgba(0, 0, 0, 0)',
          selector,
        );
      }
      const layout = await gallery.getByRole('tablist').evaluate((rail) => ({
        width: rail.clientWidth,
        tab: rail.children[0]!.getBoundingClientRect().width,
        gap: parseFloat(getComputedStyle(rail).columnGap),
        overflow: rail.scrollWidth > rail.clientWidth,
      }));
      assert.ok(Math.abs(3 * layout.tab + 2 * layout.gap - layout.width) < 2);
      assert.equal(layout.overflow, count > 3);
      const firstHash = await page.evaluate(
        async ({ ref }) => {
          const api = (window as unknown as { limea: DesktopApi }).limea;
          const sessionId = document
            .querySelector('.sidebar-session[data-session-id]')!
            .getAttribute('data-session-id')!;
          const messageId = document
            .querySelector('.chat-generation-gallery')!
            .closest('article')!
            .getAttribute('data-message-id')!;
          const { data } = await api.getGeneratedImage({
            sessionId,
            messageId,
            executionId: ref.slice('generated:'.length),
          });
          return Array.from(
            new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(data))),
            (b) => b.toString(16).padStart(2, '0'),
          ).join('');
        },
        { ref: firstRef },
      );
      assert.equal(editHashes.at(-1), firstHash);
      assert.deepEqual(
        calls,
        count === 2
          ? ['/v1/images/generations', '/v1/images/edits']
          : [
              '/v1/images/edits',
              '/v1/images/edits',
              '/v1/images/generations',
              '/v1/images/generations',
            ],
      );
      assert.deepEqual(errors, []);
    } catch (e) {
      throw new Error(
        String(e) +
          '; model steps ' +
          step +
          '; image calls ' +
          JSON.stringify(calls) +
          '; errors ' +
          errors.join(', '),
        { cause: e },
      );
    } finally {
      finish.resolve();
      await app?.close();
      server.closeAllConnections();
      server.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
