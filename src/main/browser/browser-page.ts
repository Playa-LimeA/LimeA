import type { WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { chromium, type Page, type Frame, type Locator, type ElementHandle } from 'playwright-core';
import {
  createBrowserPlaywrightTransport,
  type BrowserViewport,
} from './browser-playwright-transport';
import { bindBrowserGuard } from './browser-playwright-guard';
import { formatBrowserInspection } from './browser-inspection';
import { formatBrowserReading, type ReadingSnapshot, type ReadingNode } from './browser-reading';
import { BrowserReadingCache, type RetainedReading } from './browser-reading-cache';
import { isBrowserInputBlocked } from './browser-input-guard';
import {
  BrowserError,
  browserOrigin,
  DEFAULT_BROWSER_SENSITIVE_ACTIONS,
  browserToolSchemas,
  type BrowserInput,
  type BrowserResult,
} from '../../shared/contracts/browser';

type Send = (method: string, params?: object) => Promise<Record<string, unknown>>;
type Guard = Awaited<ReturnType<typeof bindBrowserGuard>>;
interface ElementRef {
  ref: string;
  role: string;
  name: string;
  frame: Frame;
  document?: boolean;
}
interface SnapshotNode {
  role: string;
  name?: string;
  text?: string;
  ref?: string;
  children?: (SnapshotNode | string)[];
  disabled?: boolean;
  checked?: boolean | 'mixed';
  selected?: boolean;
  expanded?: boolean;
  active?: boolean;
  invalid?: boolean | string;
  level?: number;
  pressed?: boolean | 'mixed';
  cursor?: string;
  url?: string;
}

/** One host-owned page. Playwright owns DOM locating, actionability and input. */
export class BrowserPageController {
  private generation = 0;
  private runId: string | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private observation:
    | {
        id: string;
        refs: Map<string, ElementRef>;
        allRefs: Map<string, ElementRef>;
        reading: ReadingSnapshot;
        viewport: BrowserViewport | undefined;
      }
    | undefined;
  private observationRevision = 0;
  private readonly readings = new BrowserReadingCache();
  private active = false;
  private page!: Page;
  private readonly connection;
  private readonly webview: boolean;
  private origins = new Set<string>();
  private full = false;
  private readonly frames = new Map<string, Frame>();
  private pointer = false;
  private pointerTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(readonly contents: WebContents) {
    this.webview = contents.getType() === 'webview';
    this.connection = createBrowserPlaywrightTransport(contents, () => this.invalidate());
    contents.debugger.on('detach', () => this.revoke());
    contents.on('did-start-navigation', () => this.invalidate());
    contents.on('render-process-gone', () => this.revoke());
    contents.on('destroyed', () => this.revoke());
  }
  async initialize() {
    await this.connection.focus();
    const browser = await chromium.connectOverCDP(this.connection.transport, {
      noDefaults: true,
      timeout: 12000,
    });
    this.page = browser.contexts()[0]!.pages()[0]!;
    if (!this.page) throw new BrowserError('browser-page-unavailable');
    this.page.setDefaultTimeout(8000);
    this.page.on('framenavigated', () => this.invalidate());
    this.page.on('framedetached', (frame) => {
      this.invalidate();
      for (const [id, value] of this.frames) if (value === frame) this.frames.delete(id);
    });
  }
  get owner() {
    return this.runId;
  }
  get executing() {
    return this.active;
  }
  invalidate() {
    this.observationRevision++;
    this.observation = undefined;
    this.readings.clear();
  }
  private async checkViewport(expected: BrowserViewport, check: () => void) {
    check();
    const actual = await this.connection.readViewport().catch((error: unknown) => {
      this.invalidate();
      throw error;
    });
    check();
    if (actual.revision !== expected.revision || actual.dimensions !== expected.dimensions) {
      this.invalidate();
      throw new BrowserError('browser-observation-stale');
    }
  }
  authorize(origins: string[], full: boolean) {
    this.origins = new Set(origins);
    this.full = full;
    if (
      this.readings.values().some((reading) =>
        reading.reading.frames.some((entry) => {
          const frame = this.frames.get(entry.frameId);
          return entry.authorized && (!frame || frame.isDetached() || !this.allowed(frame));
        }),
      )
    )
      this.invalidate();
  }
  acquire(runId: string) {
    if (this.runId && this.runId !== runId) throw new BrowserError('browser-control-busy');
    if (!this.runId) {
      this.generation++;
      this.runId = runId;
    }
  }
  private async releasePointer(force = false) {
    clearTimeout(this.pointerTimer);
    this.pointerTimer = undefined;
    if (this.pointer || force) {
      this.pointer = false;
      await this.page?.mouse.up().catch(() => {});
    }
  }
  revoke() {
    this.runId = undefined;
    this.generation++;
    this.invalidate();
    void this.releasePointer();
    // Fence already-issued input before returning control to another owner.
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
        const result = await Promise.race([
          action(async (method, params = {}) => {
            check();
            const result: Record<string, unknown> = await this.contents.debugger.sendCommand(
              method,
              params,
            );
            check();
            return result;
          }, check),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              this.revoke();
              reject(new BrowserError('browser-result-unknown', true));
            }, 20000);
          }),
        ]);
        check();
        return result;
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
  private frameId(frame: Frame) {
    for (const [id, value] of this.frames) if (value === frame) return id;
    const id = randomUUID();
    this.frames.set(id, frame);
    return id;
  }
  private origin(frame: Frame): string {
    const url = frame.url();
    if ((!url || url === 'about:blank' || url === 'about:srcdoc') && frame.parentFrame())
      return this.origin(frame.parentFrame()!);
    return browserOrigin(url || 'about:blank');
  }
  private allowed(frame: Frame) {
    try {
      const origin = this.origin(frame);
      return origin === 'about:blank' || this.full || this.origins.has(origin);
    } catch {
      return false;
    }
  }
  actionOrigins(input: BrowserInput): string[] {
    const frames = new Set<Frame>();
    if ('frameId' in input && input.frameId) {
      const frame = this.frames.get(input.frameId);
      if (!frame || frame.isDetached()) throw new BrowserError('browser-frame-unavailable');
      frames.add(frame);
    }
    for (const ref of [
      'ref' in input ? input.ref : undefined,
      'toRef' in input ? input.toRef : undefined,
    ])
      if (ref) frames.add(this.readingReference(input, ref));
    return [
      ...new Set(
        [...frames].map((frame) => this.origin(frame)).filter((origin) => origin !== 'about:blank'),
      ),
    ];
  }
  async read(runId: string, input?: BrowserInput): Promise<BrowserResult> {
    return this.execute(runId, async (_send, check) => {
      const query = browserToolSchemas.BrowserRead.parse(input ?? { pageId: 'internal' });
      const selected = query.frameId ? this.frames.get(query.frameId) : undefined;
      if (query.frameId && (!selected || selected.isDetached()))
        throw new BrowserError('browser-frame-unavailable');
      if (selected && !this.allowed(selected))
        throw new BrowserError('browser-origin-approval-required');
      if (query.observationId) {
        if (this.observation?.viewport) await this.checkViewport(this.observation.viewport, check);
        const retained = this.readings.get(query.observationId);
        if (!retained) throw new BrowserError('browser-observation-stale');
        if (query.ref) {
          const frame = this.readingReference(query, query.ref);
          if (selected && selected !== frame) throw new BrowserError('browser-frame-mismatch');
        }
        return this.readResult(query, retained);
      }
      // A fresh capture replaces live refs, but preserves bounded read data.
      // Failure must not leave old refs actionable after Playwright remapped them.
      this.observation = undefined;
      this.observationRevision++;
      const revision = this.observationRevision;
      const viewport = this.webview ? await this.connection.readViewport() : undefined;
      const snapshot = (await this.page.ariaSnapshotJSON({
        mode: 'ai',
        depth: 40,
        timeout: 8000,
      })) as SnapshotNode[];
      const nodes: ReadingNode[] = [];
      const limitations = new Set<string>();
      const refs = new Map<string, ElementRef>();
      const framePrefixes = new Map<string, Frame>();
      const frames = this.page.frames().slice(0, 32);
      if (this.page.frames().length > frames.length) limitations.add('frame-limit:32');
      for (const frame of frames) {
        const frameId = this.frameId(frame),
          ref = `document:${frameId}`;
        const name = frame === this.page.mainFrame() ? this.contents.getTitle() : frame.url();
        if (name.length > 600 || frame.url().length > 8192)
          limitations.add(`document-metadata-truncated:${frameId}`);
        const authorized = this.allowed(frame);
        if (authorized) refs.set(ref, { ref, role: 'document', name, frame, document: true });
        nodes.push({
          id: ref,
          ref: authorized ? ref : undefined,
          role: 'document',
          name: name.slice(0, 600),
          url: frame.url().slice(0, 8192),
          frameId,
          states: { authorized },
        });
      }
      let visited = 0,
        characters = 0;
      const walk = async (
        node: SnapshotNode,
        inherited: Frame | undefined,
        parent?: ReadingNode,
        depth = 0,
      ): Promise<void> => {
        if (visited++ >= 10000 || nodes.length >= 5000 || characters >= 250000) {
          limitations.add('capture-limit:5000-nodes/250000-characters/10000-visited-nodes');
          return;
        }
        if (depth >= 39) limitations.add('snapshot-depth-limit:40');
        let frame = inherited;
        let childFrame: Frame | undefined;
        if (node.ref) {
          const prefix = /^f\d+/.exec(node.ref)?.[0] ?? '';
          frame = framePrefixes.get(prefix);
          if (!frame || node.role.toLowerCase() === 'iframe') {
            const handle = await this.page.getByRef(node.ref).elementHandle();
            try {
              frame = (await handle?.ownerFrame()) ?? undefined;
              if (node.role.toLowerCase() === 'iframe')
                childFrame = (await handle?.contentFrame()) ?? undefined;
            } finally {
              await handle?.dispose();
            }
            if (frame) framePrefixes.set(prefix, frame);
          }
        }
        if (!frame) {
          limitations.add('unresolved-frame-omitted');
          return;
        }
        const inputValue = ['textbox', 'searchbox', 'spinbutton'].includes(node.role);
        let entry: ReadingNode | undefined;
        if (frames.includes(frame) && this.allowed(frame)) {
          const frameId = this.frameId(frame);
          const field = (value?: string) => {
            if (!value) return undefined;
            const remaining = Math.max(0, 250000 - characters);
            let end = Math.min(value.length, remaining);
            if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1] ?? '')) end--;
            if (end < value.length) limitations.add('capture-character-limit:250000');
            characters += end;
            return value.slice(0, end);
          };
          const states = Object.fromEntries(
            Object.entries({
              disabled: node.disabled,
              checked: node.checked,
              selected: node.selected,
              expanded: node.expanded,
              focused: node.active,
              invalid: node.invalid,
              level: node.level,
              pressed: node.pressed,
            }).filter(([, value]) => value !== undefined),
          ) as ReadingNode['states'];
          entry = {
            id: `n${nodes.length}`,
            parentId: parent?.frameId === frameId ? parent.id : `document:${frameId}`,
            frameId,
            ref: node.ref,
            role: node.role,
            name: field(node.name),
            text: !inputValue && node.text !== node.name ? field(node.text) : undefined,
            url: field(node.url),
            states: Object.keys(states!).length ? states : undefined,
            clickable: node.cursor === 'pointer',
          };
          nodes.push(entry);
          if (node.ref)
            refs.set(node.ref, { ref: node.ref, role: node.role, name: node.name ?? '', frame });
        }
        if (inputValue) return;
        const inheritedChild = node.role.toLowerCase() === 'iframe' ? childFrame : frame;
        for (const child of node.children ?? []) {
          if (visited >= 10000 || nodes.length >= 5000 || characters >= 250000) {
            limitations.add('capture-limit:5000-nodes/250000-characters/10000-visited-nodes');
            break;
          }
          await walk(
            typeof child === 'string' ? { role: 'text', text: child } : child,
            inheritedChild,
            entry,
            depth + 1,
          );
        }
      };
      for (const node of snapshot) await walk(node, this.page.mainFrame());
      if (viewport) await this.checkViewport(viewport, check);
      check();
      if (revision !== this.observationRevision)
        throw new BrowserError('browser-observation-stale');
      const observation = {
        id: randomUUID(),
        refs: new Map(),
        allRefs: refs,
        viewport,
        reading: {
          nodes,
          limitations: [...limitations],
          frames: frames.map((frame) => ({
            frameId: this.frameId(frame),
            url: frame.url(),
            authorized: this.allowed(frame),
          })),
        },
      };
      const retained = this.readings.put(observation.id, observation.reading);
      if (!retained) throw new BrowserError('browser-reading-cache-limit');
      this.observation = observation;
      return this.readResult(query, retained);
    });
  }
  private readResult(
    query: Parameters<typeof formatBrowserReading>[1],
    retained: RetainedReading,
  ): BrowserResult {
    const observation = this.observation?.id === retained.id ? this.observation : undefined;
    const result = formatBrowserReading(retained.reading, query, {
      current: Boolean(observation),
      canAct: Boolean(observation),
      capturedAt: retained.capturedAt,
      expiresAt: retained.expiresAt,
    });
    for (const ref of result.refs) {
      retained.refs.add(ref);
      const element = observation?.allRefs.get(ref);
      if (element) observation!.refs.set(ref, element);
    }
    return {
      type: 'browser',
      action: 'read',
      content: result.content,
      observationId: retained.id,
      outcome: 'completed',
    };
  }
  async containsText(runId: string, value: string) {
    await this.read(runId);
    return (
      this.observation?.reading.nodes.some(
        (node) => node.name?.includes(value) || node.text?.includes(value),
      ) ?? false
    );
  }
  private reference(input: BrowserInput, ref?: string) {
    if (
      'observationId' in input &&
      input.observationId &&
      this.readings.get(input.observationId) &&
      input.observationId !== this.observation?.id
    )
      throw new BrowserError('browser-observation-read-only');
    if (!('observationId' in input) || input.observationId !== this.observation?.id || !ref)
      throw new BrowserError('browser-observation-stale');
    if (!this.readings.get(input.observationId!))
      throw new BrowserError('browser-observation-stale');
    const element = this.observation?.refs.get(ref);
    if (!element || element.frame.isDetached()) throw new BrowserError('browser-element-missing');
    return element;
  }
  private readingReference(input: BrowserInput, ref: string): Frame {
    const retained =
      'observationId' in input && input.observationId
        ? this.readings.get(input.observationId)
        : undefined;
    if (!retained) throw new BrowserError('browser-observation-stale');
    if (!retained.refs.has(ref)) throw new BrowserError('browser-element-missing');
    const node = retained.reading.nodes.find((node) => node.ref === ref);
    const frame = node && this.frames.get(node.frameId);
    if (!frame || frame.isDetached()) throw new BrowserError('browser-frame-unavailable');
    return frame;
  }
  private async bind(element: ElementRef, options: Parameters<typeof bindBrowserGuard>[2]) {
    if (!this.allowed(element.frame)) throw new BrowserError('browser-origin-approval-required');
    if (options.protect && isBrowserInputBlocked(element.name, options.allowed))
      throw new BrowserError('browser-sensitive-input');
    return bindBrowserGuard(
      element.document ? element.frame.locator('html') : this.page.getByRef(element.ref),
      element.frame,
      options,
      this.connection.lookup,
    );
  }
  private async verifyIdentity(element: ElementRef, guard: Guard) {
    if (element.document) return;
    // Public snapshot calls replace ref maps; retain every target before checking.
    const current = (
      (await guard.locator.ariaSnapshotJSON({ mode: 'ai', timeout: 8000 })) as SnapshotNode[]
    )[0];
    if (current?.role !== element.role || (current.name ?? '') !== element.name)
      throw new BrowserError('browser-observation-stale');
  }
  async inspect(runId: string, input: BrowserInput): Promise<BrowserResult> {
    return this.execute(runId, async (_send, check) => {
      const element = this.reference(input, 'ref' in input ? input.ref : undefined);
      const viewport = this.observation?.viewport;
      if (viewport) await this.checkViewport(viewport, check);
      const guard = await this.bind(element, {
        allowed: DEFAULT_BROWSER_SENSITIVE_ACTIONS,
        protect: false,
      });
      try {
        await this.verifyIdentity(element, guard);
        const query = browserToolSchemas.BrowserInspect.parse(input);
        const styles = await guard.styles(query.section);
        if (viewport) await this.checkViewport(viewport, check);
        const content = formatBrowserInspection(
          styles,
          { ...guard.identity, ref: element.ref, role: element.role, name: element.name },
          query,
        );
        return {
          type: 'browser',
          action: 'inspect',
          content,
          outcome: 'completed',
        };
      } finally {
        await guard.dispose();
        this.invalidate();
      }
    });
  }
  private async point(locator: Locator | ElementHandle, position?: { x: number; y: number }) {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box || !box.width || !box.height) throw new BrowserError('browser-element-not-actionable');
    const offset = position ?? { x: box.width / 2, y: box.height / 2 };
    if (offset.x > box.width || offset.y > box.height)
      throw new BrowserError('browser-position-outside-element');
    return { x: box.x + offset.x, y: box.y + offset.y };
  }
  async act(runId: string, input: BrowserInput, allowed = DEFAULT_BROWSER_SENSITIVE_ACTIONS) {
    if ('action' in input && input.action === 'mouse_up')
      return this.execute(runId, async () => {
        await this.releasePointer(true);
        this.invalidate();
      });
    if (!('action' in input) || !('observationId' in input))
      throw new BrowserError('browser-invalid-input');
    return this.execute(runId, async (_send, check) => {
      const element = this.reference(input, input.ref);
      const viewport = this.observation?.viewport;
      let effect = false;
      let stale = false;
      const guards: Guard[] = [];
      const beforeEffect = viewport
        ? async () => {
            try {
              await this.checkViewport(viewport, check);
              if (this.observation?.id !== input.observationId)
                throw new BrowserError('browser-observation-stale');
            } catch (error) {
              if (error instanceof BrowserError && error.code === 'browser-observation-stale')
                stale = true;
              throw error;
            }
          }
        : undefined;
      this.connection.setEffects(() => {
        check();
        if (viewport && this.observation?.id !== input.observationId) {
          stale = true;
          throw new BrowserError('browser-observation-stale');
        }
        effect = true;
      }, beforeEffect);
      try {
        if (beforeEffect) await beforeEffect();
        const keyboard = ['fill', 'append', 'clear', 'press'].includes(input.action);
        const guard = await this.bind(element, {
          allowed,
          protect: !['scroll', 'hover'].includes(input.action),
          keyboard,
        });
        guards.push(guard);
        const destination = input.toRef ? this.reference(input, input.toRef) : element;
        const target =
          input.toRef && input.toRef !== input.ref
            ? await this.bind(destination, { allowed, protect: true })
            : guard;
        if (target !== guard) guards.push(target);
        await this.verifyIdentity(element, guard);
        if (target !== guard) await this.verifyIdentity(destination, target);
        if (beforeEffect) await beforeEffect();
        if (keyboard) await guard.prepare();
        if (keyboard && beforeEffect) await beforeEffect();
        check();
        const locator = guard.handle;
        const options = { timeout: 8000 };
        if (input.action === 'click')
          await locator.click({
            ...options,
            ...(input.position ? { position: input.position } : {}),
          });
        else if (input.action === 'hover') await locator.hover(options);
        else if (input.action === 'fill' || input.action === 'clear') {
          if (input.action === 'fill' && input.text === undefined)
            throw new BrowserError('browser-invalid-input');
          // Some input types are updated by Playwright in the page instead of
          // an Input.* command. Treat an interrupted attempt as uncertain too.
          effect = true;
          await locator.fill(input.action === 'clear' ? '' : input.text!, options);
        } else if (input.action === 'append') {
          if (input.text === undefined) throw new BrowserError('browser-invalid-input');
          if (input.text) {
            await locator.press('End', options);
            await this.page.keyboard.insertText(input.text);
          }
        } else if (input.action === 'press') {
          if (!input.key) throw new BrowserError('browser-invalid-input');
          await locator.press(input.key, options);
        } else if (input.action === 'select') {
          if (input.text === undefined) throw new BrowserError('browser-invalid-input');
          effect = true;
          await locator.selectOption(input.text, options);
        } else if (input.action === 'scroll') {
          effect = true;
          await locator.evaluate(
            (el: { scrollBy(options: object): void }, delta) =>
              el.scrollBy({ top: delta, left: 0, behavior: 'instant' }),
            input.deltaY ?? 600,
          );
        } else if (input.action === 'drag') {
          if (!input.toRef && !input.toPosition)
            throw new BrowserError('browser-drag-target-required');
          await guard.locator.dragTo(target.locator, {
            ...options,
            ...(input.position ? { sourcePosition: input.position } : {}),
            ...(input.toPosition ? { targetPosition: input.toPosition } : {}),
          });
        } else if (input.action === 'mouse_down' || input.action === 'mouse_move') {
          if (input.action === 'mouse_down')
            await locator.click({
              ...options,
              trial: true,
              ...(input.position ? { position: input.position } : {}),
            });
          const point = await this.point(locator, input.position);
          await this.page.mouse.move(point.x, point.y, { steps: 8 });
          if (input.action === 'mouse_down') {
            this.pointer = true;
            await this.page.mouse.down();
          }
          if (this.pointer) {
            clearTimeout(this.pointerTimer);
            const expire = () => {
              if (this.pointerTimer !== timer) return;
              const released = this.releasePointer();
              this.invalidate();
              return released;
            };
            const timer = setTimeout(() => {
              // Avoid running cleanup through an unrelated action's viewport check.
              if (this.webview) this.tail = this.tail.then(expire).catch(() => {});
              else void expire();
            }, 15000);
            this.pointerTimer = timer;
          }
        } else throw new BrowserError('browser-action-unsupported');
        await guard.verify();
        if (viewport) await this.checkViewport(viewport, check);
        check();
      } catch (error) {
        if (viewport) this.connection.setEffects();
        await this.releasePointer(effect);
        if (effect) throw new BrowserError('browser-result-unknown', true);
        if (stale) throw new BrowserError('browser-observation-stale');
        throw error;
      } finally {
        this.connection.setEffects();
        for (const guard of guards) await guard.dispose();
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
