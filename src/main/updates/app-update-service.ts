import type {
  AppUpdateAction,
  AppUpdateRelease,
  AppUpdateSnapshot,
} from '../../shared/contracts/app-updates.ts';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import type { InstallAttempt, createInstallAttemptStore } from './install-attempt.ts';
import type { VerifiedUpdate, WindowsUpdaterPort } from './windows-updater.ts';

type UpdateError = NonNullable<AppUpdateSnapshot['error']>;
type ActiveAction = Extract<AppUpdateAction, 'check' | 'download' | 'install'>;
type ActiveOperation = {
  action: ActiveAction;
  controller: AbortController;
  completion: Promise<AppUpdateSnapshot>;
};

interface UpdateServiceOptions {
  currentVersion: string;
  updater?: WindowsUpdaterPort;
  readSource(): Promise<CharacterMarketSource>;
  releasePage(source: CharacterMarketSource, version?: string): URL | undefined;
  openExternal(target: string): Promise<void>;
  confirmInstall(release: AppUpdateRelease, signal: AbortSignal): Promise<boolean>;
  quitForUpdate(afterCleanup: () => Promise<void>): boolean;
  attempts: ReturnType<typeof createInstallAttemptStore>;
  publish(snapshot: AppUpdateSnapshot): void;
  log(error: unknown): void;
  shutdownTimeoutMs?: number;
}

