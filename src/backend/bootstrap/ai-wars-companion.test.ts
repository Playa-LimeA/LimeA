import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { GameSpeechPort } from '../../application/games/kernel/game-speech.ts';
import type { GameModelGateway } from '../../application/games/kernel/model-calls.ts';
import { startAiWarsCompanion } from './ai-wars-companion.ts';

const side = { hero: 'GPT', form: false, hp: 19, power: 1, hand: 4 };
const snapshot = {
  round: 1,
  characterId: 'test',
  ai: side,
  player: { ...side, hero: 'DeepSeek' },
  recent: [
    { side: 'player', kind: 'card', title: '发送请求', amount: 0 },
    { side: 'ai', kind: 'hp', title: '', amount: -1 },
  ],
};
const value = { text: '这一拳我可记下啦。', emotion: 'surprised' };
async function fixture(
  t: TestContext,
  request: GameModelGateway['request'],
  speech?: GameSpeechPort,
) {
  const dir = mkdtempSync(join(tmpdir(), 'limea-bridge-'));
  const file = join(dir, 'bridge.json');
  const bridge = startAiWarsCompanion(
    dir,
    {
      list: async () => [
        {
          characterId: 'test',
          revision: 7,
          name: '星铃',
          description: '私密设定',
          avatar:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==',
          portrait: null,
        },
      ],
    },
    { request },
    speech,
  );
  t.after(() => {
    bridge.close();
    rmSync(dir, { force: true, recursive: true });
  });
  for (let i = 0; i < 100 && !existsSync(file); i++) await delay(10);
  const { port, token } = JSON.parse(readFileSync(file, 'utf8'));
  const base = 'http://127.0.0.1:' + port + '/v1/';
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const post = (body: unknown, options: RequestInit = {}) =>
    fetch(base + 'react', { method: 'POST', body: JSON.stringify(body), headers, ...options });
  return { base, headers, post, bridge, file };
}
test('AI 对战只公开人设名称和标识，拒绝跨源、无凭据、私有字段与未知角色', async (t) => {
  let count = 0;
  const { base, headers, post, bridge, file } = await fixture(t, async () => {
    count++;
    return { value };
  });
  assert.equal((await fetch(base + 'characters')).status, 403);
  assert.equal(
    (await fetch(base + 'characters', { headers: { ...headers, Origin: 'null' } })).status,
    403,
  );
  assert.deepEqual(await (await fetch(base + 'characters', { headers })).json(), {
    matchContext: true,
    characters: [{ id: 'test', name: '星铃', avatar: true, voice: false }],
  });
  assert.equal((await post({ ...snapshot, handCards: ['私有'] })).status, 400);
  assert.equal((await post({ ...snapshot, player: { ...side, deck: [] } })).status, 400);
  assert.equal(
    (await post({ ...snapshot, recent: Array(6).fill(snapshot.recent[0]) })).status,
    400,
  );
  assert.equal((await post('x'.repeat(8193))).status, 400);
  assert.equal((await post({ ...snapshot, characterId: 'missing' })).status, 404);
  assert.equal(count, 0);
  bridge.close();
  assert.equal(existsSync(file), false);
});
test('传入当前角色修订和公开战况，内置人设独立，丢弃不合格回复和错误详情', async (t) => {
  const calls: Parameters<GameModelGateway['request']>[0][] = [];
  const { post, file, bridge } = await fixture(t, async (input) => {
    calls.push(input);
    if (calls.length === 3) return { value: { ...value, text: '<b>不允许</b>' } };
    if (calls.length === 4) throw Error('private');
    return { value };
  });
  assert.deepEqual(await (await post(snapshot)).json(), value);
  assert.deepEqual(calls[0]?.character, { characterId: 'test', revision: 7, name: '星铃' });
  assert.match(calls[0]!.prompt, /发送请求/);
  assert.equal(calls[0]?.singleAttempt, true);
  assert.equal((await post({ ...snapshot, characterId: '' })).status, 200);
  assert.equal(calls[1]?.character, undefined);
  assert.match(calls[1]!.prompt, /白龙/);
  assert.equal((await post(snapshot)).status, 502);
  const response = await post(snapshot);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {});
  writeFileSync(file, 'new instance');
  bridge.close();
  assert.equal(readFileSync(file, 'utf8'), 'new instance');
});
test('对局中单次请求互斥，断开连接中止模型并释放名额', { timeout: 6000 }, async (t) => {
  const started = Promise.withResolvers<void>(),
    cancelled = Promise.withResolvers<void>();
  let first = true;
  const { post } = await fixture(t, async ({ signal }) => {
    if (first) {
      first = false;
      started.resolve();
      await new Promise<void>((resolve) =>
        signal.addEventListener(
          'abort',
          () => {
            cancelled.resolve();
            resolve();
          },
          { once: true },
        ),
      );
    }
    return { value };
  });
  const controller = new AbortController();
  const result = post(snapshot, { signal: controller.signal }).catch(() => null);
  await started.promise;
  assert.equal((await post(snapshot)).status, 429);
  controller.abort();
  await cancelled.promise;
  await result;
  assert.equal((await post(snapshot)).status, 200);
});
test('聊天可在开局发起，头像只取库内图片，语音只读模型回复且可处理早到事件', async (t) => {
  const speech: GameSpeechPort = {
    library: async () => ({
      enabled: true,
      profiles: [{ profileId: 'p', name: 'voice' }],
      characterBindings: { test: 'p' },
    }),
    start: async (input) => {
      assert.equal(input.text, value.text);
      assert.equal(input.profileId, 'p');
      assert.equal(
        f.bridge.routeSpeechEvent({
          requestId: input.requestId,
          type: 'complete',
          cacheKey: 'clip',
          cached: true,
        }),
        true,
      );
    },
    audio: async (key) => {
      assert.equal(key, 'clip');
      return { format: 'wav', base64: 'YWI=' };
    },
    cancel: async () => {},
  };
  const f = await fixture(
    t,
    async (input) => {
      assert.match(input.prompt, /你猜/);
      assert.match(input.prompt, /上局/);
      return { value };
    },
    speech,
  );
  const { base, headers } = f;
  assert.equal(f.bridge.routeSpeechEvent({ requestId: 'unrelated', type: 'cancelled' }), false);
  const get = (path: string) => fetch(base + path, { headers });
  assert.equal((await get('avatar?id=wrong')).status, 404);
  assert.match((await (await get('avatar?id=test')).json()).base64, /^iVBOR/);
  assert.equal((await (await get('characters')).json()).characters[0].voice, true);
  const chat = (message: string) =>
    fetch(base + 'chat', {
      headers,
      method: 'POST',
      body: JSON.stringify({
        ...snapshot,
        recent: [],
        message,
        history: [{ side: 'player', text: '上局' }],
      }),
    });
  assert.equal((await chat(' '.repeat(4))).status, 400);
  assert.equal((await chat('字'.repeat(161))).status, 400);
  const reply = await (await chat('你猜')).json();
  assert.equal(reply.text, value.text);
  assert.ok(reply.voiceId);
  const url = 'voice?id=' + reply.voiceId;
  assert.deepEqual(await (await get(url)).json(), { format: 'wav', base64: 'YWI=' });
  assert.equal((await get(url)).status, 404);
});
test('语音取消后仍认领迟到事件，无绑定时保留文字', { timeout: 5000 }, async (t) => {
  let enabled = true;
  const started = Promise.withResolvers<string>(),
    cancelled = Promise.withResolvers<string>();
  const f = await fixture(t, async () => ({ value }), {
    library: async () => ({
      enabled,
      profiles: [{ profileId: 'p', name: 'test' }],
      characterBindings: { test: 'p' },
    }),
    start: async (input) => started.resolve(input.requestId),
    cancel: async (id) => cancelled.resolve(id),
    audio: async () => {
      throw Error('no audio');
    },
  });
  const speak = async (signal?: AbortSignal) => {
    const reply = await (await f.post(snapshot)).json();
    assert.equal(reply.text, value.text);
    return fetch(f.base + 'voice?id=' + reply.voiceId, {
      headers: f.headers,
      signal: signal ?? null,
    });
  };
  const ac = new AbortController();
  const attempt = speak(ac.signal).catch(() => null);
  const id = await started.promise;
  ac.abort();
  await attempt;
  assert.equal(await cancelled.promise, id);
  assert.equal(f.bridge.routeSpeechEvent({ requestId: id, type: 'error', code: 'late' }), true);
  enabled = false;
  assert.equal((await speak()).status, 404);
});

