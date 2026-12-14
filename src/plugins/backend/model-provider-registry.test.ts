import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parsePluginManifest } from '../../shared/contracts/plugin-manifest.ts';
import {
  MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION,
  pluginModelOfferingId,
  pluginModelProviderId,
} from '../../shared/contracts/plugin-model-providers.ts';
import {
  createModelProviderRegistry,
  validateLocalGatewayBaseURL,
} from './model-provider-registry.ts';
import { createModelBinding } from '../../integrations/models/model-factory.ts';
import { createModelDriver } from '../../backend/bootstrap/model-driver.ts';
import { createModelSettingsStore } from '../../main/settings/model-settings-store.ts';
import { createModelSettingsCoordinator } from '../../main/settings/model-settings-coordinator.ts';

test('apiVersion 17 manifest requires model-provider:local-gateway permission and rejects older versions', () => {
  const valid = parsePluginManifest({
    id: 'models.magpie',
    name: 'Magpie',
    version: '0.1.0',
    apiVersion: 17,
    hostVersion: '>=0.1.0',
    entry: 'backend.mjs',
    permissions: [MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION],
    resources: ['assets/icon.png'],
    modelProviders: [
      {
        id: 'models.magpie.gateway',
        name: 'Magpie',
        icon: 'assets/icon.png',
        managedProfile: true,
      },
    ],
  });
  assert.equal(valid.apiVersion, 17);

  assert.throws(() =>
    parsePluginManifest({
      id: 'models.magpie',
      name: 'Magpie',
      version: '0.1.0',
      apiVersion: 17,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
      permissions: [],
      modelProviders: [{ id: 'models.magpie.gateway', name: 'Magpie' }],
    }),
  );

  assert.throws(() =>
    parsePluginManifest({
      id: 'models.legacy',
      name: 'Legacy',
      version: '0.1.0',
      apiVersion: 16,
      hostVersion: '>=0.1.0',
      entry: 'backend.mjs',
      permissions: [MODEL_PROVIDER_LOCAL_GATEWAY_PERMISSION],
    }),
  );
});

test('validateLocalGatewayBaseURL accepts only loopback http URLs without credentials or query', () => {
  assert.equal(
    validateLocalGatewayBaseURL('http://127.0.0.1:3425/v1/'),
    'http://127.0.0.1:3425/v1',
  );
  assert.equal(validateLocalGatewayBaseURL('http://localhost:3425/v1'), 'http://localhost:3425/v1');
  assert.equal(validateLocalGatewayBaseURL('https://127.0.0.1:3425/v1'), null);
  assert.equal(validateLocalGatewayBaseURL('http://192.168.1.10:3425/v1'), null);
  assert.equal(validateLocalGatewayBaseURL('http://user:pass@127.0.0.1:3425/v1'), null);
  assert.equal(validateLocalGatewayBaseURL('http://127.0.0.1:3425/v1?foo=bar'), null);
  assert.equal(validateLocalGatewayBaseURL('http://127.0.0.1:3425/v1?'), null);
  assert.equal(validateLocalGatewayBaseURL('http://127.0.0.1:3425/v1#'), null);
});

test('singleflight caller abort does not cancel concurrent caller or poison shared cache', async () => {
  let resolveConnCalls = 0;
  let releaseConnection!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseConnection = resolve;
  });
  const registry = createModelProviderRegistry();
  const providerId = pluginModelProviderId('models.magpie.gateway');
  const revoke = registry.register({
    pluginId: 'models.magpie',
    descriptor: {
      id: 'models.magpie.gateway',
      name: 'Magpie',
      managedProfile: true,
    },
    version: '0.1.0',
    digest: 'abc123',
    handler: {
      id: 'models.magpie.gateway',
      async resolveConnection() {
        resolveConnCalls += 1;
        await gate;
        return {
          status: 'ready',
          baseURL: 'http://127.0.0.1:3425/v1',
          apiKey: 'magpie-limea',
          protocol: 'chat-completions',
        };
      },
      async listModels() {
        return [{ apiModelId: 'deepseek/deepseek-chat', displayName: 'DeepSeek Chat' }];
      },
    },
  });

  const controllerA = new AbortController();
  const callA = registry.refresh(providerId, controllerA.signal);
  const callB = registry.refresh(providerId);
  controllerA.abort(new Error('caller-a-aborted'));
  await assert.rejects(callA, /caller-a-aborted/);
  releaseConnection();
  const snapB = await callB;
  assert.equal(snapB?.connection.status, 'ready');
  assert.equal(snapB?.models.length, 1);
  assert.equal(resolveConnCalls, 1);
  revoke();
});