export function createAppUpdateService(options: UpdateServiceOptions) {
  const { updater } = options;
  const idlePhase = updater ? 'idle' : 'unavailable';
  let snapshot: AppUpdateSnapshot = {
    revision: 0,
    currentVersion: options.currentVersion,
    source: null,
    phase: idlePhase,
    releasePageAvailable: false,
  };
  let sourceRevision = 0;
  let active: ActiveOperation | undefined;
  let selected: { manifest: VerifiedUpdate; path?: string } | undefined;
  let installIntent: InstallAttempt | undefined;
  let handoffRequested = false;
  let handoffFailure: Promise<void> | undefined;
  let exiting = false;
  let disposal: Promise<void> | undefined;

  function publish(patch: Partial<AppUpdateSnapshot>) {
    if (exiting) return;
    snapshot = { ...snapshot, ...patch, revision: snapshot.revision + 1 };
    options.publish(snapshot);
  }

  const initialAttempt = options.attempts
    .reconcile(options.currentVersion)
    .then((lastInstall) => {
      if (lastInstall) publish({ lastInstall });
    })
    .catch(options.log);

  function candidateRelease(manifest: VerifiedUpdate): AppUpdateRelease {
    const { source, version, size, notes, releaseDate } = manifest;
    return { source, version, size, notes, releaseDate };
  }

  function reset(phase: AppUpdateSnapshot['phase'] = idlePhase) {
    selected = undefined;
    publish({ phase, release: undefined, progress: undefined, error: undefined });
  }

  function sourceChanged(source: CharacterMarketSource) {
    if (exiting || source === snapshot.source) return;
    sourceRevision += 1;
    const releasePageAvailable = Boolean(options.releasePage(source));
    const downloadStarted =
      active?.action === 'download' &&
      ['downloading', 'canceling', 'verifying'].includes(snapshot.phase);
    if (selected?.path || downloadStarted) {
      publish({ source, releasePageAvailable });
      return;
    }
    if (active?.action === 'check' && snapshot.phase === 'checking') active.controller.abort();
    selected = undefined;
    publish({
      source,
      releasePageAvailable,
      phase: idlePhase,
      release: undefined,
      progress: undefined,
      error: undefined,
    });
  }

  function failure(
    stage: UpdateError['stage'],
    code: UpdateError['code'],
    cause: unknown,
    source = snapshot.source,
  ) {
    options.log(cause);
    publish({
      ...(stage === 'openRelease' ? {} : { progress: undefined }),
      ...(stage === 'openRelease' || !updater ? {} : { phase: 'error' }),
      error: { stage, code, ...(source ? { source } : {}) },
    });
  }

  async function refreshSource(): Promise<CharacterMarketSource | null> {
    const revision = sourceRevision;
    try {
      const source = await options.readSource();
      if (revision === sourceRevision) sourceChanged(source);
      return snapshot.source;
    } catch (error) {
      if (!exiting && revision === sourceRevision) failure('source', 'operation-failed', error);
      return null;
    }
  }

  function run(action: ActiveAction, body: (signal: AbortSignal) => Promise<void>) {
    if (!updater || active || exiting) return Promise.resolve(snapshot);
    const controller = new AbortController();
    const completion = Promise.resolve()
      .then(() => {
        if (!controller.signal.aborted) return body(controller.signal);
      })
      .catch((error: unknown) => failure(action, 'operation-failed', error))
      .then(() => snapshot)
      .finally(() => {
        active = undefined;
      });
    active = { action, controller, completion };
    return completion;
  }

  async function check(signal: AbortSignal) {
    if (!updater) return;
    reset();
    const source = await refreshSource();
    if (!source || signal.aborted || exiting) return;

    const revision = sourceRevision;
    publish({ phase: 'checking' });
    try {
      const manifest = await updater.check(source, signal);
      if (signal.aborted || revision !== sourceRevision || exiting) return;
      if (!manifest) {
        publish({ phase: 'current' });
        return;
      }
      selected = { manifest };
      publish({ phase: 'available', release: candidateRelease(manifest) });
    } catch (error) {
      if (signal.aborted || revision !== sourceRevision || exiting) return;
      const code = (error as { code?: string } | null)?.code;
      failure('check', code === 'invalid-manifest' ? 'invalid-manifest' : 'network', error, source);
    }
  }

  async function download(signal: AbortSignal) {
    const candidate = selected;
    if (!updater || !candidate || candidate.path) return;
    const { manifest } = candidate;
    const source = await refreshSource();
    if (signal.aborted || exiting || selected !== candidate || source !== manifest.source) return;

    function restoreAfterCancellation() {
      if (snapshot.source === manifest.source) {
        publish({ phase: 'available', progress: undefined, error: undefined });
      } else {
        reset();
      }
    }

    let path: string;
    publish({ phase: 'downloading', error: undefined, progress: undefined });
    try {
      path = await updater.download(manifest, signal, ({ transferred, total }) => {
        if (signal.aborted || snapshot.phase !== 'downloading') return;
        publish({ progress: { transferred, total: total > 0 ? total : null } });
      });
    } catch (error) {
      if (signal.aborted) restoreAfterCancellation();
      else {
        if (snapshot.source !== manifest.source) reset();
        const code = (error as { code?: string } | null)?.code;
        failure(
          'download',
          code === 'invalid-installer' ||
            code === 'ERR_CHECKSUM_MISMATCH' ||
            code === 'ERR_UPDATER_INVALID_SIGNATURE'
            ? 'integrity'
            : 'network',
          error,
          manifest.source,
        );
      }
      return;
    }
    if (signal.aborted || exiting) {
      restoreAfterCancellation();
      return;
    }
    publish({ phase: 'verifying', progress: undefined });
    try {
      await updater.verifyInstaller(path, manifest);
    } catch (error) {
      reset();
      failure('verify', 'integrity', error, manifest.source);
      return;
    }
    if (exiting) return;
    selected = { manifest, path };
    publish({ phase: 'ready' });
  }

  async function recordShutdownFailure(reason: 'cleanup' | 'handoff') {
    if (!installIntent) return;
    await options.attempts.write({ ...installIntent, failure: reason }).catch(options.log);
  }

  async function install(signal: AbortSignal, isCurrent: () => boolean) {
    const candidate = selected;
    if (!updater || !candidate?.path) return;
    const { manifest, path } = candidate;
    const allowed = () => !signal.aborted && !exiting && selected === candidate && isCurrent();
    if (!allowed() || !(await options.confirmInstall(candidateRelease(manifest), signal))) return;
    if (!allowed()) return;
    try {
      await updater.verifyInstaller(path, manifest);
    } catch (error) {
      reset();
      failure('verify', 'integrity', error, manifest.source);
      return;
    }
    await initialAttempt;
    if (!allowed()) return;

    const intent = {
      schemaVersion: 1 as const,
      currentVersion: options.currentVersion,
      targetVersion: manifest.version,
      source: manifest.source,
      requestedAt: new Date().toISOString(),
    };
    try {
      await options.attempts.write(intent);
    } catch (error) {
      failure('install', 'operation-failed', error, manifest.source);
      return;
    }
    if (allowed()) {
      installIntent = intent;
      publish({ phase: 'installing', error: undefined });
      if (
        options.quitForUpdate(async () => {
          try {
            await updater.verifyInstaller(path, manifest);
            handoffRequested = true;
            if (!updater.install()) throw new Error('Update installer handoff refused');
            await new Promise<void>((resolve) => setImmediate(resolve));
            await handoffFailure;
          } catch (error) {
            options.log(error);
            handoffFailure ??= recordShutdownFailure('handoff');
            await handoffFailure;
          }
        })
      ) {
        return;
      }
      installIntent = undefined;
      publish({ phase: 'ready' });
    }
    await options.attempts.clear().catch(options.log);
  }

  return {
    sourceChanged,
    async getState(): Promise<AppUpdateSnapshot> {
      await initialAttempt;
      if (!snapshot.source && !active && !exiting) await refreshSource();
      return snapshot;
    },
    async request(action: AppUpdateAction, isCurrent: () => boolean): Promise<AppUpdateSnapshot> {
      if (exiting || !isCurrent()) return snapshot;
      switch (action) {
        case 'check':
          if (active?.action === 'check' && active.controller.signal.aborted) {
            await active.completion;
            if (!isCurrent()) return snapshot;
          }
          return run(action, check);
        case 'download':
          return run(action, download);
        case 'cancel':
          if (active?.action === 'download' && snapshot.phase === 'downloading') {
            publish({ phase: 'canceling' });
            active.controller.abort();
          }
          return snapshot;
        case 'install':
          return run(action, (signal) => install(signal, isCurrent));
        case 'openRelease': {
          const source = snapshot.release?.source ?? (snapshot.source || (await refreshSource()));
          if (!source || exiting || !isCurrent()) return snapshot;
          const target = options.releasePage(source, snapshot.release?.version);
          if (!target) return snapshot;
          try {
            await options.openExternal(target.href);
            if (snapshot.error?.stage === 'openRelease') publish({ error: undefined });
          } catch (error) {
            failure('openRelease', 'operation-failed', error, source);
          }
          return snapshot;
        }
      }
    },
    recordShutdownFailure: () => recordShutdownFailure('cleanup'),
    reportUpdaterError(error: Error) {
      if (!handoffRequested) return;
      options.log(error);
      handoffFailure ??= recordShutdownFailure('handoff');
    },
    dispose(): Promise<void> {
      if (disposal) return disposal;
      exiting = true;
      const operation = active;
      operation?.controller.abort();
      disposal = (async () => {
        if (!operation) return;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            operation.completion,
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error('App update shutdown timed out')),
                options.shutdownTimeoutMs ?? 5_000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      })();
      return disposal;
    },
  };
}
