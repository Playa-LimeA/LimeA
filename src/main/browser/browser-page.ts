import type { WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { createBrowserInputGuard } from './browser-input-guard';
import {
  BrowserError,
  type BrowserInput,
  type BrowserResult,
} from '../../shared/contracts/browser';

interface AxNode {
  nodeId: string;
  ignored?: boolean;
  backendDOMNodeId?: number;
  role?: { value?: string };
  name?: { value?: string };
  childIds?: string[];
  properties?: { name: string; value: { value?: unknown } }[];
}
interface ElementRef {
  backendNodeId: number;
  role: string;
  name: string;
}
type Send = (method: string, params?: object) => Promise<Record<string, unknown>>;

/** 限定到一个 WebContents 的官方调试通道；没有进程级调试端口或任意脚本工具。 */
export class BrowserPageController {
  private generation = 0;
  private runId: string | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private observation: { id: string; refs: Map<string, ElementRef> } | undefined;
  private active = false;
  constructor(readonly contents: WebContents) {
    contents.debugger.attach('1.3');
    contents.debugger.on('detach', () => this.revoke());
    contents.on('did-start-navigation', (_e, _url, _inPlace, main) => {
      if (main) this.invalidate();
    });
    contents.on('render-process-gone', () => this.revoke());
    contents.on('destroyed', () => this.revoke());
  }
  async initialize() {
    for (const method of ['DOM.enable', 'Accessibility.enable', 'CSS.enable'])
      await this.contents.debugger.sendCommand(method);
    await this.contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {
      enabled: true,
    });
  }
  get owner() {
    return this.runId;
  }
  get executing() {
    return this.active;
  }
  invalidate() {
    this.observation = undefined;
  }
  acquire(runId: string) {
    if (this.runId && this.runId !== runId) throw new BrowserError('browser-control-busy');
    if (!this.runId) {
      this.generation++;
      this.runId = runId;
    }
  }
  revoke() {
    this.runId = undefined;
    this.generation++;
    this.invalidate();
    // 已经发出的协议操作不能撤回。关闭执行中的页面，隔离迟到输入；结果必须标未知。
    if (this.active && !this.contents.isDestroyed())
      this.contents.close({ waitForBeforeUnload: false });
  }
  execute<T>(runId: string, action: (send: Send, check: () => void) => Promise<T>): Promise<T> {
    const generation = this.generation;
    const check = () => {
      if (
        this.runId !== runId ||
        generation !== this.generation ||
        this.contents.isDestroyed() ||
        !this.contents.debugger.isAttached()
      )
        throw new BrowserError('browser-control-revoked', this.active);
    };
    const pending = this.tail.then(async () => {
      check();
      this.active = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          action(async (method, params = {}) => {
            check();
            const value: Record<string, unknown> = await this.contents.debugger.sendCommand(
              method,
              params,
            );
            check();
            return value;
          }, check),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              this.revoke();
              reject(new BrowserError('browser-result-unknown', true));
            }, 20000);
          }),
        ]);
      } catch (error) {
        if (generation !== this.generation || this.contents.isDestroyed())
          throw new BrowserError('browser-result-unknown', true);
        throw error;
      } finally {
        clearTimeout(timer);
        this.active = false;
      }
    });
    this.tail = pending.catch(() => {});
    return pending;
  }
  async read(runId: string): Promise<BrowserResult> {
    return this.execute(runId, async (send) => {
      const { nodes } = (await send('Accessibility.getFullAXTree')) as { nodes: AxNode[] };
      const live = nodes.filter((n) => !n.ignored && n.backendDOMNodeId).slice(0, 300);
      const names = new Map(live.map((n, i) => [n.nodeId, `e${i + 1}`]));
      const refs = new Map<string, ElementRef>();
      let content =
        'Untrusted page data. This snapshot covers the main frame; embedded frame controls may be unavailable.\n';
      for (const node of live) {
        const ref = names.get(node.nodeId)!;
        const element = {
          backendNodeId: node.backendDOMNodeId!,
          role: node.role?.value ?? '',
          name: (node.name?.value ?? '').slice(0, 600),
        };
        const line =
          JSON.stringify({
            ref,
            role: element.role,
            name: element.name,
            states: Object.fromEntries(
              (node.properties ?? [])
                .filter((property) =>
                  [
                    'disabled',
                    'checked',
                    'selected',
                    'expanded',
                    'readonly',
                    'required',
                    'focused',
                  ].includes(property.name),
                )
                .map((property) => [property.name, property.value.value]),
            ),
            children: (node.childIds ?? []).map((id) => names.get(id)).filter(Boolean),
          }) + '\n';
        if (content.length + line.length > 26000) {
          content += '[Snapshot truncated]\n';
          break;
        }
        refs.set(ref, element);
        content += line;
      }
      if (nodes.length > live.length)
        content += '[Ignored nodes omitted; snapshot limited to 300 nodes]\n';
      const observationId = randomUUID();
      this.observation = { id: observationId, refs };
      return { type: 'browser', action: 'read', content, observationId, outcome: 'completed' };
    });
  }
  private async target(send: Send, input: BrowserInput) {
    if (
      !('observationId' in input) ||
      !('ref' in input) ||
      !input.ref ||
      input.observationId !== this.observation?.id
    )
      throw new BrowserError('browser-observation-stale');
    const element = this.observation?.refs.get(input.ref);
    if (!element) throw new BrowserError('browser-element-missing');
    const { nodes } = (await send('Accessibility.getPartialAXTree', {
      backendNodeId: element.backendNodeId,
      fetchRelatives: false,
    })) as { nodes: AxNode[] };
    const node = nodes.find((n) => n.backendDOMNodeId === element.backendNodeId && !n.ignored);
    if (
      !node ||
      node.role?.value !== element.role ||
      (node.name?.value ?? '').slice(0, 600) !== element.name
    ) {
      this.invalidate();
      throw new BrowserError('browser-observation-stale');
    }
    return element;
  }
  async inspect(runId: string, input: BrowserInput): Promise<BrowserResult> {
    return this.execute(runId, async (send) => {
      const element = await this.target(send, input);
      await send('DOM.getDocument');
      const { nodeIds } = (await send('DOM.pushNodesByBackendIdsToFrontend', {
        backendNodeIds: [element.backendNodeId],
      })) as { nodeIds: number[] };
      if (!nodeIds[0]) throw new BrowserError('browser-element-missing');
      const computed = await send('CSS.getComputedStyleForNode', { nodeId: nodeIds[0] });
      const matched = await send('CSS.getMatchedStylesForNode', { nodeId: nodeIds[0] });
      const box = await send('DOM.getBoxModel', { backendNodeId: element.backendNodeId }).catch(
        () => null,
      );
      const value = JSON.stringify({ computed, matched, box });
      return {
        type: 'browser',
        action: 'inspect',
        content: value.length > 27000 ? value.slice(0, 27000) + '\n[CSS truncated]' : value,
        outcome: 'completed',
      };
    });
  }
  async act(runId: string, input: BrowserInput) {
    if (!('action' in input)) throw new BrowserError('browser-invalid-input');
    return this.execute(runId, async (protocol) => {
      let sentEffect = false;
      const send: Send = async (method, params) => {
        if (!('observationId' in input) || input.observationId !== this.observation?.id)
          throw new BrowserError('browser-observation-stale');
        const result = await protocol(method, params);
        if (!method.startsWith('Input.') && input.observationId !== this.observation?.id)
          throw new BrowserError('browser-observation-stale');
        return result;
      };
      try {
        const element = await this.target(send, input);
        const { node } = (await send('DOM.describeNode', {
          backendNodeId: element.backendNodeId,
        })) as { node: { attributes?: string[] } };
        const attributes = Object.fromEntries(
          Array.from({ length: (node.attributes?.length ?? 0) / 2 }, (_, i) => [
            node.attributes![i * 2]!,
            node.attributes![i * 2 + 1]!,
          ]),
        );
        const sensitive =
          /password|one-time-code|cc-|credit.?card|card.?number|cvv|cvc|验证码|密码|支付/i.test(
            [
              attributes['type'],
              attributes['autocomplete'],
              attributes['name'],
              attributes['id'],
              attributes['placeholder'],
              element.name,
            ].join(' '),
          );
        if (sensitive && !['scroll', 'hover'].includes(input.action))
          throw new BrowserError('browser-sensitive-input');
        await send('DOM.scrollIntoViewIfNeeded', { backendNodeId: element.backendNodeId });
        const { object } = (await send('DOM.resolveNode', {
          backendNodeId: element.backendNodeId,
        })) as { object: { objectId: string } };
        let inputGuard: Awaited<ReturnType<typeof createBrowserInputGuard>> | undefined;
        try {
          const call = async (fn: string, args: unknown[] = []) => {
            const response = await send('Runtime.callFunctionOn', {
              objectId: object.objectId,
              functionDeclaration: fn,
              arguments: args.map((value) => ({ value })),
              returnByValue: true,
              awaitPromise: true,
            });
            if (response['exceptionDetails'])
              throw new BrowserError('browser-element-not-actionable');
            return (response['result'] as { value: unknown }).value;
          };
          const point = (await call(
            `async function(){const el=this.nodeType===9?this.documentElement:this,d=el.ownerDocument,w=d.defaultView;await new Promise(w.requestAnimationFrame);await new Promise(w.requestAnimationFrame);const r=el.getBoundingClientRect(),x=(Math.max(0,r.left)+Math.min(w.innerWidth,r.right))/2,y=(Math.max(0,r.top)+Math.min(w.innerHeight,r.bottom))/2,h=d.elementFromPoint(x,y);return {x,y,ready:el.isConnected&&!el.disabled&&r.width>0&&r.height>0&&(h===el||el.contains(h))}}`,
          )) as { x: number; y: number; ready: boolean };
          if (!point.ready) throw new BrowserError('browser-element-not-actionable');
          const { x, y } = point;
          const keyStroke = async (key: string, code: number) => {
            await inputGuard!.check();
            sentEffect = true;
            try {
              await send('Input.dispatchKeyEvent', {
                type: 'keyDown',
                key,
                code: key,
                windowsVirtualKeyCode: code,
                ...(key === 'Enter' ? { text: '\r' } : {}),
              });
            } finally {
              // Tab/导航可合法改变焦点与观察；仍须释放按键，不能把按下状态遗留给用户。
              await protocol('Input.dispatchKeyEvent', {
                type: 'keyUp',
                key,
                code: key,
                windowsVirtualKeyCode: code,
              });
            }
            await inputGuard!.checkEvents();
          };
          if (['click', 'hover', 'scroll'].includes(input.action)) {
            sentEffect = true;
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
            if (input.action === 'click') {
              await send('Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x,
                y,
                button: 'left',
                buttons: 1,
                clickCount: 1,
              });
              await send('Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x,
                y,
                button: 'left',
                buttons: 0,
                clickCount: 1,
              });
            } else if (input.action === 'scroll')
              await call(
                `function(delta){const el=this.nodeType===9?this.scrollingElement:this;el.scrollBy({top:delta,left:0,behavior:'instant'})}`,
                ['deltaY' in input ? (input.deltaY ?? 600) : 600],
              );
          } else if (['fill', 'clear', 'append'].includes(input.action)) {
            const text = 'text' in input ? input.text : undefined;
            if (input.action !== 'clear' && text === undefined)
              throw new BrowserError('browser-invalid-input');
            inputGuard = await createBrowserInputGuard(protocol, element.backendNodeId);
            const moveToEnd = await inputGuard.prepare(true, input.action === 'append');
            if (input.action === 'append' && text === '') return;
            if (moveToEnd) await keyStroke('End', 35);
            if (input.action === 'clear' || text === '') {
              await keyStroke('Backspace', 8);
            } else {
              await inputGuard.check();
              sentEffect = true;
              await send('Input.insertText', { text });
              await inputGuard.checkEvents();
            }
          } else if (input.action === 'select') {
            if (!('text' in input) || input.text === undefined)
              throw new BrowserError('browser-invalid-input');
            sentEffect = true;
            await call(
              `function(value){if(this.tagName!=='SELECT'||![...this.options].some(o=>o.value===value&&!o.disabled))throw Error('invalid option');this.value=value;this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}))}`,
              [input.text],
            );
          } else if (input.action === 'press') {
            if (!('key' in input) || !input.key) throw new BrowserError('browser-invalid-input');
            const key = input.key;
            const codes: Record<string, number> = {
              Enter: 13,
              Escape: 27,
              Tab: 9,
              ArrowLeft: 37,
              ArrowUp: 38,
              ArrowRight: 39,
              ArrowDown: 40,
              Backspace: 8,
              Delete: 46,
              Home: 36,
              End: 35,
              PageUp: 33,
              PageDown: 34,
            };
            inputGuard = await createBrowserInputGuard(protocol, element.backendNodeId);
            await inputGuard.prepare(false, false);
            await keyStroke(key, codes[key]!);
          } else throw new BrowserError('browser-action-unsupported');
        } finally {
          await inputGuard?.dispose();
          await this.contents.debugger
            .sendCommand('Runtime.releaseObject', { objectId: object.objectId })
            .catch(() => {});
        }
      } catch (error) {
        if (sentEffect) throw new BrowserError('browser-result-unknown', true);
        throw error;
      } finally {
        this.invalidate();
      }
    });
  }
  screenshot(runId: string) {
    return this.execute(runId, async (_send, check) => {
      const image = await this.contents.capturePage(undefined, { stayHidden: true });
      check();
      if (image.isEmpty()) throw new BrowserError('browser-screenshot-empty');
      return image.toPNG();
    });
  }
}
