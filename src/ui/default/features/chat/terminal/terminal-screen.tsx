// Adapted from DeepSeek Harness terminal.tsx, MIT. See NOTICE and LICENSES/DeepSeek-Harness-LICENSE.txt.
import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { TerminalApi, UserTerminal } from '../../../../../shared/contracts/terminal';
import { TerminalTheme } from './terminal-theme';
import '@xterm/xterm/css/xterm.css';

export function TerminalScreen({
  services,
  terminal: record,
  active,
  label,
  onError,
}: {
  services: TerminalApi;
  terminal: UserTerminal;
  active: boolean;
  label: string;
  onError: () => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const current = useRef({ active, onError, label });
  current.current = { active, onError, label };
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    const node = element.current!;
    const term = new Terminal({
      minimumContrastRatio: 4.5,
      cursorBlink: !matchMedia('(prefers-reduced-motion: reduce)').matches,
      fontSize: 13,
      fontFamily: 'Consolas, ui-monospace, monospace',
      scrollback: 500,
      disableStdin: true,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(node);
    const palette = new TerminalTheme(term);
    const paint = () => {
      const style = getComputedStyle(node);
      palette.update(style.backgroundColor, style.color);
    };
    paint();
    const themeObserver = new MutationObserver(paint);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-scrapbook'],
    });
    term.textarea?.setAttribute('aria-label', current.current.label);
    let live = true;
    let cursor: number | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let running = false;
    let inputFailed = false;
    let reading = false;
    let lastSize = '';
    let writes = Promise.resolve();
    let queuedBytes = 0;
    const target = { sessionId: record.sessionId, terminalId: record.terminalId };
    const send = (action: 'write' | 'resize', data?: string, cols?: number, rows?: number) => {
      if (!live || !running) return;
      if (action === 'write') queuedBytes += data!.length;
      writes = writes
        .then(async () => {
          if (!live || !running) return;
          await services.terminalRequest(
            action === 'write'
              ? { action, ...target, data: data! }
              : { action, ...target, cols: cols!, rows: rows! },
          );
        })
        .catch(() => {
          if (live) {
            inputFailed = true;
            running = false;
            term.options.disableStdin = true;
            current.current.onError();
          }
        })
        .finally(() => {
          if (action === 'write') queuedBytes -= data!.length;
        });
    };
    const measure = () => {
      if (!current.current.active || !running || !node.clientWidth || !node.clientHeight) return;
      const size = fit.proposeDimensions();
      if (!size) return;
      const cols = Math.max(2, Math.min(240, size.cols));
      const rows = Math.max(1, Math.min(100, size.rows));
      const key = `${cols}:${rows}`;
      if (key === lastSize) return;
      lastSize = key;
      term.resize(cols, rows);
      send('resize', undefined, cols, rows);
    };
    const input = term.onData((data) => {
      // Reject an oversized paste as a whole, rather than executing a partial prefix.
      if (queuedBytes + data.length > 65536) {
        current.current.onError();
        return;
      }
      // Keep Unicode and bracketed paste sequences intact; never replay failed input.
      send('write', data);
    });
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    const poll = async () => {
      if (!live || reading) return;
      clearTimeout(timer);
      if (!current.current.active) {
        timer = setTimeout(() => void poll(), 250);
        return;
      }
      reading = true;
      try {
        const value = await services.terminalRequest({
          action: 'read',
          ...target,
          ...(cursor === undefined ? {} : { cursor }),
        });
        if (!live) return;
        running = value.terminal?.status === 'running' && !inputFailed;
        term.options.disableStdin = !running;
        const output = value.output;
        if (output) {
          if (output.reset) {
            term.reset();
            term.resize(value.terminal!.cols, value.terminal!.rows);
            lastSize = '';
          }
          await new Promise<void>((resolve) => term.write(output.data, resolve));
          cursor = output.cursor;
        }
        if (live) measure();
      } catch {
        if (live) {
          running = false;
          term.options.disableStdin = true;
          current.current.onError();
        }
      } finally {
        reading = false;
        if (live) timer = setTimeout(() => void poll(), running ? 80 : 1000);
      }
    };
    refresh.current = () => {
      measure();
      if (current.current.active) {
        term.focus();
        void poll();
      }
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
      observer.disconnect();
      themeObserver.disconnect();
      input.dispose();
      palette.dispose();
      term.dispose();
      refresh.current = () => {};
    };
  }, [services, record.terminalId, record.sessionId]);
  useEffect(() => {
    refresh.current();
  }, [active]);
  return (
    <div className="user-terminal-screen">
      <div ref={element} className="user-terminal-host" />
    </div>
  );
}
