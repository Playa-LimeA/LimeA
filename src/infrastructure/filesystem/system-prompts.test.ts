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
  assert.doesNotMatch(prompts.zh, /Markdown 链接/);
  assert.match(prompts.en, /LimeA/);
  assert.match(prompts.en, /Glob, Grep, Read, Edit, Write/);
  assert.match(prompts.en, /reported by the runtime/);
  assert.match(prompts.en, /PowerShell/);
  assert.match(prompts.en, /Get-ChildItem/);
  assert.match(prompts.en, /shell/);
  assert.match(prompts.en, /non-zero/);
  assert.doesNotMatch(prompts.en, /Markdown link/);
  assert.match(prompts.output.zh, /\[页面名称\]/);
  assert.match(prompts.output.en, /\[Page title\]/);
  assert.match(prompts.output.zh, /!\[简短图片说明\]/);
  assert.match(prompts.output.en, /!\[Brief image description\]/);
  assert.doesNotMatch(
    prompts.output.zh + prompts.output.en,
    /raw\.githubusercontent\.com|deepseek\.com/,
  );
  assert.ok(!prompts.zh.includes('{{'));
  assert.ok(!prompts.en.includes('{{'));
  assert.ok(!prompts.zh.includes('宿主操作系统'));
  assert.ok(!prompts.en.includes('Host operating system'));
});

test('system and output prompts reject empty or missing resources in either language', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-prompts-'));
  try {
    const promptsDirectory = join(directory, 'prompts');
    await mkdir(promptsDirectory, { recursive: true });
    const files = [
      'system_zh.md',
      'system_en.md',
      'output_zh.md',
      'output_en.md',
      'output_views_zh.md',
      'output_views_en.md',
    ];
    await Promise.all(files.map((file) => writeFile(join(promptsDirectory, file), file, 'utf8')));
    for (const file of files) {
      const path = join(promptsDirectory, file);
      await writeFile(path, '   ', 'utf8');
      await assert.rejects(loadSystemPrompts(directory), new RegExp(`系统提示词文件为空：${file}`));
      await rm(path);
      await assert.rejects(loadSystemPrompts(directory), { code: 'ENOENT' });
      await writeFile(path, file, 'utf8');
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
