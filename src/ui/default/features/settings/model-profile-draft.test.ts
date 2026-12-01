import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatModelOption, ModelServiceChannel } from '../../../../shared/contracts/chat.ts';
import {
  createProfileDraft,
  endpointHost,
  endpointPreview,
  modelDisplayName,
  orderProfileModels,
  replaceDraftModels,
  switchDraftProtocol,
  validateProfileDraft,
} from './model-profile-draft.ts';

function model(offeringId: string, maxOutputTokens: number | null = null): ChatModelOption {
  return {
    offeringId,
    providerId: 'acme',
    providerName: 'Acme',
    modelId: offeringId,
    modelName: offeringId.toUpperCase(),
    modelFamily: null,
    apiModelId: offeringId.split('/').at(-1) ?? offeringId,
    defaultBaseURL: null,
    maxOutputTokens,
    contextWindow: null,
    supportsVision: false,
    inputModalities: ['text'],
    nativeWebSearch: 'unknown',
    structuredOutput: 'unknown',
    reasoningSupport: 'unknown',
    reasoningEfforts: [],
    reasoningForms: [],
    reasoningCanDisable: 'unknown',
    reasoningToggles: {},
    temperatureSupport: 'unknown',
  };
}

const channel: ModelServiceChannel = {
  providerId: 'acme',
  name: 'Acme',
  runnable: true,
  defaultOfferingId: 'acme/b',
  defaultProtocol: 'responses',
  runnableProtocols: ['chat-completions', 'responses', 'anthropic'],
  protocolBaseURLs: { responses: 'https://api.acme.test/v1', anthropic: 'https://api.acme.test/' },
  models: [model('acme/a'), model('acme/b', 1000)],
};

test('新档案使用渠道默认协议、预设地址和默认模型，密钥为空', () => {
  assert.deepEqual(createProfileDraft(channel, undefined), {
    name: 'Acme',
    protocol: 'responses',
    apiKey: '',
    baseURL: 'https://api.acme.test/v1',
    defaultOfferingId: 'acme/b',
    models: [{ offeringId: 'acme/b', settings: {} }],
  });
});

test('切换协议只替换空地址或预设地址，保留自定义地址', () => {
  const draft = createProfileDraft(channel, undefined);
  assert.equal(switchDraftProtocol(draft, channel, 'anthropic').baseURL, 'https://api.acme.test/');
  assert.equal(switchDraftProtocol(draft, channel, 'chat-completions').baseURL, '');
  const custom = { ...draft, baseURL: 'http://127.0.0.1:9000/v1' };
  assert.equal(switchDraftProtocol(custom, channel, 'anthropic').baseURL, custom.baseURL);
});

test('移除默认模型后改用清单第一个；清单按目录顺序排列', () => {
  const draft = {
    ...createProfileDraft(channel, undefined),
    models: [
      { offeringId: 'acme/b', settings: {} },
      { offeringId: 'acme/a', settings: {} },
    ],
  };
  assert.deepEqual(
    orderProfileModels(draft.models, channel.models).map((item) => item.offeringId),
    ['acme/a', 'acme/b'],
  );
  assert.equal(
    replaceDraftModels(draft, [{ offeringId: 'acme/a', settings: {} }]).defaultOfferingId,
    'acme/a',
  );
});

test('保存前校验按模型清单、参数、输出上限、密钥的顺序报告', () => {
  const draft = createProfileDraft(channel, undefined);
  assert.deepEqual(validateProfileDraft({ ...draft, models: [] }, channel, false), {
    code: 'models-required',
  });
  assert.deepEqual(
    validateProfileDraft(
      { ...draft, models: [{ offeringId: 'acme/b', settings: { temperature: 3 } }] },
      channel,
      false,
    ),
    { code: 'invalid-model-parameters', offeringId: 'acme/b' },
  );
  assert.deepEqual(
    validateProfileDraft(
      { ...draft, models: [{ offeringId: 'acme/b', settings: { maxOutputTokens: 2000 } }] },
      channel,
      false,
    ),
    { code: 'output-limit-exceeded', offeringId: 'acme/b' },
  );
  assert.deepEqual(validateProfileDraft(draft, channel, false), { code: 'api-key-required' });
  assert.equal(validateProfileDraft(draft, channel, true), null, '已保存密钥可以留空');
  assert.equal(validateProfileDraft({ ...draft, apiKey: 'k' }, channel, false), null);
});

test('地址预览按协议补全路径，拒绝带凭据、查询或非 http(s) 的地址', () => {
  assert.equal(
    endpointPreview('https://api.acme.test/v1/', 'chat-completions'),
    'https://api.acme.test/v1/chat/completions',
  );
  assert.equal(
    endpointPreview('https://api.acme.test', 'anthropic'),
    'https://api.acme.test/messages',
  );
  for (const invalid of ['', 'ftp://a.test', 'https://u:p@a.test', 'https://a.test/?q=1', 'x'])
    assert.equal(endpointPreview(invalid, 'responses'), '');
  assert.equal(endpointHost('https://api.acme.test:8443/v1'), 'api.acme.test:8443');
  assert.equal(endpointHost('not a url'), 'not a url');
});

test('模型名优先用目录名，目录外的模型去掉渠道前缀', () => {
  assert.equal(modelDisplayName('acme/a', 'acme', channel.models[0]), 'ACME/A');
  assert.equal(modelDisplayName('acme/plan/M3', 'acme', undefined), 'plan/M3');
  assert.equal(modelDisplayName('other/M3', 'acme', undefined), 'other/M3');
});
