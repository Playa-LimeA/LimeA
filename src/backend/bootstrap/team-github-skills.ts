import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TeamSkillStore } from '../../application/ports/team-skill-store.ts';
import { MAX_SKILL_IMPORT_ENTRIES } from '../../application/skills/limits.ts';
import type { SkillService } from '../../application/skills/skill-service.ts';
import { readTeamSkillVersion, readUserFile } from '../../application/skills/team-skill-version.ts';
import type { SkillRecord } from '../../application/skills/types.ts';
import { SkillError } from '../../shared/contracts/skills.ts';
import {
  confirmGithubSkillSchema,
  previewGithubSkillSchema,
  type ConfirmGithubSkillInput,
  type PreviewGithubSkillInput,
  type TeamGithubSkillInstall,
  type TeamGithubSkillPreview,
} from '../../shared/contracts/team-skills.ts';
import { fetchGithubSkill, githubSkillOriginFile } from './github-skill-source.ts';

type Package = Awaited<ReturnType<typeof fetchGithubSkill>>;
interface Approval {
  pkg: Package;
  characterId: string;
  windowId: number;
  expiresAt: number;
}
const previewLifeMs = 5 * 60_000;
const maxPreviews = 3;
const originText = (pkg: Package) => JSON.stringify(pkg.origin) + '\n';

export function createTeamGithubSkills(options: {
  skills: Pick<SkillService, 'findLocalSkill' | 'import'>;
  store: Pick<TeamSkillStore, 'isTeamSkillMember' | 'bindConfirmedTeamSkill'>;
  dataDirectory: string;
  fetch?: typeof fetch;
  changed: (characterId: string) => void;
}) {
  const { skills, store } = options;
  const approvals = new Map<string, Approval>();
  const activePreviews = new Set<number>();
  let installing = false;

  function expire() {
    for (const [id, approval] of approvals)
      if (approval.expiresAt <= Date.now()) approvals.delete(id);
  }

  return {
    async preview(raw: PreviewGithubSkillInput, windowId: number): Promise<TeamGithubSkillPreview> {
      const input = previewGithubSkillSchema.parse(raw);
      if (activePreviews.has(windowId) || activePreviews.size >= 2) return { status: 'busy' };
      activePreviews.add(windowId);
      expire();
      for (const [id, approval] of approvals)
        if (approval.windowId === windowId) approvals.delete(id);
      try {
        if (!(await store.isTeamSkillMember(input.characterId))) return { status: 'unavailable' };
        const pkg = await fetchGithubSkill(
          input.url,
          options.fetch ?? fetch,
          AbortSignal.timeout(25_000),
        );
        const local = await skills.findLocalSkill(pkg.name);
        if (local && !(await matchesPackage(local, pkg))) return { status: 'conflict' };
        while (approvals.size >= maxPreviews) approvals.delete(approvals.keys().next().value!);
        const approvalId = randomUUID();
        approvals.set(approvalId, {
          pkg,
          characterId: input.characterId,
          windowId,
          expiresAt: Date.now() + previewLifeMs,
        });
        return {
          status: 'ready',
          approvalId,
          name: pkg.name,
          source: pkg.source,
          commit: pkg.commit,
        };
      } catch {
        return { status: 'unavailable' };
      } finally {
        activePreviews.delete(windowId);
      }
    },
    async confirm(raw: ConfirmGithubSkillInput, windowId: number): Promise<TeamGithubSkillInstall> {
      const { approvalId } = confirmGithubSkillSchema.parse(raw);
      expire();
      const approval = approvals.get(approvalId);
      if (!approval || approval.windowId !== windowId) return 'expired';
      if (installing) return 'busy';
      approvals.delete(approvalId);
      installing = true;
      const { pkg, characterId } = approval;
      let imported = false;
      try {
        if (!(await store.isTeamSkillMember(characterId))) return 'unavailable';
        let local = await skills.findLocalSkill(pkg.name);
        if (local && !(await matchesPackage(local, pkg))) return 'conflict';
        const intentPath = await persistIntent(options.dataDirectory, approval);
        if (!local) {
          try {
            await importGithubPackage(skills, pkg);
            imported = true;
          } catch (error) {
            if (!(error instanceof SkillError) || error.code !== 'skill-exists') throw error;
          }
          local = await skills.findLocalSkill(pkg.name);
          if (!local || !(await matchesPackage(local, pkg))) {
            if (imported) return 'imported';
            await rm(intentPath, { force: true }).catch(() => {});
            return 'conflict';
          }
        }
        imported = true;
        const version = await readTeamSkillVersion({ ...local, enabled: true });
        if (version?.binding.digest !== pkg.modelDigest) return 'imported';
        const status = await store.bindConfirmedTeamSkill({ characterId, ...version.binding });
        if (status !== 'installed' && status !== 'already-installed') return 'imported';
        await rm(intentPath, { force: true }).catch(() => {});
        options.changed(characterId);
        return status;
      } catch {
        return imported ? 'imported' : 'unavailable';
      } finally {
        installing = false;
      }
    },
  };
}

async function persistIntent(dataDirectory: string, { pkg, characterId }: Approval) {
  const directory = join(dataDirectory, 'team-skill-install-intents');
  const text = JSON.stringify({ characterId, name: pkg.name, origin: pkg.origin }) + '\n';
  await mkdir(directory, { recursive: true });
  const path = join(directory, createHash('sha256').update(text).digest('hex') + '.json');
  try {
    await writeFile(path, text, { flag: 'wx', flush: true });
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST')
      throw error;
    const previous = await readUserFile(path, 2048, await realpath(directory), directory);
    if (previous.toString('utf8') !== text) throw error;
  }
  return path;
}

async function importGithubPackage(skills: Pick<SkillService, 'import'>, pkg: Package) {
  const staging = await mkdtemp(join(await realpath(tmpdir()), 'limea-github-skill-'));
  try {
    for (const [path, bytes] of pkg.files) {
      const target = join(staging, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: 'wx' });
    }
    await writeFile(join(staging, githubSkillOriginFile), originText(pkg), {
      flag: 'wx',
      flush: true,
    });
    await skills.import(staging, { expectedExternalName: pkg.name });
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

async function matchesPackage(skill: SkillRecord, pkg: Package): Promise<boolean> {
  if (skill.source !== 'user' || !skill.modelInvocable) return false;
  try {
    const directory = skill.directory;
    const canonical = await realpath(directory);
    const origin = await readUserFile(
      join(directory, githubSkillOriginFile),
      2048,
      canonical,
      directory,
    );
    if (origin.toString('utf8') !== originText(pkg)) return false;
    const pending = [''];
    let entries = 0;
    let count = 0;
    for (const relative of pending) {
      const parent = join(directory, relative);
      if (
        !(await lstat(parent)).isDirectory() ||
        (await realpath(parent)) !== join(canonical, relative)
      )
        return false;
      for (const entry of await readdir(parent, { withFileTypes: true })) {
        if (++entries > MAX_SKILL_IMPORT_ENTRIES) return false;
        const path = relative ? relative + '/' + entry.name : entry.name;
        if (path === githubSkillOriginFile) continue;
        if (entry.isDirectory()) {
          pending.push(path);
          continue;
        }
        const expected = pkg.files.get(path);
        if (!entry.isFile() || !expected) return false;
        const actual = await readUserFile(
          join(directory, path),
          expected.length,
          canonical,
          directory,
        );
        if (!actual.equals(expected)) return false;
        count++;
      }
    }
    return count === pkg.files.size;
  } catch {
    return false;
  }
}