test('试听只合成固定问候，独立于聊天，与对局共用语音通道', { timeout: 5000 }, async (t) => {
  let requests = 0;
  const started = Promise.withResolvers<string>();
  const f = await fixture(
    t,
    async () => {
      requests++;
      return { value };
    },
    {
      library: async () => ({
        enabled: true,
        profiles: [{ profileId: 'p', name: 'demo' }],
        characterBindings: { test: 'p' },
      }),
      start: async (input) => {
        assert.equal(input.profileId, 'p');
        assert.equal(input.text, '你好呀，能听到我的声音吗？一起玩一局吧！');
        started.resolve(input.requestId);
      },
      cancel: async () => {},
      audio: async () => ({ format: 'mp3', base64: 'AA==' }),
    },
  );
  const preview = (body: unknown, headers: Record<string, string> = f.headers) =>
    fetch(f.base + 'voice-test', { method: 'POST', headers, body: JSON.stringify(body) });
  const role = { characterId: 'test' };
  assert.equal((await preview(role, {})).status, 403);
  assert.equal((await preview({ ...role, text: '注入' })).status, 400);
  assert.equal((await preview({ characterId: 'gone' })).status, 404);
  const res = preview(role);
  const requestId = await started.promise;
  assert.equal((await preview(role)).status, 429);
  assert.equal((await fetch(f.base + 'voice?id=unclaimed', { headers: f.headers })).status, 429);
  f.bridge.routeSpeechEvent({ requestId, type: 'complete', cacheKey: 'cache', cached: true });
  assert.deepEqual(await (await res).json(), { format: 'mp3', base64: 'AA==' });
  assert.equal(requests, 0);
});

