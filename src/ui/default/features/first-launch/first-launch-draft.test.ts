import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFirstLaunchInput,
  classifyFirstLaunchFailure,
  type FirstLaunchDraft,
} from './first-launch-draft.ts';

const unloaded: FirstLaunchDraft = {
  interfaceLanguage: 'zh-CN',
  interfaceLanguageChosen: false,
  profile: null,
  avatar: { action: 'keep' },
  accentColorId: null,
  processDensity: null,
  processAnimation: null,
  permissionMode: null,
  marketSource: null,
};

test('尚未读到的设置不进入提交，沿用当前值', () => {
  assert.deepEqual(buildFirstLaunchInput(unloaded), {});
});

test('完整草稿提交重点色，界面语言只在显式选择时提交', () => {
  const draft: FirstLaunchDraft = {
    ...unloaded,
    profile: {
      nickname: '小林',
      callPreference: '林同学',
      gender: 'female',
      replyLanguage: 'zh-CN',
    },
    avatar: { action: 'use', token: 'b7c8a1d2-0000-4000-8000-000000000000', url: 'data:' },
    accentColorId: 'rose',
    processDensity: 'detailed',
    processAnimation: 'ring',
    permissionMode: 'request',
    marketSource: 'gitcode',
  };
  assert.deepEqual(buildFirstLaunchInput(draft), {
    profile: {
      nickname: '小林',
      callPreference: '林同学',
      gender: 'female',
      replyLanguage: 'zh-CN',
    },
    appearance: { accentColorId: 'rose', processDensity: 'detailed', processAnimation: 'ring' },
    avatar: { action: 'use', token: 'b7c8a1d2-0000-4000-8000-000000000000' },
    permissionMode: 'request',
    marketSource: 'gitcode',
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

test('未显式选择重点色时，只提交其余外观设置', () => {
  assert.deepEqual(buildFirstLaunchInput({ ...unloaded, processDensity: 'compact' }), {
    appearance: { processDensity: 'compact' },
  });
});

test('错误码映射到界面处理，未知错误按保存失败处理', () => {
  assert.equal(classifyFirstLaunchFailure('first-launch-invalid-input'), 'invalid-input');
  assert.equal(classifyFirstLaunchFailure('first-launch-avatar-expired'), 'avatar-expired');
  assert.equal(classifyFirstLaunchFailure('first-launch-busy'), 'reread-state');
  assert.equal(classifyFirstLaunchFailure('first-launch-request-expired'), 'reread-state');
  assert.equal(classifyFirstLaunchFailure('first-launch-closed'), 'closed');
  assert.equal(classifyFirstLaunchFailure('first-launch-state-write-failed'), 'state-write');
  assert.equal(classifyFirstLaunchFailure('first-launch-save-failed'), 'save');
  assert.equal(classifyFirstLaunchFailure('backend-request-failed'), 'save');
  assert.equal(classifyFirstLaunchFailure('something-new'), 'save');
});
