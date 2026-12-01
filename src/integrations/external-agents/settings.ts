import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import { EXTERNAL_AGENTS, externalAgentIdSchema } from '../../shared/contracts/external-agents.ts';
import type {
  ExternalAgentId,
  ExternalAgentStatus,
} from '../../shared/contracts/external-agents.ts';

const names: Record<ExternalAgentId, string> = {
  deepseek: 'dsh',
  codex: 'codex',
  claude: 'claude',
  antigravity: 'agy',
  cursor: 'cursor-agent',
  opencode: 'opencode',
  qwen: 'qwen',
};

const registration = z
  .object({
    executable: z.string(),
    fingerprint: z.string(),
    revision: z.string().uuid(),
  })
  .strict();
const registrations = z.partialRecord(externalAgentIdSchema, registration);

const agentKeys: Record<ExternalAgentId, readonly string[]> = {
  codex: ['CODEX_HOME', 'OPENAI_API_KEY'],
  claude: ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY'],
  deepseek: ['DSH_HOME', 'DEEPSEEK_API_KEY'],
  antigravity: ['GEMINI_API_KEY'],
  cursor: ['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN'],
  opencode: ['OPENCODE_CONFIG_DIR', 'OPENCODE_API_KEY'],
  qwen: ['QWEN_HOME', 'DASHSCOPE_API_KEY', 'OPENAI_API_KEY'],
};

const systemKeys = [
  'SystemRoot',
  'SystemDrive',
  'ComSpec',
  'WINDIR',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'HOME',
  'LOCALAPPDATA',
  'APPDATA',
  'PROGRAMDATA',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'TEMP',
  'TMP',
  'PATHEXT',
  'USERNAME',
  'PROCESSOR_ARCHITECTURE',
  'LANG',
  'LC_ALL',
];

export function externalAgentEnvironment(engine: ExternalAgentId): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const host = new Map(
    Object.entries(process.env).map(([key, value]) => [key.toUpperCase(), value]),
  );
  for (const key of [...systemKeys, ...agentKeys[engine]]) {
    const value = host.get(key.toUpperCase());
    if (value !== undefined) env[key] = value;
  }
  env.PATH = (host.get('PATH') ?? '').split(delimiter).filter(isAbsolute).join(delimiter);
  env.NO_COLOR = '1';
  return env;
}

async function fingerprint(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export interface ExternalAgentLaunch {
  executable: string;
  prefix: readonly string[];
  env: NodeJS.ProcessEnv;
}

export type ExternalAgentProbe = (
  launch: ExternalAgentLaunch,
  args: readonly string[],
  cwd: string,
) => Promise<{ stdout: string; stderr: string }>;

type LaunchFiles = { launch: ExternalAgentLaunch; files: readonly string[] };

async function fileAt(path: string) {
  try {
    const resolved = await realpath(path);
    if (!resolved.startsWith('\\\\') && (await stat(resolved)).isFile()) return resolved;
  } catch {
    // An installation candidate may not exist.
  }
  return null;
}

async function fileUnder(root: string, ...parts: string[]) {
  const file = await fileAt(join(root, ...parts));
  if (!file) return null;
  const path = relative(root, file);
  return path && !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep) ? file : null;
}

async function isDirectoryAt(directory: string, expected: string | undefined) {
  if (!expected) return false;
  try {
    return relative(directory, await realpath(expected)) === '';
  } catch {
    return false;
  }
}

const npmNative = {
  codex: [
    'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
    'node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
  ],
  claude: [
    'node_modules/@anthropic-ai/claude-code/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe',
    'node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe',
  ],
  opencode: [
    'node_modules/@opencode/cli/node_modules/@opencode/cli-windows-x64/bin/opencode.exe',
    'node_modules/@opencode/cli-windows-x64/bin/opencode.exe',
    'node_modules/opencode-ai/node_modules/opencode-windows-x64/bin/opencode.exe',
    'node_modules/opencode-windows-x64/bin/opencode.exe',
  ],
} as const;

const npmNode = {
  deepseek: { name: '@deepseek-ai/dsh', bin: 'dsh', entries: ['lib/bin.js'] },
  qwen: {
    name: '@qwen-code/qwen-code',
    bin: 'qwen',
    entries: ['cli-entry.js', 'scripts/cli-entry.js'],
  },
} as const;

