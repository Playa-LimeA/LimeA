import type { WebContents } from 'electron';
import type { ConnectOverCDPTransport } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { BrowserError } from '../../shared/contracts/browser';
import type { BrowserDomNode } from './browser-playwright-guard';

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: unknown;
  error?: { code: number; message: string };
}
interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
  title?: string;
  browserContextId?: string;
}
export interface BrowserViewport {
  revision: number;
  dimensions: string;
}
// Only the protocol surface used by the public page APIs is exposed. In
// particular Browser/Storage/context and global target operations never pass.
const pageMethods = new Set([
  'Page.enable',
  'Page.getFrameTree',
  'Page.setLifecycleEventsEnabled',
  'Page.addScriptToEvaluateOnNewDocument',
  'Page.removeScriptToEvaluateOnNewDocument',
  'Page.createIsolatedWorld',
  'Page.getLayoutMetrics',
  'Page.handleJavaScriptDialog',
  'Page.setInterceptFileChooserDialog',
  'Page.navigate',
  'Page.reload',
  'Page.stopLoading',
  'Runtime.enable',
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'Runtime.getProperties',
  'Runtime.releaseObject',
  'Runtime.releaseObjectGroup',
  'Runtime.runIfWaitingForDebugger',
  'Runtime.addBinding',
  'Runtime.removeBinding',
  'Log.enable',
  'Inspector.enable',
  'Network.enable',
  'Network.disable',
  'Network.getResponseBody',
  'DOM.enable',
  'DOM.describeNode',
  'DOM.resolveNode',
  'DOM.getDocument',
  'DOM.getContentQuads',
  'DOM.getBoxModel',
  'DOM.scrollIntoViewIfNeeded',
  'DOM.getFrameOwner',
  'DOM.getNodeForLocation',
  'DOM.requestNode',
  'Input.insertText',
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.setInterceptDrags',
  'Input.dispatchDragEvent',
  'Input.cancelDragging',
  'Emulation.setFocusEmulationEnabled',
  'Accessibility.enable',
  'Accessibility.getFullAXTree',
  'CSS.enable',
  'CSS.getComputedStyleForNode',
  'CSS.getMatchedStylesForNode',
]);

