import { client, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';
import type { ExternalAgentId } from '../../shared/contracts/external-agents.ts';
import { agentWireTimeoutMs, externalAgentStream } from './agent-stream.ts';
import { readId, type AgentProtocolResult, type AgentProtocolTurn } from './protocol-types.ts';

const explicitResume = new Set<ExternalAgentId>(['deepseek', 'antigravity']);

export async function runAcp(
  engine: ExternalAgentId,
  turn: AgentProtocolTurn,
): Promise<AgentProtocolResult> {
  let sessionId = '';
  let active = false;
  const toolTitles = new Map<string, string>();
  const acp = client()
    .onNotification('session/update', ({ params: { sessionId: target, update } }) => {
      if (!active || target !== sessionId) return;
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        const title = update.title ?? toolTitles.get(update.toolCallId);
        if (title && (toolTitles.size < 64 || toolTitles.has(update.toolCallId))) {
          toolTitles.set(update.toolCallId, title);
          turn.activity?.(
            update.toolCallId,
            title,
            update.status === 'completed' || update.status === 'failed' ? update.status : 'started',
          );
        }
      }
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text')
        turn.text(update.content.text);
      if (update.sessionUpdate === 'agent_thought_chunk' && update.content.type === 'text')
        turn.reasoning(update.content.text);
    })
    .onRequest(
      'session/request_permission',
      async ({ requestId, signal, params: { sessionId: target, toolCall, options } }) => {
        const cancelled = { outcome: { outcome: 'cancelled' as const } };
        if (!active || target !== sessionId || turn.signal.aborted) return cancelled;
        const once = options.find((option) => option.kind === 'allow_once');
        const reject = options.find((option) => option.kind === 'reject_once');
        const input = toolCall.rawInput;
        if (input == null || !once) return cancelled;
        const approvalId = 'acp:' + JSON.stringify(requestId);
        const details = JSON.stringify(input, null, 2);
        const summary = (toolCall.title || 'Tool') + '\n' + details;
        if (!summary || summary.length > 4000) return cancelled;
        const decision = await turn.approval(approvalId, 'tool', summary);
        const chosen = decision === 'allow' ? once : decision === 'deny' ? reject : undefined;
        return chosen && !turn.signal.aborted && !turn.permissionSignal?.aborted && !signal.aborted
          ? { outcome: { outcome: 'selected' as const, optionId: chosen.optionId } }
          : cancelled;
      },
    );
  return acp.connectWith(externalAgentStream(turn.output), async (context) => {
    const startup = {
      cancellationSignal: AbortSignal.any([turn.signal, AbortSignal.timeout(agentWireTimeoutMs)]),
      stopWaitingOnCancel: true,
    };
    const initialized = await context.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'limea', title: 'LimeA', version: '1' },
        clientCapabilities: {},
      },
      startup,
    );
    if (initialized.protocolVersion !== PROTOCOL_VERSION)
      throw new Error('external-agent-protocol-version');
    if (turn.nativeSessionId) {
      if (!turn.accountId) throw new Error('external-agent-account-unconfirmed');
      const request = { sessionId: turn.nativeSessionId, cwd: turn.cwd, mcpServers: [] };
      if (explicitResume.has(engine)) await context.request('session/resume', request, startup);
      else await context.request('session/load', request, startup);
      sessionId = turn.nativeSessionId;
    } else {
      const session = await context.request(
        'session/new',
        { cwd: turn.cwd, mcpServers: [] },
        startup,
      );
      sessionId = readId(session.sessionId);
    }
    await turn.session(sessionId, turn.accountId);
    turn.signal.throwIfAborted();
    const cancel = () =>
      void context.notify('session/cancel', { sessionId }).catch(() => undefined);
    turn.signal.addEventListener('abort', cancel, { once: true });
    active = true;
    try {
      const response = await context.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: turn.content }],
      });
      return response.stopReason === 'end_turn'
        ? 'completed'
        : response.stopReason === 'cancelled'
          ? 'cancelled'
          : 'failed';
    } finally {
      active = false;
      turn.signal.removeEventListener('abort', cancel);
    }
  });
}