test('setTeamReplyModel works without existing model-profile.json and save rejects plugin providerId', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-plugin-team-'));
  try {
    const filePath = join(dir, 'model-profile.json');
    const store = createModelSettingsStore({
      filePath,
      storage: {
        isEncryptionAvailable: () => true,
        encryptString: (v) => Buffer.from(v, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
    });
    const providerId = pluginModelProviderId('models.magpie.gateway');
    const offeringId = pluginModelOfferingId('models.magpie.gateway', 'group/daily-coding');
    const savedTeam = await store.setTeamReplyModel(
      'char-1',
      { profileId: providerId, offeringId },
      async () => {},
    );
    assert.deepEqual(savedTeam, { profileId: providerId, offeringId });
    assert.deepEqual(await store.getTeamReplyModel('char-1'), {
      profileId: providerId,
      offeringId,
    });

    await assert.rejects(
      store.save({
        providerId,
        protocol: 'chat-completions',
        defaultOfferingId: offeringId,
        models: [{ offeringId, settings: {} }],
        apiKey: 'magpie-limea',
        baseURL: 'http://127.0.0.1:3425/v1',
      }),
      /插件托管模型档案不支持手动编辑/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('modelProviderRegistry warms up asynchronously, resolves on-demand, skips overlong offeringIds, and revokes cleanly', async () => {
  let changeEvents = 0;
  const registry = createModelProviderRegistry({
    onChange: () => {
      changeEvents += 1;
    },
  });
  const providerId = pluginModelProviderId('models.magpie.gateway');
  const revoke = registry.register({
    pluginId: 'models.magpie',
    descriptor: {
      id: 'models.magpie.gateway',
      name: 'Magpie',
      icon: 'assets/icon.png',
      managedProfile: true,
    },
    iconResource: 'assets/icon.png',
    version: '0.1.0',
    digest: 'abc123',
    handler: {
      id: 'models.magpie.gateway',
      async resolveConnection() {
        return {
          status: 'ready',
          baseURL: 'http://127.0.0.1:3425/v1',
          apiKey: 'magpie-limea',
          protocol: 'chat-completions',
          supportedProtocols: ['chat-completions', 'responses', 'anthropic'],
        };
      },
      async listModels() {
        return [
          {
            apiModelId: 'deepseek/deepseek-chat',
            displayName: 'DeepSeek Chat',
            ownedBy: 'deepseek',
            contextWindow: 131072,
            maxOutputTokens: 8192,
            imageInput: true,
            reasoning: { supported: true, efforts: ['low', 'high'] },
          },
          {
            apiModelId: 'x'.repeat(260),
            displayName: 'Too Long',
          },
        ];
      },
    },
  });

  const offeringId = pluginModelOfferingId('models.magpie.gateway', 'deepseek/deepseek-chat');
  const resolved = await registry.resolveConnection(offeringId);
  assert.ok(resolved);
  assert.equal(resolved.baseURL, 'http://127.0.0.1:3425/v1');
  assert.equal(resolved.apiKey, 'magpie-limea');
  assert.equal(resolved.dynamicModel.imageInput, true);

  const snapshots = registry.listSnapshots();
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0]?.models.length, 1);
  assert.equal(snapshots[0]?.iconUrl, 'limea-plugin://abc123/assets/icon.png');
  assert.ok(changeEvents >= 2);

  // 动态模型绑定走三大协议适配器且不要求静态目录存在。
  for (const protocol of ['chat-completions', 'responses', 'anthropic'] as const) {
    const binding = createModelBinding({
      offeringId,
      apiKey: resolved.apiKey,
      baseURL: resolved.baseURL,
      protocol,
      dynamicModel: resolved.dynamicModel,
    });
    assert.equal(binding.resolved.capabilities['tools.calling'].status, 'supported');
    assert.equal(binding.resolved.capabilities['hostedTools.webSearch'].status, 'unsupported');
    assert.equal(binding.promptCache, undefined);
  }

  revoke();
  assert.equal(registry.listSnapshots().length, 0);
  assert.equal(await registry.resolveConnection(offeringId), null);
  assert.equal(registry.getSnapshot(providerId), null);
});

test('model-profile.json v5 persists plugin profile selection and degrades gracefully when plugin is disabled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'limea-plugin-models-'));
  try {
    const filePath = join(dir, 'model-profile.json');
    const store = createModelSettingsStore({
      filePath,
      storage: {
        isEncryptionAvailable: () => true,
        encryptString: (v) => Buffer.from(v, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
    });
    const providerId = pluginModelProviderId('models.magpie.gateway');
    const offeringId = pluginModelOfferingId('models.magpie.gateway', 'group/daily-coding');
    let enabled = true;
    const snapshot = {
      pluginId: 'models.magpie',
      declaredId: 'models.magpie.gateway',
      providerId,
      profileId: providerId,
      name: 'Magpie',
      iconUrl: 'limea-plugin://abc123/assets/icon.png',
      managedProfile: true,
      connection: {
        status: 'ready' as const,
        baseURL: 'http://127.0.0.1:3425/v1',
        protocol: 'chat-completions' as const,
        supportedProtocols: ['chat-completions' as const],
      },
      models: [
        {
          offeringId,
          providerId,
          apiModelId: 'group/daily-coding',
          displayName: 'Daily Coding',
          contextWindow: 128000,
          maxOutputTokens: 8192,
          imageInput: false,
          reasoning: { supported: true, efforts: ['low', 'high'], canDisable: null },
        },
      ],
      updatedAt: Date.now(),
    };
    const coordinator = createModelSettingsCoordinator({
      store,
      pluginProviders: {
        listSnapshots: async () => (enabled ? [snapshot] : []),
        refresh: async () => (enabled ? snapshot : null),
        resolveConnection: async (id) =>
          enabled && id === offeringId
            ? {
                pluginId: 'models.magpie',
                providerId,
                profileId: providerId,
                offeringId,
                baseURL: 'http://127.0.0.1:3425/v1',
                apiKey: 'magpie-limea',
                protocol: 'chat-completions',
                dynamicModel: snapshot.models[0]!,
              }
            : null,
      },
    });

    const selected = await coordinator.selectProfile(providerId, offeringId);
    assert.equal(selected.configured, true);
    assert.equal(selected.activeProfileId, providerId);
    assert.equal(selected.offeringId, offeringId);

    const updatedDefault = await coordinator.setPluginDefaultModel(providerId, offeringId);
    assert.equal(
      updatedDefault.profiles.find((p) => p.profileId === providerId)?.defaultOfferingId,
      offeringId,
    );
    assert.equal(updatedDefault.offeringId, offeringId);

    const conn = await coordinator.getConnection();
    assert.equal(conn.offeringId, offeringId);
    assert.equal(conn.dynamicModel?.apiModelId, 'group/daily-coding');

    // 停用插件后读回持久化文件不抛 model-settings-corrupt，而是投影为 configured: false。
    enabled = false;
    const afterDisable = await coordinator.getView();
    assert.equal(afterDisable.configured, false);
    assert.equal(afterDisable.profiles.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createModelDriver streams end-to-end against a loopback gateway with dynamicModel without offering dereference', async (t) => {
  let receivedModel = '';
  let receivedAuth = '';
  const server = createServer((req, res) => {
    receivedAuth = req.headers.authorization ?? '';
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const parsed = JSON.parse(body) as { model?: string };
      receivedModel = parsed.model ?? '';
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(
        'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"trae-cn/glm-5.3-flash","choices":[{"index":0,"delta":{"role":"assistant","content":"我在！"},"finish_reason":null}]}\n\n',
      );
      res.write(
        'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"trae-cn/glm-5.3-flash","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}\n\n',
      );
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const providerId = pluginModelProviderId('models.magpie.gateway');
  const offeringId = pluginModelOfferingId('models.magpie.gateway', 'trae-cn/glm-5.3-flash');
  const driver = await createModelDriver(
    {
      offeringId,
      protocol: 'chat-completions',
      apiKey: 'magpie-limea',
      baseURL: `http://127.0.0.1:${address.port}/v1`,
      settings: {},
      imageInputEnabled: true,
      dynamicModel: {
        offeringId,
        providerId,
        apiModelId: 'trae-cn/glm-5.3-flash',
        displayName: 'GLM-5.3-Flash',
        ownedBy: 'trae-cn',
        contextWindow: 1000000,
        maxOutputTokens: 16000,
        imageInput: true,
        reasoning: { supported: true, efforts: ['low', 'high'], canDisable: null },
      },
    },
    'low',
    {},
  );

  let text = '';
  let finished = false;
  for await (const event of driver.stream({
    messages: [{ role: 'user', content: '在吗？' }],
    signal: new AbortController().signal,
  })) {
    if (event.type === 'text-delta') text += event.delta;
    if (event.type === 'finish') finished = true;
    if (event.type === 'error') assert.fail(`unexpected stream error: ${event.code}`);
  }
  assert.equal(receivedModel, 'trae-cn/glm-5.3-flash');
  assert.equal(receivedAuth, 'Bearer magpie-limea');
  assert.equal(text, '我在！');
  assert.equal(finished, true);
});
