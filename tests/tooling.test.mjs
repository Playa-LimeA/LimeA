import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ESLint } from 'eslint';
import { getFileInfo } from 'prettier';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const eslint = new ESLint({ cwd: project });

async function ruleIds(code, filePath) {
  const [result] = await eslint.lintText(code, { filePath: join(project, filePath) });
  assert.ok(!result.messages.some((message) => message.fatal), JSON.stringify(result.messages));
  return result.messages.map((message) => message.ruleId);
}

test('类型检查规则实际拒绝漏处理及误用的异步调用', async () => {
  const rules = await ruleIds(
    'const work = Promise.resolve(); work; if (work) console.log("done");',
    'src/main/windows/window-manager.ts',
  );
  assert.ok(rules.includes('@typescript-eslint/no-floating-promises'));
  assert.ok(rules.includes('@typescript-eslint/no-misused-promises'));
});

test('组件钩子规则实际拒绝条件调用', async () => {
  const rules = await ruleIds(
    'import { useState } from "react"; export function Component({ enabled }: { enabled: boolean }) { if (enabled) useState(0); return null; }',
    'src/ui/default/features/chat/workspace-page.tsx',
  );
  assert.ok(rules.includes('react-hooks/rules-of-hooks'));
});

test('浏览器、共享与预加载边界拒绝静态和动态实现导入', async () => {
  const cases = [
    [
      'src/ui/default/features/chat/workspace-page.tsx',
      'import fs from "node:fs"; console.log(fs);',
      'no-restricted-imports',
    ],
    [
      'src/ui/default/features/chat/workspace-page.tsx',
      'void import("node:fs");',
      'no-restricted-syntax',
    ],
    [
      'src/ui/default/features/chat/workspace-page.tsx',
      'void import("fs/promises");',
      'no-restricted-syntax',
    ],
    [
      'src/ui/default/features/chat/workspace-page.tsx',
      'void import("@/application/conversations/chat-service");',
      'no-restricted-syntax',
    ],
    [
      'src/shared/contracts/chat.ts',
      'import { createChatService } from "../../application/conversations/chat-service"; console.log(createChatService);',
      'no-restricted-imports',
    ],
    [
      'src/preload/desktop-api.ts',
      'void import("../application/conversations/chat-service");',
      'no-restricted-syntax',
    ],
  ];
  for (const [filePath, code, expected] of cases) {
    assert.ok((await ruleIds(code, filePath)).includes(expected), `${filePath}: ${code}`);
  }
  const allowed = await ruleIds(
    'import type { DesktopApi } from "../../../../shared/contracts/app"; export type Api = DesktopApi;',
    'src/ui/default/features/chat/workspace-page.tsx',
  );
  assert.deepEqual(allowed, []);
});

test('检查与格式化排除第三方资源、生成产物和冻结迁移', async () => {
  const paths = [
    'src/ui/default/assets/model-vendors/openai.svg',
    'src/infrastructure/database/migrations/manifest.json',
    'out/renderer/index.html',
    'internal-docs/notes.md',
    'pnpm-lock.yaml',
  ];
  for (const path of paths) {
    assert.equal(
      (await getFileInfo(join(project, path), { ignorePath: join(project, '.prettierignore') }))
        .ignored,
      true,
      path,
    );
  }
  assert.equal(await eslint.isPathIgnored(join(project, 'out/main/index.cjs')), true);
  assert.equal(await eslint.isPathIgnored(join(project, 'internal-docs/probe.mjs')), true);
  assert.equal(
    (
      await getFileInfo(join(project, 'src/ui/default/theme/tokens.css'), {
        ignorePath: join(project, '.prettierignore'),
      })
    ).ignored,
    false,
  );
});

test('界面只开放公共消息读取器，仍拒绝模型调用、内部路径和动态SDK导入', async () => {
  const filePath = 'src/ui/default/features/chat/message-events.ts';
  const allowed = await ruleIds(
    'import { readUIMessageStream, type UIMessage, type UIMessageChunk } from "ai"; export { readUIMessageStream }; export type Message = UIMessage; export type Chunk = UIMessageChunk;',
    filePath,
  );
  assert.deepEqual(allowed, []);
  for (const [code, expected] of [
    ['import { streamText } from "ai"; export { streamText };', 'no-restricted-imports'],
    ['import * as sdk from "ai"; export { sdk };', 'no-restricted-imports'],
    [
      'import { readUIMessageStream } from "ai/internal"; export { readUIMessageStream };',
      'no-restricted-imports',
    ],
    [
      'import { createOpenAI } from "@ai-sdk/openai"; export { createOpenAI };',
      'no-restricted-imports',
    ],
    ['void import("ai");', 'no-restricted-syntax'],
    ['import fs from "node:fs"; export { fs };', 'no-restricted-imports'],
  ])
    assert.ok((await ruleIds(code, filePath)).includes(expected), code);
  assert.ok(
    (
      await ruleIds(
        'import { readUIMessageStream } from "ai"; export { readUIMessageStream };',
        'src/ui/default/features/chat/message-list.tsx',
      )
    ).includes('no-restricted-imports'),
  );
  assert.deepEqual(
    await ruleIds(
      'import type { UIMessageChunk } from "ai"; export type Chunk = UIMessageChunk;',
      'src/shared/contracts/chat.ts',
    ),
    [],
  );
  assert.ok(
    (
      await ruleIds(
        'import { streamText } from "ai"; export { streamText };',
        'src/shared/contracts/chat.ts',
      )
    ).includes('no-restricted-imports'),
  );
});
