import {
  BrowserError,
  type BrowserHostPort,
  type BrowserHostReply,
} from '../../shared/contracts/browser.ts';
import type { BackendEvent } from '../../shared/protocol/backend.ts';

/** Browser-specific parent-port requests; observation failures cannot revoke control. */
export function createBrowserHostPort(
  send: (message: Extract<BackendEvent, { type: 'browser-request' | 'browser-cancel' }>) => void,
) {
  let nextId = 0;
  const pending = new Map<
    number,
    (value?: BrowserHostReply, error?: { code: string; uncertain: boolean }) => void
  >();
  const port: BrowserHostPort = {
    request(request, signal) {
      signal?.throwIfAborted();
      const observation = request.action === 'control-state';
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const clear = () => {
          clearTimeout(timer);
          pending.delete(id);
          signal?.removeEventListener('abort', abort);
        };
        const cancel = (code: string) => {
          clear();
          if (!observation && 'runId' in request && request.runId)
            send({ type: 'browser-cancel', runId: request.runId });
          reject(new BrowserError(observation ? 'browser-state-unavailable' : code, !observation));
        };
        const abort = () => cancel('browser-operation-cancelled');
        const timer = setTimeout(
          () => cancel('browser-transport-timeout'),
          observation ? 2000 : 30000,
        );
        signal?.addEventListener('abort', abort, { once: true });
        pending.set(id, (value, error) => {
          clear();
          if (error) reject(new BrowserError(error.code, !observation && error.uncertain));
          else resolve(value ?? {});
        });
        send({ type: 'browser-request', id, request });
      });
    },
  };
  return {
    ...port,
    receive(id: number, value?: BrowserHostReply, error?: { code: string; uncertain: boolean }) {
      pending.get(id)?.(value, error);
    },
    close() {
      for (const reply of pending.values())
        reply(undefined, { code: 'browser-result-unknown', uncertain: true });
      pending.clear();
    },
  };
}
