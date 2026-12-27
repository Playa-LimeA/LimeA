import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ModelServiceVendor, ModelSettingsView } from '../../shared/contracts/chat.ts';
import {
  createGameCenterModelStore,
  listGameModelOptions,
  usableAssignments,
  withTrustedCreateFields,
} from './game-center-models.ts';

const view = {
  configured: true,
  offeringId: 'p/a',
  baseURL: null,
  settings: {},
  activeProfileId: 'one',
  profiles: [
    {
      profileId: 'one',
      name: '主力',
      providerId: 'p',
      protocol: 'chat-completions',
      defaultOfferingId: 'p/a',
      baseURL: 'http://127.0.0.1/v1',
      models: [
        { offeringId: 'p/a', settings: {} },
        { offeringId: 'p/b', settings: {}, metadata: { input: { image: false } } },
        { offeringId: 'p/gone', settings: {} },
      ],
    },
  ],
} as unknown as ModelSettingsView;

const catalog = [
  {
    vendorId: 'v',
    name: 'V',
    channels: [
      {
        providerId: 'p',
        name: 'P',
        runnable: true,
        defaultOfferingId: 'p/a',
        defaultProtocol: 'chat-completions',
        runnableProtocols: ['chat-completions'],
        protocolBaseURLs: {},
        models: [
          { offeringId: 'p/a', modelName: 'Alpha', supportsVision: true },
          { offeringId: 'p/b', modelName: 'Beta', supportsVision: true },
        ],
      },
    ],
  },
] as unknown as ModelServiceVendor[];

test('选项只列可调用的模型，看图能力叠加档案里的开关', () => {
  assert.deepEqual(listGameModelOptions(view, catalog), [
    {
      profileId: 'one',
      name: '主力',
      models: [
        { offeringId: 'p/a', label: 'Alpha', imageInput: true },
        { offeringId: 'p/b', label: 'Beta', imageInput: false },
      ],
    },
  ]);
});

test('保存前校验，档案或模型被删掉的指定按默认处理；损坏的文件按空处理', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-gc-models-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'settings', 'game-center-models.json');
  const store = createGameCenterModelStore(path);
  const options = listGameModelOptions(view, catalog);
  const validate = async (selection: { profileId: string; offeringId: string }) => {
    if (Object.keys(usableAssignments({ x: selection }, options)).length === 0)
      throw new Error('unavailable');
  };
  await store.set('ca', { profileId: 'one', offeringId: 'p/a' }, validate);
  await assert.rejects(store.set('cb', { profileId: 'one', offeringId: 'p/gone' }, validate));
  assert.deepEqual(await store.getAll(), { ca: { profileId: 'one', offeringId: 'p/a' } });
  await store.set('ca', null, validate);
  assert.deepEqual(await store.getAll(), {});
  assert.deepEqual(
    usableAssignments({ ca: { profileId: 'deleted', offeringId: 'p/a' } }, options),
    {},
  );
  await writeFile(path, '{broken');
  assert.deepEqual(await store.getAll(), {});
});

test('开局请求按游戏分支注入昵称和角色模型，不改写 game', () => {
  const usable = { a: { profileId: 'one', offeringId: 'p/a' } };
  for (const request of [
    {
      op: 'game',
      game: 'werewolf',
      input: {
        op: 'create-match',
        characterIds: ['a', 'b', 'c', 'd', 'e'],
        userName: '窗口伪造',
        models: { b: { profileId: 'evil', offeringId: 'x' } },
      },
    },
    {
      op: 'game',
      game: 'draw-guess',
      input: { op: 'create-match', characterIds: ['a', 'b'], laps: 1, banter: 1 },
    },
    {
      op: 'game',
      game: 'undercover',
      input: { op: 'create-match', characterIds: ['a', 'b', 'c'], games: 1 },
    },
    {
      op: 'game',
      game: 'bluff-tavern',
      input: {
        op: 'create-match',
        characterIds: ['a', 'b'],
        games: 1,
        mode: 'cards',
        userName: '窗口伪造',
        models: { b: { profileId: 'evil', offeringId: 'x' } },
      },
    },
  ] as const) {
    const result = withTrustedCreateFields(
      request as unknown as Parameters<typeof withTrustedCreateFields>[0],
      '阿测',
      usable,
    );
    assert.equal(result.op, 'game');
    if (result.op !== 'game' || result.input.op !== 'create-match') throw new Error('unexpected');
    assert.equal(result.game, request.game);
    assert.equal(result.input.userName, '阿测');
    assert.deepEqual(result.input.models, usable);
  }
  const other = { op: 'home-summary' } as const;
  assert.equal(withTrustedCreateFields(other, '阿测', usable), other);
});
