import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { loadSystemPrompts } from './system-prompts.ts';

test('system prompts load both languages and stay free of runtime facts', async () => {
  const prompts = await loadSystemPrompts(resolve('.'));
  assert.match(prompts.zh, /Markdown 链接/);
  assert.match(prompts.en, /Markdown link/);
  assert.ok(!prompts.zh.includes('{{'));
  assert.ok(!prompts.en.includes('{{'));
  assert.ok(!prompts.zh.includes('宿主操作系统'));
  assert.ok(!prompts.en.includes('Host operating system'));
});

test('system prompts reject empty files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-prompts-'));
  try {
    const promptsDirectory = join(directory, 'prompts');
    await mkdir(promptsDirectory, { recursive: true });
    await writeFile(join(promptsDirectory, 'system_zh.md'), '   ', 'utf8');
    await writeFile(join(promptsDirectory, 'system_en.md'), 'English', 'utf8');
    await assert.rejects(loadSystemPrompts(directory), /系统提示词文件为空/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