test('自动短评和主动聊天接收相同的本局摘要、原文与公开护甲，不留存上一局内容', async (t) => {
  const calls: string[] = [];
  const { base, headers, post } = await fixture(t, async (input) => {
    calls.push(input.prompt);
    return { value };
  });
  const history = Array.from({ length: 64 }, (_, i) => ({
    side: i % 2 ? 'ai' : 'player',
    text: i === 0 ? '蓝鲸暗号' : '你还记得吗'.repeat(15),
  }));
  const body = { ...snapshot, summary: '约好一起看星星', armor: { player: 3, ai: 0 }, history };
  assert.equal((await post(body)).status, 200);
  assert.equal(
    (
      await fetch(base + 'chat', {
        headers,
        method: 'POST',
        body: JSON.stringify({ ...body, message: '接着聊' }),
      })
    ).status,
    200,
  );
  for (const prompt of calls) {
    assert.match(prompt, /约好一起看星星/);
    assert.match(prompt, /蓝鲸暗号/);
    assert.match(prompt, /"armor":\{"player":3,"ai":0\}/);
  }
  assert.doesNotMatch(calls[0]!, /接着聊/);
  assert.equal(calls[1]!.split('接着聊').length, 2);
  assert.equal((await post(snapshot)).status, 200);
  assert.doesNotMatch(calls[2]!, /星星|蓝鲸暗号/);
  for (const invalid of [
    { history: Array(97).fill(history[0]) },
    { summary: 'a'.repeat(1001) },
    { armor: { player: 3, ai: 0, handCards: [] } },
    { history: [{ side: 'system', text: 'x' }] },
    { history: Array(46).fill({ side: 'player', text: 'a'.repeat(160) }) },
  ]) {
    assert.equal((await post({ ...body, ...invalid })).status, 400);
  }
  assert.equal(
    (await post({ ...snapshot }, { body: ' '.repeat(65536) + JSON.stringify(snapshot) })).status,
    400,
  );
  assert.equal(calls.length, 3);
});

test('早期对话压缩不创建人设对话或语音，超长或非法摘要不能覆盖原文', async (t) => {
  let calls = 0;
  const { base, headers } = await fixture(t, async (input) => {
    calls++;
    assert.equal(input.character, undefined);
    assert.match(input.prompt, /海盐/);
    assert.match(input.prompt, /柠檬/);
    return { value: { summary: calls === 1 ? '改为柠檬' : '字'.repeat(1001) } };
  });
  const history = [{ side: 'player', text: '改为柠檬' }];
  const send = (body: unknown) =>
    fetch(base + 'summary', { headers, method: 'POST', body: JSON.stringify(body) });
  assert.equal((await send({ summary: '海盐', history: [] })).status, 400);
  assert.equal((await send({ summary: '海盐', history, handCards: [] })).status, 400);
  assert.deepEqual(await (await send({ summary: '海盐', history })).json(), {
    summary: '改为柠檬',
  });
  assert.equal((await send({ summary: '海盐', history })).status, 502);
  assert.equal(calls, 2);
});
test('摘要处理中仍可聊天，离局中止摘要', { timeout: 6000 }, async (t) => {
  const started = Promise.withResolvers<void>(),
    cancelled = Promise.withResolvers<void>();
  const { base, headers } = await fixture(t, async (input) => {
    if (input.prompt.includes('续聊笔记')) {
      started.resolve();
      await new Promise<void>((resolve) =>
        input.signal.addEventListener(
          'abort',
          () => {
            cancelled.resolve();
            resolve();
          },
          { once: true },
        ),
      );
    }
    return { value };
  });
  const controller = new AbortController();
  const history = [{ side: 'ai', text: '你好' }];
  const pending = fetch(base + 'summary', {
    method: 'POST',
    headers,
    signal: controller.signal,
    body: JSON.stringify({ history, summary: '' }),
  }).catch(() => null);
  await started.promise;
  const result = await fetch(base + 'chat', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...snapshot, history, message: '在吗' }),
  });
  assert.equal(result.status, 200);
  controller.abort();
  await cancelled.promise;
  await pending;
});
