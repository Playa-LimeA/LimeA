import { createRequire } from 'node:module';
import type { IPty } from 'node-pty';
import type { Terminal } from '@xterm/headless';
import type { SerializeAddon } from '@xterm/addon-serialize';
import type { SpawnUserTerminal } from '../../application/ports/user-terminal-process.ts';
import { commandEnvironment } from './process-driver.ts';
const require = createRequire(import.meta.url);
/** PTY ownership survives renderer unmount; bounded emulator state supports reconnects. */
export const spawnUserTerminal: SpawnUserTerminal = (shell, cwd) => {
  const Headless = (require('@xterm/headless') as typeof import('@xterm/headless')).Terminal;
  const Serializer = (require('@xterm/addon-serialize') as typeof import('@xterm/addon-serialize'))
    .SerializeAddon;
  const screen: Terminal = new Headless({
    cols: 80,
    rows: 24,
    scrollback: 500,
    allowProposedApi: true,
  });
  const serializer: SerializeAddon = new Serializer();
  screen.loadAddon(serializer);
  const env = commandEnvironment();
  delete env['NO_COLOR'];
  env['TERM'] = 'xterm-256color';
  const args = shell.dialect === 'pwsh' ? ['-NoLogo'] : shell.dialect === 'cmd' ? [] : ['-i'];
  let pty: IPty;
  try {
    pty = (require('node-pty') as typeof import('node-pty')).spawn(shell.file, args, {
      cwd,
      env,
      cols: 80,
      rows: 24,
      name: 'xterm-256color',
    });
  } catch (error) {
    screen.dispose();
    throw error;
  }
  let end = 0;
  let start = 0;
  let buffer = '';
  let exited = false;
  let queued = 0;
  let parsed = Promise.resolve();
  const done = Promise.withResolvers<number>();
  const data = pty.onData((chunk) => {
    queued += chunk.length;
    if (queued > 131072) pty.pause();
    parsed = parsed.then(
      () =>
        new Promise<void>((resolve) =>
          screen.write(chunk, () => {
            buffer += chunk;
            end += chunk.length;
            if (buffer.length > 262144) {
              const drop = buffer.length - 262144;
              buffer = buffer.slice(drop);
              start += drop;
            }
            queued -= chunk.length;
            if (!exited && queued < 65536) pty.resume();
            resolve();
          }),
        ),
    );
  });
  const exit = pty.onExit(({ exitCode }) => {
    exited = true;
    done.resolve(exitCode);
  });
  let closing: Promise<void> | undefined;
  return {
    done: done.promise,
    write(value) {
      if (exited) throw new Error('Terminal has exited');
      pty.write(value);
    },
    resize(cols, rows) {
      if (!exited) pty.resize(cols, rows);
      screen.resize(cols, rows);
    },
    async read(cursor) {
      await parsed;
      if (cursor === undefined || cursor < start || cursor > end)
        return { data: serializer.serialize(), cursor: end, reset: true };
      const data = buffer.slice(cursor - start, cursor - start + 65536);
      return { data, cursor: cursor + data.length, reset: false };
    },
    async snapshot() {
      await parsed;
      return serializer.serialize();
    },
    close() {
      return (closing ??= (async () => {
        if (exited) return;
        if (process.platform !== 'win32') {
          try {
            process.kill(-pty.pid, 'SIGKILL');
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
          }
        }
        pty.kill();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            done.promise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('Terminal cleanup unconfirmed')), 5000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      })().catch((error) => {
        closing = undefined;
        throw error;
      }));
    },
    dispose() {
      data.dispose();
      exit.dispose();
      screen.dispose();
    },
  };
};
