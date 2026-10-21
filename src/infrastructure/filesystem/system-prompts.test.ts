import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { loadSystemPrompts } from './system-prompts.ts';

test('system prompts load both languages and stay free of runtime facts', async () => {
  const prompts = await loadSystemPrompts(resolve('.'));
  assert.match(prompts.zh, /LimeA/);
  assert.match(prompts.zh, /Glob、Grep、Read、Edit、Write/);
  assert.match(prompts.zh, /运行时/);
  assert.match(prompts.zh, /PowerShell/);
  assert.match(prompts.zh, /Get-ChildItem/);
  assert.match(prompts.zh, /Select-String/);
  assert.match(prompts.zh, /shell/);
  assert.match(prompts.zh, /非零退出码/);
  assert.match(prompts.zh, /Markdown 链接/);
  assert.match(prompts.en, /LimeA/);
  assert.match(prompts.en, /Glob, Grep, Read, Edit, Write/);
  assert.match(prompts.en, /reported by the runtime/);
  assert.match(prompts.en, /PowerShell/);
  assert.match(prompts.en, /Get-ChildItem/);
  assert.match(prompts.en, /shell/);
  assert.match(prompts.en, /non-zero/);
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
