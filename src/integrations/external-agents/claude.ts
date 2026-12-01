import { randomUUID } from 'node:crypto';
import { externalAgentStream } from './agent-stream.ts';
import { record, type AgentProtocolResult, type AgentProtocolTurn } from './protocol-types.ts';

export async function runClaude(
  turn: AgentProtocolTurn,
  sessionId: string,
): Promise<AgentProtocolResult> {
  const stream = externalAgentStream(turn.output);
  const reader = stream.readable.getReader();
  const writer = stream.writable.getWriter();
  const write = (message: Record<string, unknown>) =>
    writer.write(message as Parameters<typeof writer.write>[0]);
  let initialized = false;
  let streamed = false;
  const tools = new Map<string, string>();
  const cancel = () =>
    void write({
      type: 'control_request',
      request_id: randomUUID(),
      request: { subtype: 'interrupt' },
    }).catch(() => undefined);
  try {
    await turn.session(sessionId, turn.accountId);
    turn.signal.throwIfAborted();
    turn.signal.addEventListener('abort', cancel, { once: true });
    await write({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: turn.content }] },
      parent_tool_use_id: null,
      session_id: sessionId,
    });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error('external-agent-protocol-closed');
      const message = record(value);
      if (!message) continue;
      if (message.type === 'system' && message.subtype === 'init') {
        if (message.session_id !== sessionId) throw new Error('external-agent-session-changed');
        initialized = true;
      }
      if (message.type === 'result') {
        if (message.session_id !== sessionId || !initialized) return 'failed';
        if (!streamed && typeof message.result === 'string' && message.is_error === false)
          turn.text(message.result);
        return message.subtype === 'success' && message.is_error === false ? 'completed' : 'failed';
      }
      if (
        initialized &&
        message.session_id === sessionId &&
        (message.type === 'assistant' || message.type === 'user')
      ) {
        const parts = record(message.message)?.content;
        if (Array.isArray(parts)) {
          for (const part of parts) {
            const tool = record(part);
            if (
              tool?.type === 'tool_use' &&
              typeof tool.id === 'string' &&
              typeof tool.name === 'string' &&
              tools.size < 64
            ) {
              tools.set(tool.id, tool.name);
              turn.activity?.(tool.id, tool.name, 'started');
            } else if (tool?.type === 'tool_result' && typeof tool.tool_use_id === 'string') {
              const name = tools.get(tool.tool_use_id);
              if (name)
                turn.activity?.(
                  tool.tool_use_id,
                  name,
                  tool.is_error === true ? 'failed' : 'completed',
                );
            }
          }
        }
      }
      if (initialized && message.type === 'stream_event' && message.session_id === sessionId) {
        const event = record(message.event);
        const delta = record(event?.delta);
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          streamed = true;
          turn.text(delta.text);
        }
        if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string')
          turn.reasoning(delta.thinking);
      }
    }
  } finally {
    turn.signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => undefined);
    writer.releaseLock();
  }
}
