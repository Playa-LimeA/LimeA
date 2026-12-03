import { createHash } from 'node:crypto';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { TeamSkillBinding } from '../../shared/contracts/team-skills.ts';
import {
  parseSkillReference,
  skillResourceNameSchema,
} from '../../shared/contracts/tools/skill.ts';
import {
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_IMPORT_BYTES,
  MAX_SKILL_RESOURCE_FILE_BYTES,
} from './limits.ts';
import { parseSkillDocument } from './skill-scanner.ts';
import { liveResources } from './skill-service.ts';
import type { SkillEntry } from './types.ts';

export async function readTeamSkillVersion(skill: SkillEntry, wantedReference?: string) {
  if (skill.source === 'plugin') return null;
  try {
    if (!(await lstat(skill.directory)).isDirectory()) return null;
    // The app archive uses Electron's virtual filesystem. Only the user directory is writable.
    const userDirectory = skill.source === 'user' ? await realpath(skill.directory) : undefined;
    const read = (path: string, maxBytes: number) =>
      userDirectory
        ? readUserFile(path, maxBytes, userDirectory, skill.directory)
        : readOfficialFile(path, maxBytes);
    const raw = await read(skill.skillFilePath, MAX_SKILL_FILE_BYTES);
    const parsed = parseSkillDocument(raw.toString('utf8'));
    if (parsed.name !== skill.name || !parsed.modelInvocable) return null;

    const resources = await liveResources(skill);
    const requested =
      wantedReference === undefined ? undefined : parseSkillReference(wantedReference);
    let reference: string | undefined;
    const digest = await teamSkillDigest(
      skill.source,
      raw,
      resources,
      async (kind, name, limit) => {
        const resource = await read(join(skill.directory, kind, name), limit);
        if (
          requested &&
          name === requested.fileName &&
          (requested.directory === undefined || requested.directory === kind) &&
          reference === undefined
        )
          reference = resource.toString('utf8').trim();
        return resource;
      },
    );
    const binding: TeamSkillBinding = {
      name: skill.name,
      source: skill.source,
      digest,
    };
    return { binding, resources, parsed, reference, referenceName: requested?.fileName };
  } catch {
    return null;
  }
}

type SkillResources = Awaited<ReturnType<typeof liveResources>>;

export async function teamSkillDigest(
  source: TeamSkillBinding['source'],
  raw: Buffer,
  resources: SkillResources,
  readResource: (
    kind: 'references' | 'scripts',
    name: string,
    limit: number,
  ) => Buffer | Promise<Buffer>,
) {
  const digest = createHash('sha256');
  digest.update(JSON.stringify([source, raw.length, resources]));
  digest.update(raw);
  let bytes = raw.length;
  for (const kind of ['references', 'scripts'] as const) {
    for (const name of resources[kind]) {
      if (!skillResourceNameSchema.safeParse(name).success)
        throw new Error('Invalid skill resource');
      const limit = Math.min(MAX_SKILL_RESOURCE_FILE_BYTES, MAX_SKILL_IMPORT_BYTES - bytes);
      const resource = await readResource(kind, name, limit);
      if (resource.length > limit) throw new Error('Skill resource too large');
      bytes += resource.length;
      digest.update(JSON.stringify([kind, name, resource.length]));
      digest.update(resource);
    }
  }
  return digest.digest('hex');
}

async function readOfficialFile(path: string, maxBytes: number): Promise<Buffer> {
  const info = await lstat(path);
  if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid official skill file');
  const data = await readFile(path);
  if (data.length > maxBytes) throw new Error('Invalid official skill file size');
  return data;
}

export async function readUserFile(
  path: string,
  maxBytes: number,
  canonicalDirectory: string,
  sourceDirectory: string,
): Promise<Buffer> {
  const parent = dirname(path);
  const expectedParent = join(canonicalDirectory, relative(sourceDirectory, parent));
  const parentIsCurrent = async () =>
    (await lstat(sourceDirectory)).isDirectory() &&
    (await lstat(parent)).isDirectory() &&
    (await realpath(parent)) === expectedParent;
  const before = await lstat(path);
  if (!before.isFile() || before.size > maxBytes || !(await parentIsCurrent()))
    throw new Error('Invalid user skill file');
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino)
      throw new Error('User skill file replaced during read');
    // Bound the read even if a file grows after lstat.
    const data = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < data.length) {
      const { bytesRead } = await file.read(data, length, data.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await lstat(path);
    if (
      !after.isFile() ||
      length !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      !(await parentIsCurrent())
    )
      throw new Error('User skill file changed during read');
    return data.subarray(0, length);
  } finally {
    await file.close();
  }
}
