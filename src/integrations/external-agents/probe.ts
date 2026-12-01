import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { startWindowsAgentProcess } from '../../infrastructure/external-agents/windows-process.ts';
import type { ExternalAgentProbe } from './settings.ts';

export function createExternalAgentProbe(options: {
  nativeResources: string;
  controlDirectory: string;
}): ExternalAgentProbe {
  return async (launch, args, cwd) => {
    const process = await startWindowsAgentProcess({
      ...options,
      executable: launch.executable,
      args: [...launch.prefix, ...args],
      cwd,
      env: launch.env,
      launchId: randomUUID(),
      persistIdentity: () => Promise.resolve(),
      signal: AbortSignal.timeout(8000),
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let overflowed = false;
    function capture(chunks: Buffer[]) {
      return (chunk: Buffer) => {
        size += chunk.length;
        if (size <= 16_384) chunks.push(chunk);
        else if (!overflowed) {
          overflowed = true;
          void process.stop().catch(() => undefined);
        }
      };
    }
    process.stdout.on('data', capture(out));
    process.stderr.on('data', capture(err));
    const cancel = new AbortController();
    const expiration = delay(8000, null, { signal: cancel.signal })
      .then(() => process.stop())
      .catch(() => null);
    let exit;
    try {
      exit = await Promise.race([process.exited, expiration]);
    } finally {
      cancel.abort();
    }
    const stdout = Buffer.concat(out).toString('utf8');
    const stderr = Buffer.concat(err).toString('utf8');
    if (!exit?.treeExited || overflowed || exit.reason !== 'natural')
      throw new Error('external-agent-probe-incomplete');
    if (exit.exitCode !== 0) {
      throw Object.assign(new Error('external-agent-probe-rejected'), { stdout, stderr });
    }
    return { stdout, stderr };
  };
}
