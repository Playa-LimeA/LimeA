import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import electronPath from 'electron';
import { _electron as electron, type ElectronApplication } from 'playwright';
import type { DesktopApi } from '../src/shared/contracts/app.ts';
import type { MomentPost } from '../src/shared/contracts/moments.ts';
import { protocolStream } from './fixtures/model-protocol-stream.ts';

declare const window: Window & { limea: DesktopApi };

test(
  '聊天页后台按角色卡和本人记忆发圈，只回应用户的点名帖及评论插话',
  { timeout: 160_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-moments-model-'));
    const requests: string[] = [];
    const generated = '试了那副旧望远镜，今晚的月牙清楚多了。';
    const comment = '今夜风小，拿上望远镜，我们可以一起去屋顶。';
    const server = createServer(async (request, response) => {
      const parts: Buffer[] = [];
      for await (const chunk of request) parts.push(Buffer.from(chunk));
      requests.push(Buffer.concat(parts).toString('utf8'));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        protocolStream('chat-completions', {
          chunks: [
            JSON.stringify({ publish: true, text: requests.length === 1 ? generated : comment }),
          ],
        }),
      );
    });
    let app: ElectronApplication | undefined;
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const env = {
        ...process.env,
        LIMEA_USER_DATA_DIR: directory,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
      };
      delete env['ELECTRON_RUN_AS_NODE'];
      delete env['ELECTRON_RENDERER_URL'];
      app = await electron.launch({
        executablePath: electronPath as unknown as string,
        args: [resolve('.')],
        env: Object.fromEntries(
          Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
      });
      const page = await app.firstWindow();
      await page.locator('.workspace-sidebar').first().waitFor();
      const actorId = await page.evaluate(
        async (baseURL) => {
          const api = window.limea;
          const initialCircle = await api.momentsRequest({ op: 'read' });
          if (initialCircle.enabled) throw new Error('新资料库应默认关闭朋友圈');
          const provider = (await api.listModelServices())
            .flatMap((v) => v.channels)
            .find((c) => c.providerId === 'deepseek')!;
          const offeringId = provider.models.find(
            (model) => model.apiModelId === 'deepseek-v4-pro',
          )!.offeringId;
          const saved = await api.saveModelSettings({
            name: '圈内模型测试',
            makeActive: true,
            providerId: provider.providerId,
            protocol: 'chat-completions',
            defaultOfferingId: offeringId,
            models: [{ offeringId, settings: { maxOutputTokens: 1024 } }],
            apiKey: 'moments-local-test',
            baseURL,
          });
          const owner = await api.characterLibrary({ type: 'create', name: '小望' });
          const other = await api.characterLibrary({ type: 'create', name: '墨禾' });
          await api.characterLibrary({
            type: 'save',
            characterId: owner.characterId,
            name: owner.name,
            expectedRevision: owner.revision,
            description: '屋顶天文台的值班员',
            texts: owner.texts,
          });
          const initial = (await api.memory.getOverview()).settings;
          await api.memory.saveSettings({
            requestKey: crypto.randomUUID(),
            expectedRevision: initial.revision,
            enabled: true,
            profileEnabled: true,
            workspaceEnabled: true,
            characterEnabled: true,
            pluginsEnabled: false,
            modelSelection: {
              profileId: saved.profiles.find((profile) => profile.name === '圈内模型测试')!
                .profileId,
              offeringId,
            },
          });
          const memories = [
            { kind: 'character', scopeKey: owner.characterId, text: '熟悉铜制望远镜' },
            { kind: 'character', scopeKey: other.characterId, text: '私下练习海潮曲' },
            { kind: 'profile', scopeKey: 'global', text: '全局偏好折纸' },
            {
              kind: 'workspace',
              scopeKey: (await api.getWorkspaces('work')).defaultWorkspace.workspaceId,
              text: '约定文档编码',
            },
          ] as const;
          for (const { kind, scopeKey, text } of memories) {
            const bucket = await api.memory.ensureBucket({ kind, scopeKey });
            await api.memory.mutate({
              requestKey: crypto.randomUUID(),
              op: 'add',
              bucketId: bucket.bucketId,
              expectedVersion: bucket.version,
              text,
              classification: 'fact',
            });
          }
          await api.momentsRequest({
            op: 'member',
            characterId: owner.characterId,
            change: { joined: true, post: 'high', comment: 'off', like: 'off' },
          });
          await api.momentsRequest({ op: 'enable', enabled: true });
          return owner.characterId;
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      );
      // Keep the feed closed for the entire paid-action path.
      async function waitForPost(matches: (post: MomentPost) => boolean, timeout: number) {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
          const result = await page.evaluate(() => window.limea.momentsRequest({ op: 'read' }));
          assert.equal(result.status, 'ready');
          if (result.posts.some(matches)) return;
          await delay(500);
        }
        assert.fail(`未等到角色互动，模型请求数 ${requests.length}`);
      }
      await waitForPost((post) => post.author.id === actorId, 90_000);
      const state = await page.evaluate(() =>
        window.limea.momentsRequest({ op: 'pace', pace: 'respond-only' }),
      );
      assert.equal(state.posts[0]?.text, generated);
      assert.equal(requests.length, 1);
      assert.match(requests[0]!, /屋顶天文台的值班员/);
      assert.match(requests[0]!, /熟悉铜制望远镜/);
      assert.doesNotMatch(requests[0]!, /私下练习海潮曲|全局偏好折纸|约定文档编码/);

      const postText = '@小望 今晚适合去屋顶看月亮吗？';
      const postId = await page.evaluate(
        async ({ actorId, postText }) => {
          const api = window.limea;
          await api.momentsRequest({
            op: 'member',
            characterId: actorId,
            change: { comment: 'high' },
          });
          const id = crypto.randomUUID();
          await api.momentsRequest({ op: 'post', id, text: postText, mentions: [actorId] });
          return id;
        },
        { actorId, postText },
      );
      await waitForPost((post) => post.id === postId && post.replies.length > 0, 40_000);
      const followup = '@小望 现在风小了吗？';
      const commentId = await page.evaluate(
        async ({ actorId, postId, followup }) => {
          const id = crypto.randomUUID();
          await window.limea.momentsRequest({
            op: 'comment',
            postId,
            id,
            text: followup,
            mentions: [actorId],
          });
          return id;
        },
        { actorId, postId, followup },
      );
      await waitForPost(
        (post) =>
          post.id === postId &&
          post.replies.some((reply) => reply.author.id === actorId && reply.replyTo === commentId),
        15_000,
      );
      const circle = await page.evaluate(() =>
        window.limea.momentsRequest({ op: 'enable', enabled: false }),
      );
      assert.deepEqual(
        circle.posts.map((post) => post.author.id),
        ['$user', actorId],
      );
      assert.deepEqual(
        circle.posts[0]!.replies.map((reply) => [reply.author.id, reply.text, reply.replyTo]),
        [
          [actorId, comment, undefined],
          ['$user', followup, undefined],
          [actorId, comment, commentId],
        ],
      );
      assert.equal(requests.length, 3);
      assert.match(requests[1]!, /屋顶天文台的值班员/);
      assert.match(requests[1]!, /熟悉铜制望远镜/);
      assert.ok(requests[1]!.includes(postText));
      assert.doesNotMatch(requests[1]!, /私下练习海潮曲|全局偏好折纸|约定文档编码/);
      assert.ok(requests[2]!.includes(followup));
    } finally {
      try {
        await app?.close();
      } finally {
        await new Promise<void>((done) => server.close(() => done()));
        await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  },
);
