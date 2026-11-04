// Assessment only. Uses public Playwright transport and Electron debugger APIs.
// Pattern reviewed against microsoft/vscode BrowserViewDebugger / BrowserViewGroup.
const { randomUUID } = require('node:crypto');

async function connectView(contents, chromium, log) {
  const debuggerApi = contents.debugger;
  debuggerApi.attach('1.3');
  await debuggerApi.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  const rootId = contents.getOrCreateDevToolsTargetId();
  const contextId = randomUUID();
  const targets = new Map();
  const sessions = new Map();
  const rootInfo = () => ({
    targetId: rootId,
    type: 'page',
    title: contents.getTitle(),
    url: contents.getURL(),
    attached: true,
    browserContextId: contextId,
  });
  targets.set(rootId, rootInfo());
  let rootSession;
  let closed = false;
  const pending = new Set();
  const emit = (message) => {
    if (!closed) transport.onmessage?.(message);
  };
  const onEvent = (_event, method, params, sessionId) => {
    if (sessionId && !sessions.has(sessionId)) return;
    if (method === 'Target.attachedToTarget') {
      if (!sessionId && params.targetInfo.targetId !== rootId) return;
      sessions.set(params.sessionId, params.targetInfo.targetId);
      targets.set(params.targetInfo.targetId, params.targetInfo);
      params = {
        ...params,
        targetInfo: {
          ...params.targetInfo,
          ...(params.targetInfo.targetId === rootId ? { type: 'page' } : {}),
          browserContextId: contextId,
        },
      };
    }
    if (method === 'Target.detachedFromTarget') {
      const id = sessions.get(params.sessionId);
      sessions.delete(params.sessionId);
      if (id !== rootId) targets.delete(id);
    }
    if (!sessionId && !method.startsWith('Target.')) return;
    emit({ method, params, ...(sessionId ? { sessionId } : {}) });
  };
  const transport = {
    send(message) {
      if (closed) throw new Error('assessment-transport-closed');
      pending.add(message);
      void dispatch(message)
        .then(
          (result) =>
            emit({
              id: message.id,
              result,
              ...(message.sessionId ? { sessionId: message.sessionId } : {}),
            }),
          (error) => {
            log.errors.push({ method: message.method, error: error.message });
            emit({
              id: message.id,
              error: { code: -32000, message: error.message },
              ...(message.sessionId ? { sessionId: message.sessionId } : {}),
            });
          },
        )
        .finally(() => pending.delete(message));
    },
    close() {
      if (closed) return;
      // Settle public CDP promises before disconnect; 1.64.0 has a known abrupt-close issue.
      for (const message of pending)
        emit({
          id: message.id,
          error: { code: -32000, message: 'assessment-transport-closed' },
          ...(message.sessionId ? { sessionId: message.sessionId } : {}),
        });
      closed = true;
      debuggerApi.off('message', onEvent);
      debuggerApi.off('detach', onDetach);
      if (!contents.isDestroyed() && debuggerApi.isAttached()) debuggerApi.detach();
      transport.onclose?.();
    },
  };
  const onDetach = () => transport.close();
  debuggerApi.on('message', onEvent);
  debuggerApi.on('detach', onDetach);
  async function dispatch({ method, params = {}, sessionId }) {
    log.methods.add(method);
    if (closed) throw new Error('assessment-transport-closed');
    if (sessionId && !sessions.has(sessionId)) throw new Error('assessment-session-out-of-scope');
    if (method === 'Target.getTargets')
      return {
        targetInfos: [rootInfo(), ...[...targets.values()].filter((t) => t.targetId !== rootId)],
      };
    if (method === 'Target.getBrowserContexts') return { browserContextIds: [] };
    if (method === 'Target.getTargetInfo') {
      const id = params.targetId ?? (sessionId ? sessions.get(sessionId) : rootId);
      if (!targets.has(id)) throw new Error('assessment-target-out-of-scope');
      return { targetInfo: id === rootId ? rootInfo() : targets.get(id) };
    }
    if (method === 'Target.attachToTarget') {
      if (!targets.has(params.targetId)) throw new Error('assessment-target-out-of-scope');
      return debuggerApi.sendCommand(method, { ...params, flatten: true }, sessionId);
    }
    if (method === 'Target.detachFromTarget') {
      if (!sessions.has(params.sessionId)) throw new Error('assessment-session-out-of-scope');
      return debuggerApi.sendCommand(method, params, sessionId);
    }
    if (method === 'Target.setAutoAttach' && !sessionId) {
      if (params.autoAttach && !rootSession) {
        rootSession = (
          await debuggerApi.sendCommand('Target.attachToTarget', {
            targetId: rootId,
            flatten: true,
          })
        ).sessionId;
      }
      return {};
    }
    if (!sessionId && method === 'Browser.getVersion') return debuggerApi.sendCommand(method);
    if (method === 'Input.insertText' && contents.getType() === 'webview') {
      await contents.insertText(params.text);
      return {};
    }
    // Browser lifecycle, context-wide storage/permission, target discovery and arbitrary attach
    // are deliberately unavailable. This is a small assessment adapter, not a production broker.
    if (
      !sessionId ||
      method.startsWith('Browser.') ||
      (method.startsWith('Target.') && method !== 'Target.setAutoAttach')
    )
      throw new Error('assessment-command-not-supported:' + method);
    return debuggerApi.sendCommand(method, params, sessionId);
  }
  const browser = await chromium.connectOverCDP(transport, { noDefaults: true, timeout: 12000 });
  return { browser, page: browser.contexts()[0].pages()[0], transport, rootId, targets };
}
module.exports = { connectView };
