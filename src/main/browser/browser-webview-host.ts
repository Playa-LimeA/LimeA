import {
  app,
  ipcMain,
  type BrowserWindow,
  type IpcMainEvent,
  type Session,
  type WebContents,
  type WebPreferences,
} from 'electron';
import { randomUUID } from 'node:crypto';
import { BrowserError } from '../../shared/contracts/browser';
import {
  BROWSER_GUEST_IPC,
  type BrowserGuestCommand,
} from '../../shared/protocol/browser-guest-ipc';

interface AttachInput {
  pageId: string;
  sessionId: string;
  runId?: string;
  partition: string;
  session: Session;
}

type PendingScope = Partial<Pick<AttachInput, 'pageId' | 'sessionId' | 'runId'>>;

interface Owner {
  contents: WebContents;
  generation: number;
  loaded: boolean;
  ready: boolean;
  unbind(): void;
}

interface InputChange {
  sequence: number;
  blocked: boolean;
  completion: PromiseWithResolvers<void>;
  timer: ReturnType<typeof setTimeout>;
}

interface Attachment {
  input: AttachInput;
  owner: Owner;
  generation: number;
  ticket: string;
  placeholder: string;
  phase: 'waiting' | 'sent' | 'accepted' | 'ready' | 'closing';
  completion: PromiseWithResolvers<WebContents>;
  timer: ReturnType<typeof setTimeout>;
  guest?: WebContents;
  didAttach?: boolean;
  domReady?: boolean;
  removeSent?: boolean;
  detachGuards?: () => void;
  closing?: Promise<void>;
  inputChange?: InputChange;
}

const ATTACH_TIMEOUT_MS = 5000;
const CLOSE_TIMEOUT_MS = 5000;
const INPUT_TIMEOUT_MS = 2000;