/** Public Playwright transport, restricted to one host-owned page and its frames. */
export function createBrowserPlaywrightTransport(
  contents: WebContents,
  onViewportChange?: () => void,
) {
  const debuggerApi = contents.debugger;
  debuggerApi.attach('1.3');
  const rootId = contents.getOrCreateDevToolsTargetId();
  const webview = contents.getType() === 'webview';
  const contextId = randomUUID();
  const sessions = new Map<string, { targetId: string; parent?: string }>();
  const targets = new Map<string, TargetInfo>();
  const pending = new Map<number, Message>();
  let attachment: Promise<unknown> | undefined;
  let rootSessionId: string | undefined;
  let viewportRevision = 0;
  let closed = false;
  let effects: (() => void) | undefined;
  let beforeEffect: (() => Promise<void>) | undefined;
  const rootInfo = (): TargetInfo => ({
    targetId: rootId,
    type: 'page',
    url: contents.getURL(),
    title: contents.getTitle(),
    browserContextId: contextId,
  });
  const emit = (message: Message) => {
    if (!closed) transport.onmessage?.(message);
  };
  const event = (
    _event: Electron.Event,
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ) => {
    if (closed || (sessionId && !sessions.has(sessionId))) return;
    if (method === 'Target.attachedToTarget') {
      const target = params['targetInfo'] as TargetInfo;
      const child = String(params['sessionId']);
      if ((!sessionId && target.targetId !== rootId) || (sessionId && target.type !== 'iframe')) {
        // Auto-attach excludes these targets below. If an unexpected target is
        // reported, never detach from inside Chromium's attach callback: that
        // can destroy a native session while Chromium is still initializing it.
        setImmediate(() => {
          if (closed || contents.isDestroyed() || !debuggerApi.isAttached()) return;
          void (async () => {
            if (params['waitingForDebugger'])
              await debuggerApi.sendCommand('Runtime.runIfWaitingForDebugger', {}, child);
            await debuggerApi.sendCommand(
              'Target.detachFromTarget',
              { sessionId: child },
              sessionId,
            );
          })().catch(() => {});
        });
        return;
      }
      sessions.set(child, {
        targetId: target.targetId,
        ...(sessionId ? { parent: sessionId } : {}),
      });
      if (!sessionId && target.targetId === rootId) rootSessionId = child;
      targets.set(target.targetId, target);
      params = {
        ...params,
        targetInfo: {
          ...target,
          ...(target.targetId === rootId ? { type: 'page' } : {}),
          browserContextId: contextId,
        },
      };
    } else if (method === 'Target.detachedFromTarget') {
      const child = String(params['sessionId']);
      if (!sessions.has(child)) return;
      const target = sessions.get(child)!.targetId;
      sessions.delete(child);
      targets.delete(target);
      if (rootSessionId === child) rootSessionId = undefined;
    } else if (!sessionId) {
      // Electron can emit notifications about unrelated application targets.
      return;
    }
    if (webview && sessionId === rootSessionId && method === 'Page.frameResized') {
      viewportRevision++;
      onViewportChange?.();
    }
    emit({ method, params, ...(sessionId ? { sessionId } : {}) });
  };
  const close = () => transport.close();
  const transport: ConnectOverCDPTransport = {
    send(raw) {
      const message = raw as Message;
      if (closed) throw new BrowserError('browser-control-revoked');
      if (!Number.isInteger(message.id) || typeof message.method !== 'string')
        throw new BrowserError('browser-protocol-invalid');
      pending.set(message.id!, message);
      void dispatch(message).then(
        (result) => reply(message, { result }),
        (error) =>
          reply(message, {
            error: {
              code: -32000,
              message: error instanceof Error ? error.message : 'browser-protocol-error',
            },
          }),
      );
    },
    close() {
      if (closed) return;
      // Public CDP requests and all child sessions must settle before closing,
      // including on Electron crashes (Playwright 1.64 has a close-path defect).
      for (const message of [...pending.values()])
        reply(message, { error: { code: -32000, message: 'browser-control-revoked' } });
      for (const [sessionId, value] of [...sessions].reverse())
        emit({
          method: 'Target.detachedFromTarget',
          params: { sessionId, targetId: value.targetId },
          ...(value.parent ? { sessionId: value.parent } : {}),
        });
      closed = true;
      debuggerApi.off('message', event);
      debuggerApi.off('detach', close);
      contents.off('destroyed', close);
      if (!contents.isDestroyed() && debuggerApi.isAttached()) debuggerApi.detach();
      sessions.clear();
      targets.clear();
      transport.onclose?.();
    },
  };
  function reply(message: Message, body: Partial<Message>) {
    if (!pending.delete(message.id!)) return;
    emit({
      id: message.id!,
      ...(message.sessionId ? { sessionId: message.sessionId } : {}),
      ...body,
    });
  }
  async function dispatch({ method, params = {}, sessionId }: Message) {
    if (closed || contents.isDestroyed()) throw new BrowserError('browser-control-revoked');
    if (sessionId && !sessions.has(sessionId))
      throw new BrowserError('browser-target-out-of-scope');
    if (!sessionId) {
      if (method === 'Browser.getVersion') return debuggerApi.sendCommand(method);
      if (method === 'Target.getTargetInfo') {
        if (params['targetId'] && params['targetId'] !== rootId)
          throw new BrowserError('browser-target-out-of-scope');
        return { targetInfo: rootInfo() };
      }
      if (method === 'Target.getTargets')
        return {
          targetInfos: [rootInfo(), ...[...targets.values()].filter((t) => t.targetId !== rootId)],
        };
      if (method === 'Target.getBrowserContexts') return { browserContextIds: [] };
      if (method === 'Target.setAutoAttach' && params['autoAttach'] === true) {
        attachment ??= debuggerApi.sendCommand('Target.attachToTarget', {
          targetId: rootId,
          flatten: true,
        });
        await attachment;
        return {};
      }
      throw new BrowserError('browser-protocol-not-supported');
    }
    // Electron already owns loading and network policy. Pausing a newly-created
    // OOPIF here can deadlock its load/isolated-world initialization. Attach to
    // live descendants; do not promise interception of their initial requests.
    if (method === 'Target.setAutoAttach')
      return debuggerApi.sendCommand(
        method,
        {
          autoAttach: params['autoAttach'] === true,
          waitForDebuggerOnStart: false,
          flatten: true,
          // Workers execute normally, but are outside the page-control API.
          // Filter before attachment instead of attaching and then detaching.
          filter: [{ type: 'iframe' }, { exclude: true }],
        },
        sessionId,
      );
    if (method === 'Target.detachFromTarget') {
      const child = sessions.get(String(params['sessionId']));
      if (!child || child.parent !== sessionId)
        throw new BrowserError('browser-target-out-of-scope');
      return debuggerApi.sendCommand(method, params, sessionId);
    }
    if (!method || !pageMethods.has(method))
      throw new BrowserError(`browser-protocol-not-supported:${method}`);
    if (method.startsWith('Input.')) {
      const recordEffect = effects;
      if (beforeEffect) {
        await beforeEffect();
        if (closed || contents.isDestroyed()) throw new BrowserError('browser-control-revoked');
        if (!sessions.has(sessionId)) throw new BrowserError('browser-target-out-of-scope');
      }
      recordEffect?.();
    }
    if (method === 'Input.insertText' && webview) {
      await contents.insertText(String(params['text'] ?? ''));
      return {};
    }
    const result = await debuggerApi.sendCommand(method, params, sessionId);
    return result;
  }
  debuggerApi.on('message', event);
  debuggerApi.on('detach', close);
  contents.once('destroyed', close);
  return {
    transport,
    async lookup(attribute: string) {
      for (const [sessionId] of sessions) {
        const send = async (
          method: string,
          params: object = {},
        ): Promise<Record<string, unknown>> => {
          if (closed || !sessions.has(sessionId)) throw new BrowserError('browser-control-revoked');
          return debuggerApi.sendCommand(method, params, sessionId);
        };
        const { root } = (await send('DOM.getDocument', { depth: -1, pierce: true })) as {
          root: BrowserDomNode;
        };
        let found: { node: BrowserDomNode; frameId: string } | undefined;
        const visit = (node: BrowserDomNode, inherited: string) => {
          const frameId = node.frameId ?? inherited;
          if (node.attributes?.includes(attribute)) found = { node, frameId };
          for (const child of [
            ...(node.children ?? []),
            ...(node.shadowRoots ?? []),
            ...(node.contentDocument ? [node.contentDocument] : []),
          ])
            visit(child, frameId);
        };
        visit(root, root.frameId ?? '');
        if (found) return { ...found, send };
      }
      throw new BrowserError('browser-element-missing');
    },
    setEffects(listener?: () => void, check?: () => Promise<void>) {
      effects = listener;
      beforeEffect = check;
    },
    async readViewport(): Promise<BrowserViewport> {
      const sessionId = rootSessionId;
      if (closed || !sessionId) throw new BrowserError('browser-observation-stale');
      const revision = viewportRevision;
      const metrics: Record<string, unknown> = await debuggerApi
        .sendCommand('Page.getLayoutMetrics', {}, sessionId)
        .catch(() => {
          throw new BrowserError('browser-observation-stale');
        });
      const layout = metrics['cssLayoutViewport'] as
        { clientWidth?: number; clientHeight?: number } | undefined;
      const visual = metrics['cssVisualViewport'] as
        { clientWidth?: number; clientHeight?: number; scale?: number; zoom?: number } | undefined;
      // Scroll positions can change during actionability checks. Compare only
      // the viewport geometry, and let resize events catch A → B → A changes.
      const dimensions = [
        layout?.clientWidth,
        layout?.clientHeight,
        visual?.clientWidth,
        visual?.clientHeight,
        visual?.scale,
        visual?.zoom ?? 1,
      ];
      if (
        closed ||
        sessionId !== rootSessionId ||
        revision !== viewportRevision ||
        !dimensions.every(
          (value) => typeof value === 'number' && Number.isFinite(value) && value > 0,
        )
      )
        throw new BrowserError('browser-observation-stale');
      return { revision, dimensions: dimensions.join('/') };
    },
    async focus() {
      await debuggerApi.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    },
  };
}
