import { stat } from 'node:fs/promises';
import type { TerminalStore } from '../ports/terminal-store.ts';
import type { SpawnUserTerminal, UserTerminalProcess } from '../ports/user-terminal-process.ts';
import type { ShellSnapshot } from '../../shared/contracts/commands.ts';
import {
  terminalRequestSchema,
  type TerminalRequest,
  type TerminalReply,
  type TerminalRecord,
  type UserTerminal,
} from '../../shared/contracts/terminal.ts';
const publicRecord = ({ screen: _screen, ...record }: TerminalRecord): UserTerminal => record;
export function createUserTerminalService(options: {
  store: TerminalStore;
  workspace: (sessionId: string) => Promise<string | null>;
  shells: () => Promise<ShellSnapshot[]>;
  spawn: SpawnUserTerminal;
  onFailure: (error: Error) => void;
}) {
  const live = new Map<string, { record: TerminalRecord; process: UserTerminalProcess }>();
  let queue = Promise.resolve();
  let stopping = false;
  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    const result = queue.then(action);
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  async function save(item: { record: TerminalRecord; process: UserTerminalProcess }) {
    item.record.screen = await item.process.snapshot();
    await options.store.saveUserTerminal(item.record);
  }
  async function close(record: TerminalRecord) {
    const item = live.get(record.terminalId);
    if (item) {
      record.status = 'stopping';
      await options.store.saveUserTerminal(record);
      try {
        await item.process.close();
        await save(item);
      } catch (error) {
        record.status = 'interrupted';
        await options.store.saveUserTerminal(record);
        throw error;
      }
      item.process.dispose();
      live.delete(record.terminalId);
    }
    record.status = 'closed';
    record.screen = '';
    await options.store.saveUserTerminal(record);
  }
  let checkpoint: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (stopping) return;
    checkpoint = setTimeout(() => {
      void serialize(async () => {
        for (const item of live.values()) await save(item);
      })
        .catch(options.onFailure)
        .finally(schedule);
    }, 2000);
    checkpoint.unref();
  };
  return {
    async initialize() {
      await options.store.recoverUserTerminals();
      schedule();
    },
    request(raw: TerminalRequest): Promise<TerminalReply> {
      const input = terminalRequestSchema.parse(raw);
      return serialize(async () => {
        if (stopping) throw new Error('Terminal service is stopping');
        if (input.action === 'shells')
          return {
            shells: (await options.shells()).map((shell) => ({ id: shell.id, name: shell.name })),
          };
        const cached = 'terminalId' in input ? live.get(input.terminalId) : undefined;
        if (cached && cached.record.sessionId !== input.sessionId)
          throw new Error('Terminal belongs to another session');
        const records =
          cached && input.action !== 'create'
            ? [cached.record]
            : await options.store.listUserTerminals(input.sessionId);
        const list = () => ({
          terminals: records.filter((r) => r.status !== 'closed').map(publicRecord),
        });
        if (input.action === 'list') return list();
        if (input.action === 'closeAll') {
          for (const record of records)
            if (record.status !== 'closed')
              await close(live.get(record.terminalId)?.record ?? record);
          return { terminals: [] };
        }
        const stored = records.find((r) => r.terminalId === input.terminalId);
        if (input.action === 'create') {
          if (stored) return { terminal: publicRecord(stored) }; // Never replay a consumed create identity.
          const cwd = await options.workspace(input.sessionId);
          if (!cwd) throw new Error('Select a conversation workspace before opening a terminal');
          if (
            live.has(input.terminalId) ||
            live.size >= 24 ||
            records.filter((r) => r.status !== 'closed').length >= 8
          )
            throw new Error('Terminal limit reached');
          if (!(await stat(cwd)).isDirectory()) throw new Error('Workspace unavailable');
          const shell = (await options.shells()).find((shell) => shell.id === input.shellId);
          if (!shell) throw new Error('Selected shell unavailable');
          const record: TerminalRecord = {
            terminalId: input.terminalId,
            sessionId: input.sessionId,
            title: shell.name,
            cwd,
            status: 'starting',
            cols: 80,
            rows: 24,
            exitCode: null,
            createdAt: Date.now(),
            screen: '',
            inputRevision: 0,
            inputPending: false,
          };
          await options.store.saveUserTerminal(record);
          let process: UserTerminalProcess;
          try {
            process = options.spawn(shell, cwd);
          } catch (error) {
            record.status = 'failed';
            await options.store.saveUserTerminal(record);
            throw error;
          }
          const item = { record, process };
          live.set(record.terminalId, item);
          record.status = 'running';
          void process.done
            .then((code) =>
              serialize(async () => {
                if (!live.has(record.terminalId)) return;
                record.exitCode = code;
                if (record.status === 'running') record.status = 'exited';
                await save(item);
              }),
            )
            .catch(options.onFailure);
          try {
            await options.store.saveUserTerminal(record);
          } catch (error) {
            await process.close();
            throw error;
          }
          return { terminal: publicRecord(record) };
        }
        if (!stored || stored.status === 'closed') throw new Error('Terminal unavailable');
        const item = live.get(input.terminalId);
        const record = item?.record ?? stored;
        if (input.action === 'close') {
          await close(record);
          return {};
        }
        if (input.action === 'read')
          return {
            terminal: publicRecord(record),
            output: item
              ? await item.process.read(input.cursor)
              : {
                  data: input.cursor === undefined ? record.screen : '',
                  cursor: 0,
                  reset: input.cursor === undefined,
                },
          };
        if (!item || record.status !== 'running') throw new Error('Terminal is not running');
        if (input.action === 'write') {
          if ((await options.workspace(input.sessionId)) !== record.cwd)
            throw new Error('The conversation workspace is unavailable; close the terminal');
          record.inputRevision++;
          record.inputPending = true;
          await options.store.saveUserTerminal(record);
          try {
            item.process.write(input.data);
            record.inputPending = false;
            await options.store.saveUserTerminal(record);
          } catch (error) {
            record.inputPending = true;
            record.status = 'interrupted';
            await options.store.saveUserTerminal(record);
            throw error;
          }
        } else if (input.action === 'resize') {
          item.process.resize(input.cols, input.rows);
          record.cols = input.cols;
          record.rows = input.rows;
        }
        return {};
      });
    },
    async dispose() {
      stopping = true;
      clearTimeout(checkpoint);
      await serialize(async () => {
        const results = await Promise.allSettled(
          [...live.values()].map((item) => close(item.record)),
        );
        const errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
        if (errors.length) throw new AggregateError(errors, 'Terminal cleanup failed');
      });
    },
  };
}
