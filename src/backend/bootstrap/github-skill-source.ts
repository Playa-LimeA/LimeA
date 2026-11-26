import { createHash } from 'node:crypto';
import { z } from 'zod';
import { githubSkillLink } from '../../shared/contracts/team-skills.ts';
import { teamSkillDigest } from '../../application/skills/team-skill-version.ts';
import { parseSkillDocument } from '../../application/skills/skill-scanner.ts';
import {
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_IMPORT_BYTES,
  MAX_SKILL_IMPORT_ENTRIES,
  MAX_SKILL_RESULT_RESOURCES,
} from '../../application/skills/limits.ts';
import {
  readBoundedArchive,
  safeArchivePath,
} from '../../infrastructure/filesystem/bounded-archive.ts';
import { readBoundedResponse } from '../../infrastructure/web/bounded-response.ts';

export const githubSkillOriginFile = '.limea-github-skill.json';
const githubCommit = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) });
const archiveLimits = {
  label: 'GitHub 技能源',
  maxBytes: 16 * 1024 * 1024,
  maxExpanded: 64 * 1024 * 1024,
  maxFile: MAX_SKILL_IMPORT_BYTES,
  maxEntries: 12000,
};

export async function fetchGithubSkill(url: string, fetcher: typeof fetch, signal: AbortSignal) {
  const link = githubSkillLink(url);
  if (!link) throw new Error('GitHub 技能链接无效');
  const { owner, repository, ref, directory } = link;
  if (directory) safeArchivePath(directory, '技能目录');
  const hostPath = owner + '/' + repository;
  const commitPath = ref ? '/commits/' + encodeURIComponent(ref) : '/commits?per_page=1';
  async function get(address: string, limit: number) {
    const response = await fetcher(address, {
      signal,
      redirect: 'error',
      credentials: 'omit',
      headers: { 'User-Agent': 'LimeA', Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error('GitHub 技能请求失败 (' + response.status + ')');
    }
    return readBoundedResponse(response, limit, 'GitHub 技能');
  }
  const doc: unknown = JSON.parse(
    (await get('https://api.github.com/repos/' + hostPath + commitPath, 1024 * 1024)).toString(
      'utf8',
    ),
  );
  const commit = ref ? githubCommit.parse(doc).sha : z.tuple([githubCommit]).parse(doc)[0].sha;
  const archive = await get(
    'https://codeload.github.com/' + hostPath + '/zip/' + commit,
    archiveLimits.maxBytes,
  );
  const files = selectDirectory(await readBoundedArchive(archive, archiveLimits), directory);
  const manifest = files.get('SKILL.md');
  if (!manifest || manifest.length > MAX_SKILL_FILE_BYTES)
    throw new Error('技能缺少可用的 SKILL.md');
  const skill = parseSkillDocument(new TextDecoder('utf-8', { fatal: true }).decode(manifest));
  if (!skill.modelInvocable) throw new Error('技能不允许模型调用');
  const hash = createHash('sha256');
  for (const path of [...files.keys()].sort()) {
    const bytes = files.get(path)!;
    hash.update(JSON.stringify([path, bytes.length]));
    hash.update(bytes);
  }
  const source = directory ? hostPath + '/' + directory : hostPath;
  const origin = {
    repository: hostPath,
    directory,
    commit,
    digest: hash.digest('hex'),
  };
  const namesIn = (kind: string) =>
    [...files.keys()]
      .filter((path) => path.startsWith(kind + '/'))
      .map((path) => path.slice(kind.length + 1))
      .filter((name) => !name.startsWith('.') && !name.includes('/'))
      .sort()
      .slice(0, MAX_SKILL_RESULT_RESOURCES);
  const modelDigest = await teamSkillDigest(
    'user',
    manifest,
    { references: namesIn('references'), scripts: namesIn('scripts'), assets: namesIn('assets') },
    (kind, name) => files.get(kind + '/' + name)!,
  );
  return { name: skill.name, source, commit, origin, files, modelDigest };
}

function selectDirectory(archive: Map<string, Buffer>, directory: string): Map<string, Buffer> {
  const root = archive.keys().next().value?.split('/')[0];
  if (!root) throw new Error('GitHub 归档为空');
  const prefix = root + '/' + (directory ? directory + '/' : '');
  const selected = new Map<string, Buffer>();
  const paths = new Map<string, { path: string; file: boolean }>();
  let size = 0;
  for (const [path, bytes] of archive) {
    if (!path.startsWith(root + '/')) throw new Error('GitHub 归档根目录无效');
    if (!path.startsWith(prefix)) continue;
    const local = safeArchivePath(path.slice(prefix.length), '技能目录');
    const segments = local.split('/');
    if (segments.some((segment) => ['.git', githubSkillOriginFile].includes(segment.toLowerCase())))
      throw new Error('技能目录使用了保留路径');
    for (let i = 1; i <= segments.length; i++) {
      const name = segments.slice(0, i).join('/');
      const key = name.toLowerCase();
      const file = i === segments.length;
      const previous = paths.get(key);
      if (previous && (previous.path !== name || previous.file !== file))
        throw new Error('技能目录路径冲突');
      paths.set(key, { path: name, file });
    }
    size += bytes.length;
    if (size > MAX_SKILL_IMPORT_BYTES - 2048 || paths.size >= MAX_SKILL_IMPORT_ENTRIES)
      throw new Error('技能目录超过导入上限');
    selected.set(local, bytes);
  }
  return selected;
}
