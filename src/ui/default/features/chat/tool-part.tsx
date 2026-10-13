import { Suspense } from 'react';
import type { ChatApi, ChatMessagePart } from '../../../../shared/contracts/chat';
import { resolveToolRenderer } from './tools/registry';
import { FallbackRenderer } from './tools/renderers/fallback';

/** 展示分发不改变公开契约，也不授予工具执行能力。 */
export function ToolPart({
  part,
  sessionId,
  getToolResult,
  preferences,
}: {
  part: ChatMessagePart;
  sessionId: string;
  getToolResult: ChatApi['getToolResult'];
  preferences: Map<string, boolean>;
}) {
  if (!part.tool) return null;
  const Renderer = resolveToolRenderer(part.tool.name);
  const props = { partId: part.partId, view: part.tool, sessionId, getToolResult, preferences };
  return (
    <Suspense fallback={<FallbackRenderer {...props} />}>
      <Renderer {...props} />
    </Suspense>
  );
}