export function createBrowserWebviewHost() {
  const attachments = new Set<Attachment>();
  const tickets = new Map<string, Attachment>();
  const guests = new Map<number, Attachment>();
  let owner: Owner | undefined;
  let accepting: Attachment | undefined;
  let disposed = false;
  let disposal: Promise<void> | undefined;
  let inputSequence = 0;

  function current(record: Attachment) {
    return (
      owner === record.owner &&
      owner.generation === record.generation &&
      !owner.contents.isDestroyed()
    );
  }

  function trusted(event: IpcMainEvent) {
    return (
      owner &&
      !owner.contents.isDestroyed() &&
      event.sender === owner.contents &&
      event.senderFrame === owner.contents.mainFrame
    );
  }

  function send(target: Owner, command: BrowserGuestCommand) {
    target.contents.send(BROWSER_GUEST_IPC.command, command);
  }

  function finishInput(record: Attachment, error?: BrowserError) {
    const change = record.inputChange;
    if (!change) return;
    delete record.inputChange;
    clearTimeout(change.timer);
    if (error) change.completion.reject(error);
    else change.completion.resolve();
  }

  function removeWrapper(record: Attachment) {
    if (record.removeSent || !current(record)) return;
    record.removeSent = true;
    try {
      send(record.owner, { type: 'remove', pageId: record.input.pageId, ticket: record.ticket });
    } catch {
      // The owner document is leaving. There is no element to remove.
    }
  }

  function forget(record: Attachment) {
    clearTimeout(record.timer);
    tickets.delete(record.ticket);
    attachments.delete(record);
    if (record.guest && guests.get(record.guest.id) === record) guests.delete(record.guest.id);
    record.detachGuards?.();
    finishInput(record, new BrowserError('browser-page-unavailable'));
    removeWrapper(record);
  }

  function close(record: Attachment, error: BrowserError): Promise<void> {
    if (record.closing) return record.closing;
    record.phase = 'closing';
    tickets.delete(record.ticket);
    clearTimeout(record.timer);
    record.completion.reject(error);
    finishInput(record, error);
    const contents = record.guest;
    if (!contents || contents.isDestroyed()) {
      forget(record);
      return Promise.resolve();
    }

    const completion = Promise.withResolvers<void>();
    const onDestroyed = () => completion.resolve();
    const timer = setTimeout(
      () => completion.reject(new BrowserError('browser-close-unconfirmed', true)),
      CLOSE_TIMEOUT_MS,
    );
    contents.once('destroyed', onDestroyed);
    const closing = completion.promise.finally(() => {
      clearTimeout(timer);
      contents.off('destroyed', onDestroyed);
      if (record.closing === closing) delete record.closing;
    });
    record.closing = closing;
    removeWrapper(record);
    try {
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
    } catch {
      // A close call is not proof of destruction. Keep the slot and wait for confirmation.
    }
    return closing;
  }

  function sendWaiting() {
    if (!owner?.ready || !owner.loaded || disposed) return;
    for (const record of attachments) {
      if (record.phase !== 'waiting' || !current(record)) continue;
      record.phase = 'sent';
      try {
        send(owner, {
          type: 'create',
          pageId: record.input.pageId,
          ticket: record.ticket,
          partition: record.input.partition,
        });
      } catch {
        void close(record, new BrowserError('browser-window-unavailable')).catch(() => {});
      }
    }
  }

  function onReady(event: IpcMainEvent) {
    if (!trusted(event) || !owner) return;
    owner.ready = true;
    sendWaiting();
  }

  function onInputApplied(event: IpcMainEvent, value: unknown) {
    if (!trusted(event) || !value || typeof value !== 'object') return;
    if (!('pageId' in value) || !('ticket' in value) || !('sequence' in value)) return;
    const record = [...attachments].find(
      (candidate) =>
        candidate.phase === 'ready' &&
        current(candidate) &&
        candidate.input.pageId === value.pageId &&
        candidate.ticket === value.ticket,
    );
    if (record?.inputChange && record.inputChange.sequence === value.sequence) finishInput(record);
  }

  function onWillAttach(
    event: Electron.Event,
    preferences: WebPreferences,
    params: Record<string, string>,
  ) {
    const source = typeof params.src === 'string' ? params.src : '';
    const record = tickets.get(source.slice('about:blank#'.length));
    if (
      disposed ||
      !record ||
      record.phase !== 'sent' ||
      !current(record) ||
      source !== record.placeholder ||
      params.partition !== record.input.partition ||
      params.preload ||
      accepting
    ) {
      event.preventDefault();
      return;
    }

    for (const key of Object.keys(preferences) as (keyof WebPreferences)[]) delete preferences[key];
    Object.assign(preferences, {
      session: record.input.session,
      partition: record.input.partition,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      webSecurity: true,
      webviewTag: false,
      backgroundThrottling: false,
      safeDialogs: true,
      navigateOnDragDrop: false,
      zoomMode: 'isolated',
      // Route requests to BrowserHost's window-open handler. The provisional handler denies them.
      disablePopups: false,
    });
    delete params.preload;
    delete params.webpreferences;
    delete params.httpreferrer;
    delete params.useragent;
    record.phase = 'accepted';
    accepting = record;
    // Electron 44 creates this guest in the same will-attach call stack.
    queueMicrotask(() => {
      if (accepting !== record) return;
      accepting = undefined;
      void close(record, new BrowserError('browser-window-unavailable')).catch(() => {});
    });
  }

  function complete(record: Attachment) {
    if (!record.guest || !record.didAttach || !record.domReady) return;
    if (
      record.phase !== 'accepted' ||
      !current(record) ||
      record.guest.isDestroyed() ||
      record.guest.session !== record.input.session ||
      record.guest.getURL() !== record.placeholder
    ) {
      void close(record, new BrowserError('browser-page-unavailable')).catch(() => {});
      return;
    }
    clearTimeout(record.timer);
    tickets.delete(record.ticket);
    record.detachGuards?.();
    record.phase = 'ready';
    record.completion.resolve(record.guest);
  }

  function onCreated(_event: Electron.Event, contents: WebContents) {
    const record = accepting;
    if (
      !record ||
      contents.getType() !== 'webview' ||
      contents.hostWebContents !== record.owner.contents
    )
      return;
    accepting = undefined;
    record.guest = contents;
    guests.set(contents.id, record);

    const deny = (event: Electron.Event) => event.preventDefault();
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', deny);
    contents.on('will-redirect', deny);
    contents.on('will-attach-webview', deny);
    contents.once('dom-ready', () => {
      record.domReady = true;
      complete(record);
    });
    contents.once('destroyed', () => {
      record.completion.reject(new BrowserError('browser-page-unavailable'));
      forget(record);
    });
    record.detachGuards = () => {
      contents.off('will-navigate', deny);
      contents.off('will-redirect', deny);
      contents.off('will-attach-webview', deny);
      delete record.detachGuards;
    };
  }

  function onDidAttach(_event: Electron.Event, contents: WebContents) {
    const record = guests.get(contents.id);
    if (!record || record.phase !== 'accepted' || !current(record)) {
      // Do not destroy a native guest while Electron is in its attach callback.
      setImmediate(() => {
        if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
      });
      return;
    }
    record.didAttach = true;
    complete(record);
  }

  function invalidate(target: Owner) {
    target.generation++;
    target.loaded = false;
    target.ready = false;
    for (const record of attachments) {
      if (record.owner !== target) continue;
      void close(record, new BrowserError('browser-window-unavailable')).catch(() => {});
    }
  }

  app.on('web-contents-created', onCreated);
  ipcMain.on(BROWSER_GUEST_IPC.ready, onReady);
  ipcMain.on(BROWSER_GUEST_IPC.inputApplied, onInputApplied);

  function readyPage(pageId: string) {
    return [...attachments].find(
      (record) => record.phase === 'ready' && record.input.pageId === pageId && current(record),
    );
  }

  return {
    bind(window: BrowserWindow) {
      const { webContents: contents } = window;
      if (disposed || owner?.contents === contents) return;
      if (owner) {
        owner.unbind();
        invalidate(owner);
      }
      const target: Owner = {
        contents,
        generation: 0,
        loaded: false,
        ready: false,
        unbind() {
          contents.off('will-attach-webview', onWillAttach);
          contents.off('did-attach-webview', onDidAttach);
          contents.off('did-start-navigation', navigating);
          contents.off('did-finish-load', loaded);
          contents.off('render-process-gone', gone);
          contents.off('destroyed', destroyed);
        },
      };
      const navigating = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (details.isMainFrame && !details.isSameDocument) invalidate(target);
      };
      const loaded = () => {
        target.loaded = true;
        sendWaiting();
      };
      const gone = () => invalidate(target);
      const destroyed = () => {
        invalidate(target);
        if (owner === target) owner = undefined;
      };
      owner = target;
      contents.on('will-attach-webview', onWillAttach);
      contents.on('did-attach-webview', onDidAttach);
      contents.on('did-start-navigation', navigating);
      contents.on('did-finish-load', loaded);
      contents.on('render-process-gone', gone);
      contents.once('destroyed', destroyed);
    },

    async attach(input: AttachInput): Promise<WebContents> {
      if (!owner || owner.contents.isDestroyed() || disposed)
        throw new BrowserError('browser-window-unavailable');
      const all = [...attachments];
      const existing = all.find(
        (record) => record.input.pageId === input.pageId && current(record),
      );
      if (existing) {
        if (
          existing.input.sessionId !== input.sessionId ||
          existing.input.session !== input.session ||
          existing.input.partition !== input.partition
        )
          throw new BrowserError('browser-owner-mismatch');
        if (existing.phase === 'closing') throw new BrowserError('browser-page-unavailable');
        return existing.completion.promise;
      }
      if (
        all.length >= 12 ||
        all.filter((record) => record.input.sessionId === input.sessionId).length >= 4
      )
        throw new BrowserError('browser-page-limit');
      const ticket = randomUUID();
      const record: Attachment = {
        input,
        owner,
        generation: owner.generation,
        ticket,
        placeholder: `about:blank#${ticket}`,
        phase: 'waiting',
        completion: Promise.withResolvers<WebContents>(),
        timer: setTimeout(() => {
          void close(record, new BrowserError('browser-window-unavailable')).catch(() => {});
        }, ATTACH_TIMEOUT_MS),
      };
      attachments.add(record);
      tickets.set(ticket, record);
      sendWaiting();
      return record.completion.promise;
    },

    async cancelPending(scope: PendingScope = {}) {
      const pending = [...attachments].filter(
        (record) =>
          record.phase !== 'ready' &&
          (scope.pageId === undefined || record.input.pageId === scope.pageId) &&
          (scope.sessionId === undefined || record.input.sessionId === scope.sessionId) &&
          (scope.runId === undefined || record.input.runId === scope.runId),
      );
      await Promise.all(
        pending.map((record) => close(record, new BrowserError('browser-control-revoked'))),
      );
    },

    show(pageId: string | null) {
      if (!owner?.ready || !owner.loaded || owner.contents.isDestroyed() || disposed) return;
      send(owner, { type: 'show', pageId: pageId && readyPage(pageId) ? pageId : null });
    },

    async setInputBlocked(pageId: string, blocked: boolean) {
      const record = readyPage(pageId);
      if (!record) {
        if (blocked) throw new BrowserError('browser-page-unavailable');
        return;
      }
      if (record.inputChange?.blocked === blocked) return record.inputChange.completion.promise;
      finishInput(record, new BrowserError('browser-control-revoked'));
      const sequence = ++inputSequence;
      const completion = Promise.withResolvers<void>();
      record.inputChange = {
        sequence,
        blocked,
        completion,
        timer: setTimeout(() => {
          finishInput(record, new BrowserError('browser-page-unavailable'));
        }, INPUT_TIMEOUT_MS),
      };
      try {
        send(record.owner, { type: 'input', pageId, ticket: record.ticket, sequence, blocked });
      } catch {
        finishInput(record, new BrowserError('browser-window-unavailable'));
      }
      return completion.promise;
    },

    dispose() {
      if (disposal) return disposal;
      disposed = true;
      app.off('web-contents-created', onCreated);
      ipcMain.off(BROWSER_GUEST_IPC.ready, onReady);
      ipcMain.off(BROWSER_GUEST_IPC.inputApplied, onInputApplied);
      owner?.unbind();
      disposal = Promise.all(
        [...attachments].map((record) =>
          close(record, new BrowserError('browser-window-unavailable')),
        ),
      ).then(() => {});
      return disposal;
    },
  };
}
