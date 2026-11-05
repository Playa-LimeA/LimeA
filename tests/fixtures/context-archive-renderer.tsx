import { createRoot } from 'react-dom/client';
import { createElement, useState } from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { ContextArchiveRenderer } from '../../src/ui/default/features/chat/tools/renderers/context-archive';
import { zhCN } from '../../src/shared/i18n/locales/zh-CN';
import type { ToolResult } from '../../src/shared/contracts/tools/tool';

const i18n = createInstance();
await i18n.init({ lng: 'zh-CN', resources: { 'zh-CN': { shell: zhCN } }, defaultNS: 'shell' });
const pending = new Map<string, (result: ToolResult) => void>();
const getToolResult = ({ sessionId, executionId }: { sessionId: string; executionId: string }) =>
  new Promise<ToolResult>((resolve) => pending.set(`${sessionId}/${executionId}`, resolve));
const probe = {
  show: (_sessionId: string) => {},
  pending: () => [...pending.keys()],
  resolve(sessionId: string, content: string) {
    const key = `${sessionId}/execution_${sessionId}`;
    const resolve = pending.get(key);
    if (!resolve) throw new Error(`missing pending result ${key}`);
    pending.delete(key);
    resolve({ type: 'context-archive', action: 'read', summary: '已保存的详情', content });
  },
};
(window as unknown as { archiveRendererProbe: typeof probe }).archiveRendererProbe = probe;
const preferences = new Map([
  ['execution_A', true],
  ['execution_B', true],
]);

function Probe() {
  const [sessionId, setSessionId] = useState('A');
  probe.show = setSessionId;
  const executionId = `execution_${sessionId}`;
  return createElement(
    I18nextProvider,
    { i18n },
    createElement(ContextArchiveRenderer, {
      sessionId,
      partId: 'shared-row',
      preferences,
      getToolResult,
      view: {
        executionId,
        stepId: 'step',
        callId: 'call',
        name: 'ContextArchive',
        status: 'succeeded',
        inputText: '{}',
        input: {
          action: 'read',
          target: 'page',
          id: `page_${sessionId}`,
          start: 0,
          maxBytes: 4096,
        },
        result: { type: 'context-archive', action: 'read', summary: `会话 ${sessionId} 的回查` },
        startedAt: 1,
        finishedAt: 2,
      },
    }),
  );
}

createRoot(document.getElementById('root')!).render(createElement(Probe));
