import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readWindowsBootTime } from '../../infrastructure/commands/windows-boot.ts';

export interface ExternalAgentHostIdentity {
  hostId: string;
  bootedAt: number;
}

const exec = promisify(execFile);

async function readExternalAgentHost(): Promise<ExternalAgentHostIdentity | null> {
  if (process.platform !== 'win32') return null;
  try {
    const reg = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    const [{ stdout }, bootedAt] = await Promise.all([
      exec(
        reg,
        ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'],
        { windowsHide: true, timeout: 5000, maxBuffer: 2048 },
      ),
      readWindowsBootTime(),
    ]);
    const machine = /\bMachineGuid\s+REG_SZ\s+([\da-f-]{36})\s*$/im.exec(stdout)?.[1];
    if (!machine || !bootedAt) return null;
    return {
      hostId: createHash('sha256')
        .update('limea-external-worker:' + machine.toLowerCase())
        .digest('hex'),
      bootedAt,
    };
  } catch {
    return null;
  }
}

export function createExternalAgentHostReader(
  read = readExternalAgentHost,
): () => Promise<ExternalAgentHostIdentity | null> {
  let evidence: Promise<ExternalAgentHostIdentity | null> | undefined;
  return () =>
    (evidence ??= read().then((host) => {
      if (!host) evidence = undefined;
      return host;
    }));
}

export function isExternalAgentHostRestart(
  previous: { hostId: string | null; bootedAt: number | null; launchIntendedAt: number },
  current: ExternalAgentHostIdentity | null,
): boolean {
  return (
    !!current &&
    !!previous.hostId &&
    !!previous.bootedAt &&
    current.hostId === previous.hostId &&
    current.bootedAt > Math.max(previous.bootedAt, previous.launchIntendedAt) &&
    current.bootedAt <= Date.now()
  );
}