async function npmLaunch(
  base: string,
  engine: ExternalAgentId,
  env: NodeJS.ProcessEnv,
): Promise<LaunchFiles | null> {
  const candidates = [
    env.APPDATA && join(env.APPDATA, 'npm'),
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'npm'),
    env.ProgramFiles && join(env.ProgramFiles, 'nodejs'),
  ];
  if (
    !(await Promise.all(candidates.map((candidate) => isDirectoryAt(base, candidate)))).some(
      Boolean,
    )
  )
    return null;
  if (engine === 'codex' || engine === 'claude' || engine === 'opencode') {
    for (const candidate of npmNative[engine]) {
      const executable = await fileUnder(base, ...candidate.split('/'));
      if (executable) return { launch: { executable, prefix: [], env }, files: [executable] };
    }
    return null;
  }
  if (engine !== 'deepseek' && engine !== 'qwen') return null;
  const pkg = npmNode[engine];
  const packageDir = join('node_modules', ...pkg.name.split('/'));
  const manifest = await fileUnder(base, packageDir, 'package.json');
  if (!manifest) return null;
  const metadata = z
    .object({ name: z.string(), bin: z.record(z.string(), z.string()) })
    .parse(JSON.parse(await readFile(manifest, 'utf8')));
  const entry = pkg.entries.find((expected) => expected === metadata.bin[pkg.bin]);
  if (metadata.name !== pkg.name || !entry) return null;
  const script = await fileUnder(base, packageDir, ...entry.split('/'));
  const nodeInPackageRoot = await fileUnder(base, 'node.exe');
  const executable =
    nodeInPackageRoot ??
    (env.ProgramFiles ? await fileAt(join(env.ProgramFiles, 'nodejs', 'node.exe')) : null) ??
    (env.LOCALAPPDATA
      ? await fileAt(join(env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe'))
      : null);
  return script && executable
    ? { launch: { executable, prefix: [script], env }, files: [executable, script, manifest] }
    : null;
}

async function cursorLaunch(base: string, env: NodeJS.ProcessEnv): Promise<LaunchFiles | null> {
  if (!env.LOCALAPPDATA || !(await isDirectoryAt(base, join(env.LOCALAPPDATA, 'cursor-agent'))))
    return null;
  const versions = await readdir(join(base, 'versions'), { withFileTypes: true });
  const ordered = versions.filter(
    (entry) => entry.isDirectory() && /^\d{4}\.\d{1,2}\.\d{1,2}-[a-f0-9]+$/i.test(entry.name),
  );
  const version = ordered.sort((left, right) =>
    right.name.localeCompare(left.name, 'en', { numeric: true }),
  )[0]?.name;
  if (!version) return null;
  const release = join('versions', version);
  const executable = await fileUnder(base, release, 'node.exe');
  const script = await fileUnder(base, release, 'index.js');
  const manifest = await fileUnder(base, release, 'package.json');
  if (!executable || !script || !manifest) return null;
  const metadata = z
    .object({ name: z.string() })
    .parse(JSON.parse(await readFile(manifest, 'utf8')));
  if (metadata.name !== '@anysphere/agent-cli-runtime') return null;
  return {
    launch: { executable, prefix: [script], env },
    files: [executable, script, manifest],
  };
}

async function launchFor(path: string, engine: ExternalAgentId): Promise<LaunchFiles> {
  const env = externalAgentEnvironment(engine);
  if (extname(path).toLowerCase() === '.exe')
    return { launch: { executable: path, prefix: [], env }, files: [path] };
  // The PowerShell file identifies a known installation layout. We never run its contents.
  const base = dirname(path);
  const result =
    engine === 'cursor' ? await cursorLaunch(base, env) : await npmLaunch(base, engine, env);
  if (!result) throw new Error('external-agent-launcher-unsupported');
  return { launch: result.launch, files: [path, ...result.files] };
}

async function fingerprintLaunch(files: readonly string[]) {
  if (files.length === 1) return fingerprint(files[0]!);
  const checked = await Promise.all(files.map(async (file) => [file, await fingerprint(file)]));
  return createHash('sha256').update(JSON.stringify(checked)).digest('hex');
}

async function canonicalExecutable(input: string, engine: ExternalAgentId): Promise<string> {
  if (!isAbsolute(input) || input.startsWith('\\\\'))
    throw new Error('external-agent-invalid-path');
  const path = await realpath(input);
  const name = basename(path).toLowerCase();
  if (
    path.startsWith('\\\\') ||
    !(await stat(path)).isFile() ||
    !new RegExp('^' + names[engine] + '(?:-[a-z0-9._-]+)?\\.(exe|ps1)$', 'i').test(name)
  ) {
    throw new Error('external-agent-invalid-path');
  }
  return path;
}

export async function claudeExternalIdentity(
  launch: ExternalAgentLaunch,
  cwd: string,
  probe: ExternalAgentProbe,
) {
  let output: string;
  try {
    output = (await probe(launch, ['auth', 'status'], cwd)).stdout;
  } catch (error) {
    if (
      typeof error !== 'object' ||
      !error ||
      !('stdout' in error) ||
      typeof error.stdout !== 'string'
    )
      return null;
    output = error.stdout;
  }
  try {
    const info = z
      .object({
        loggedIn: z.boolean(),
        email: z.string().optional(),
        orgId: z.string().optional(),
        authMethod: z.string().optional(),
      })
      .parse(JSON.parse(output));
    const apiKey = info.authMethod === 'api_key' ? launch.env.ANTHROPIC_API_KEY : undefined;
    const accountId =
      info.loggedIn && (info.email || apiKey)
        ? createHash('sha256')
            .update(JSON.stringify([info.email, info.orgId, apiKey]))
            .digest('hex')
        : null;
    return { loggedIn: info.loggedIn, accountId };
  } catch {
    return null;
  }
}

export function createExternalAgentSettings(
  directory: string,
  { probe }: { probe: ExternalAgentProbe },
) {
  const path = join(directory, 'external-agents.json');
  const configured = readFile(path, 'utf8')
    .then((text) => registrations.parse(JSON.parse(text)))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return {} as z.infer<typeof registrations>;
      throw error;
    });
  // Configuration is loaded on first use. A corrupt file must not become an unhandled rejection at startup.
  void configured.catch(() => undefined);
  const status = new Map<ExternalAgentId, ExternalAgentStatus>();
  let serial = Promise.resolve();
  const supported = process.platform === 'win32' && process.arch === 'x64';
  const unset = (
    engine: ExternalAgentId,
    executable: string | null,
    missing = false,
  ): ExternalAgentStatus => ({
    engine,
    executable,
    configured: executable !== null,
    version: null,
    availability: supported ? (missing ? 'missing' : 'unchecked') : 'unsupported',
    authentication: 'unknown',
  });

  async function save(next: z.infer<typeof registrations>) {
    await mkdir(directory, { recursive: true });
    const temporary = path + '.' + randomUUID();
    try {
      await writeFile(temporary, JSON.stringify(next), { encoding: 'utf8', flag: 'wx' });
      await rename(temporary, path);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  async function resolve(engine: ExternalAgentId, revision?: string) {
    const record = (await configured)[engine];
    if (!supported || !record || (revision && record.revision !== revision))
      throw new Error('external-agent-unavailable');
    const path = await canonicalExecutable(record.executable, engine);
    const { launch, files } = await launchFor(path, engine);
    if (path !== record.executable || (await fingerprintLaunch(files)) !== record.fingerprint)
      throw new Error('external-agent-executable-changed');
    return { revision: record.revision, path, launch };
  }

  async function refresh(engine: ExternalAgentId) {
    const record = (await configured)[engine];
    let next = unset(engine, record?.executable ?? null, !record);
    if (supported && record) {
      try {
        const { launch } = await resolve(engine);
        const result = await probe(launch, ['--version'], directory);
        const version = /\b\d{1,4}(?:\.\d+){1,3}(?:[-+][\da-z.-]{1,40})?\b/i.exec(
          result.stdout + '\n' + result.stderr,
        )?.[0];
        if (!version) throw new Error('external-agent-version-unrecognized');
        next = { ...next, version, availability: 'available' };
        if (engine === 'claude') {
          const auth = await claudeExternalIdentity(launch, directory, probe);
          if (auth) next.authentication = auth.loggedIn ? 'signed-in' : 'signed-out';
        }
        if (engine === 'codex') {
          try {
            const login = await probe(launch, ['login', 'status'], directory);
            if (/^(?:Logged in|API key configured)/im.test(login.stdout + login.stderr))
              next.authentication = 'signed-in';
          } catch {
            /* Failed status probes do not imply an expired account. */
          }
        }
      } catch {
        next.availability = 'failed';
      }
    }
    if ((await configured)[engine] === record) status.set(engine, next);
    return next;
  }

  function update(engine: ExternalAgentId, executable?: string) {
    const result = serial.then(async () => {
      const current = await configured;
      const next = { ...current };
      if (executable) {
        if (!supported) throw new Error('external-agent-platform-unsupported');
        const selected = await canonicalExecutable(executable, engine);
        const { files } = await launchFor(selected, engine);
        const fingerprint = await fingerprintLaunch(files);
        const previous = current[engine];
        next[engine] =
          previous?.executable === selected && previous.fingerprint === fingerprint
            ? previous
            : { executable: selected, fingerprint, revision: randomUUID() };
      } else delete next[engine];
      await save(next);
      if (next[engine]) current[engine] = next[engine];
      else delete current[engine];
      status.delete(engine);
      return refresh(engine);
    });
    serial = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return {
    async list() {
      const current = await configured;
      return EXTERNAL_AGENTS.map(
        ({ id }) => status.get(id) ?? unset(id, current[id]?.executable ?? null),
      );
    },
    async hasRevision(engine: ExternalAgentId, revision: string) {
      return supported && (await configured)[engine]?.revision === revision;
    },
    update,
    refresh,
    resolve,
  };
}
