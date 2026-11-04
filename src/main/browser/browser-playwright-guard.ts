import type { Frame, Locator } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { BrowserError, type BrowserSensitiveActions } from '../../shared/contracts/browser';
import { createBrowserInputGuard, isBrowserInputBlocked } from './browser-input-guard';

export interface BrowserDomNode {
  backendNodeId: number;
  nodeId: number;
  localName?: string;
  frameId?: string;
  attributes?: string[];
  children?: BrowserDomNode[];
  shadowRoots?: BrowserDomNode[];
  contentDocument?: BrowserDomNode;
}
export type BrowserNodeLookup = (attribute: string) => Promise<{
  node: BrowserDomNode;
  frameId: string;
  send: (method: string, params?: object) => Promise<Record<string, unknown>>;
}>;

/** Public APIs only: a temporary unique attribute bridges a Playwright handle to
 * Electron's isolated-world policy check and full CDP style inspection. It is
 * removed from that exact handle in finally; no Playwright internals are read. */
export async function bindBrowserGuard(
  source: Locator,
  frame: Frame,
  options: {
    allowed: BrowserSensitiveActions;
    protect: boolean;
    keyboard?: boolean;
  },
  lookup: BrowserNodeLookup,
) {
  const token = randomUUID();
  const attribute = `data-limea-${token}`;
  const handle = await source.elementHandle();
  if (!handle) throw new BrowserError('browser-element-missing');
  let guard: Awaited<ReturnType<typeof createBrowserInputGuard>> | undefined;
  const dispose = async () => {
    await guard?.dispose();
    await handle
      .evaluate(
        (el: { removeAttribute(name: string): void }, name) => el.removeAttribute(name),
        attribute,
      )
      .catch(() => {});
    await handle.dispose().catch(() => {});
  };
  try {
    await handle.evaluate(
      (el: { setAttribute(name: string, value: string): void }, name) => el.setAttribute(name, ''),
      attribute,
    );
    const { node, frameId, send } = await lookup(attribute);
    const attributes = Object.fromEntries(
      Array.from({ length: (node.attributes?.length ?? 0) / 2 }, (_, i) => [
        node.attributes![i * 2]!,
        node.attributes![i * 2 + 1]!,
      ]),
    );
    if (
      options.protect &&
      isBrowserInputBlocked(Object.values(attributes).join(' '), options.allowed)
    )
      throw new BrowserError('browser-sensitive-input');
    if (options.keyboard)
      guard = await createBrowserInputGuard(send, node.backendNodeId, options.allowed, frameId);
    return {
      locator: frame.locator(`[${attribute}]`),
      handle,
      async prepare() {
        await guard?.prepare(false, false);
      },
      async verify() {
        await guard?.checkEvents();
      },
      identity: {
        tag: node.localName ?? '',
        attributes: Object.fromEntries(
          ['id', 'class', 'role', 'type', 'name', 'aria-label'].flatMap((name) =>
            attributes[name] ? [[name, attributes[name]]] : [],
          ),
        ),
      },
      async styles(section: 'summary' | 'computed' | 'rules' = 'summary') {
        await send('DOM.enable');
        await send('CSS.enable');
        const computed =
          section !== 'rules'
            ? await send('CSS.getComputedStyleForNode', { nodeId: node.nodeId })
            : {};
        const matched =
          section === 'rules'
            ? await send('CSS.getMatchedStylesForNode', { nodeId: node.nodeId })
            : {};
        const box = await send('DOM.getBoxModel', { backendNodeId: node.backendNodeId }).catch(
          () => null,
        );
        return { computed, matched, box };
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
