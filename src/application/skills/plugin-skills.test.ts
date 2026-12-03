import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSkillService } from './skill-service.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import { pluginRecordSchema } from '../../shared/contracts/plugin-management.ts';
import type { SkillStore } from '../ports/skill-store.ts';

test('插件技能按所有者隔离，按需读参考，随启停撤销并冻结运行版本', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'limea-plugin-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plugin = join(root, 'plugin');
  const folder = join(plugin, 'skills', 'notion-workspace');
  await mkdir(join(folder, 'references'), { recursive: true });
  await writeFile(
    join(folder, 'SKILL.md'),
    '---\nname: notion-workspace\ndescription: Read and write Notion.\n---\nUse append_blocks.',
  );
  await writeFile(join(folder, 'references', 'blocks.md'), 'Use the fixed append operation.');
  const record = pluginRecordSchema.parse({
    directory: plugin,
    digest: 'a'.repeat(64),
    enabled: true,
    manifest: {
      id: 'connectors.notion',
      name: 'Notion',
      version: '2.1.0',
      apiVersion: 10,
      hostVersion: '*',
      entry: 'backend.mjs',
      skills: ['skills/notion-workspace/SKILL.md'],
      tools: [],
    },
  });
  let active = [record];
  const preferences = new Map<string, boolean>();
  const store: SkillStore = {
    async listSkillPreferences() {
      return [...preferences].map(([skillId, enabled]) => ({ skillId, enabled, updatedAt: 0 }));
    },
    async setSkillEnabled({ skillId, enabled }) {
      assert.ok(skillId.length <= 64);
      preferences.set(skillId, enabled);
      return { skillId, enabled, updatedAt: 0 };
    },
    async removeSkillPreference(id) {
      preferences.delete(id);
    },
  };
  const options = {
    store,
    officialDirectory: join(root, 'official'),
    userDirectory: join(root, 'user'),
    plugins: () => active,
  };
  const service = createSkillService(options);
  await service.initialize();
  const snapshot = await service.snapshot('run');
  const name = 'connectors.notion:notion-workspace';
  assert.equal(snapshot[0]?.name, name);
  assert.equal(snapshot[0]?.source, 'plugin');
  assert.match(
    (await service.load({ name, runId: 'run', reference: 'blocks.md' })).content,
    /fixed append/,
  );
  assert.equal((await service.load({ name, runId: 'run' })).content, 'Use append_blocks.');
  const recordWithTools = pluginRecordSchema.parse({
    ...record,
    digest: 'b'.repeat(64),
    manifest: {
      ...record.manifest,
      tools: [
        {
          id: 'append_blocks',
          name: 'Append blocks',
          description: 'Append blocks to a page.',
          access: 'write',
          inputSchema: { type: 'object' },
          modes: ['work'],
        },
      ],
    },
  });
  const mapped = await createSkillService({ ...options, plugins: () => [recordWithTools] }).load({
    name,
  });
  assert.equal(
    mapped.content,
    `Use append_blocks.\n\nPlugin tool names:\nappend_blocks: ${pluginToolName(record.manifest.id, 'append_blocks')}`,
  );
  await assert.rejects(service.load({ name, reference: '../SKILL.md' }), /未知技能资源/);
  await service.setEnabled({ name, enabled: false });
  assert.equal((await service.snapshot('next')).length, 0);
  assert.equal((await service.snapshot('run')).length, 1);
  assert.equal((await createSkillService(options).view()).skills[0]?.enabled, false);
  active = [{ ...record, digest: 'b'.repeat(64) }];
  await assert.rejects(service.load({ name, runId: 'run' }), /插件已停用或更新/);
  active = [];
  assert.equal((await service.snapshot()).length, 0);
  service.release('run');
  await assert.rejects(service.load({ name, runId: 'run' }), /目录已关闭/);
});
