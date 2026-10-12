import { EventEmitter } from 'node:events';
import type { StartupPhase, StartupState } from '../../shared/contracts/app';
import type { DatabaseProgress } from '../../shared/contracts/database';

export interface StartupStateStore {
  getSnapshot(): StartupState;
  setPhase(phase: StartupPhase): void;
  setDatabase(progress: DatabaseProgress): void;
  onChanged(listener: (state: StartupState) => void): () => void;
}

export function createStartupState(): StartupStateStore {
  const events = new EventEmitter();
  let phase: StartupPhase = 'starting';
  let revision = 0;
  let database: DatabaseProgress | undefined;
  const getSnapshot = (): StartupState => ({
    phase,
    revision,
    ...(database ? { database: { ...database } } : {}),
  });

  return {
    getSnapshot,
    setDatabase(value) {
      if (phase === 'quitting' || phase === 'failed') return;
      database = { ...value };
      revision += 1;
      events.emit('changed', getSnapshot());
    },
    setPhase(next) {
      // 退出是终态，迟到的启动或失败回调不能再把宿主标记为可用。
      if (phase === 'quitting' || phase === next) return;
      phase = next;
      revision += 1;
      events.emit('changed', getSnapshot());
    },
    onChanged(listener) {
      events.on('changed', listener);
      return () => {
        events.removeListener('changed', listener);
      };
    },
  };
}
