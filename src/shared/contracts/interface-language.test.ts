import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveLanguage } from './interface-language.ts';

test('窗口系统语言将中文区域归为简体中文，其他区域归为英文', () => {
  for (const locale of ['zh-CN', 'zh-TW', 'zh-Hant-HK', 'ZH', 'zh-SG'])
    assert.equal(resolveLanguage(locale), 'zh-CN');
  for (const locale of ['en-US', 'en-GB', 'ja-JP', 'fr-FR', ''])
    assert.equal(resolveLanguage(locale), 'en-US');
});
