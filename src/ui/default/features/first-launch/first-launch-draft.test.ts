import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFirstLaunchInput,
  canSubmitFirstLaunch,
  classifyFirstLaunchFailure,
  stepForFailure,
  type FirstLaunchDraft,
} from './first-launch-draft.ts';

const unloaded: FirstLaunchDraft = {
  interfaceLanguage: 'zh-CN',
  interfaceLanguageChosen: false,
  profile: null,
  avatar: { action: 'keep' },
  processDensity: null,
  processAnimation: null,
  permissionMode: null,
  marketSource: null,
  memory: null,
};

test('尚未读到的设置不进入提交，沿用当前值', () => {
  assert.deepEqual(buildFirstLaunchInput(unloaded), {});
});

test('完整草稿生成接口提交体，界面语言只在显式选择时提交', () => {
  const draft: FirstLaunchDraft = {
    ...unloaded,
    profile: {
      nickname: '小林',
      callPreference: '林同学',
      gender: 'female',
      replyLanguage: 'zh-CN',
    },
    avatar: { action: 'use', token: 'b7c8a1d2-0000-4000-8000-000000000000', url: 'data:' },
    processDensity: 'detailed',
    processAnimation: 'ring',
    permissionMode: 'request',
    marketSource: 'gitcode',
    memory: { enabled: false, modelSelection: { profileId: 'p', offeringId: 'm' } },
  };
  assert.deepEqual(buildFirstLaunchInput(draft), {
    profile: {
      nickname: '小林',
      callPreference: '林同学',
      gender: 'female',
      replyLanguage: 'zh-CN',
    },
    appearance: { processDensity: 'detailed', processAnimation: 'ring' },
    avatar: { action: 'use', token: 'b7c8a1d2-0000-4000-8000-000000000000' },
    permissionMode: 'request',
    marketSource: 'gitcode',
    memory: { enabled: false },
  });
  assert.equal(
    buildFirstLaunchInput({ ...draft, interfaceLanguage: 'en-US', interfaceLanguageChosen: true })
      .interfaceLanguage,
    'en-US',
  );
});

test('移除已保存头像提交 clear，未改动不提交头像', () => {
  assert.deepEqual(buildFirstLaunchInput({ ...unloaded, avatar: { action: 'clear' } }), {
    avatar: { action: 'clear' },
  });
});

test('开启记忆必须带整理模型', () => {
  const enabled = { ...unloaded, memory: { enabled: true, modelSelection: null } };
  assert.equal(canSubmitFirstLaunch(enabled), false);
  const selected = {
    ...unloaded,
    memory: { enabled: true, modelSelection: { profileId: 'p', offeringId: 'm' } },
  };
  assert.equal(canSubmitFirstLaunch(selected), true);
  assert.deepEqual(buildFirstLaunchInput(selected).memory, {
    enabled: true,
    modelSelection: { profileId: 'p', offeringId: 'm' },
  });
  assert.equal(canSubmitFirstLaunch(unloaded), true);
});

test('错误码映射到界面处理，未知错误按保存失败处理', () => {
  assert.equal(classifyFirstLaunchFailure('first-launch-invalid-input'), 'invalid-input');
  assert.equal(classifyFirstLaunchFailure('first-launch-avatar-expired'), 'avatar-expired');
  assert.equal(classifyFirstLaunchFailure('memory-connection-changed'), 'memory-model');
  assert.equal(classifyFirstLaunchFailure('memory-version-conflict'), 'memory-conflict');
  assert.equal(classifyFirstLaunchFailure('first-launch-busy'), 'reread-state');
  assert.equal(classifyFirstLaunchFailure('first-launch-request-expired'), 'reread-state');
  assert.equal(classifyFirstLaunchFailure('first-launch-closed'), 'closed');
  assert.equal(classifyFirstLaunchFailure('first-launch-state-write-failed'), 'state-write');
  assert.equal(classifyFirstLaunchFailure('first-launch-save-failed'), 'save');
  assert.equal(classifyFirstLaunchFailure('backend-request-failed'), 'save');
  assert.equal(classifyFirstLaunchFailure('something-new'), 'save');
});

test('头像失效回到“关于你”，记忆问题回到“记忆”，其他错误留在当前步骤', () => {
  assert.equal(stepForFailure('avatar-expired'), 'profile');
  assert.equal(stepForFailure('memory-model'), 'memory');
  assert.equal(stepForFailure('memory-conflict'), 'memory');
  for (const failure of ['invalid-input', 'reread-state', 'closed', 'state-write', 'save'] as const)
    assert.equal(stepForFailure(failure), null);
});
