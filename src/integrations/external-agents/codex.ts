import { createHash } from 'node:crypto';
import { agentWireTimeoutMs, externalAgentStream } from './agent-stream.ts';
import {
  readId,
  record,
  type AgentProtocolResult,
  type AgentProtocolTurn,
} from './protocol-types.ts';

export async function runCodex(turn: AgentProtocolTurn): Promise<AgentProtocolResult> {
  const stream = externalAgentStream(turn.output);
  const reader = stream.readable.getReader();
  const writer = stream.writable.getWriter();
  type Pending = { resolve(value: Record<string, unknown>): void; reject(error: Error): void };
  const pending = new Map<number, Pending>();
  const changesByItem = new Map<string, string>();
  let sequence = 0;
  let threadId = '';
  let turnId: string | null = null;
  let sending = false;
  const completion = Promise.withResolvers<AgentProtocolResult>();
  void completion.promise.catch(() => undefined);
  function write(message: Record<string, unknown>) {
    return writer.write(message as Parameters<typeof writer.write>[0]);
  }
  async function request(method: string, params: Record<string, unknown>) {
    const id = ++sequence;
    const deferred = Promise.withResolvers<Record<string, unknown>>();
    pending.set(id, deferred);
    const timer = setTimeout(
      () => deferred.reject(new Error('external-agent-rpc-timeout')),
      agentWireTimeoutMs,
    );
    try {
      await Promise.all([write({ id, method, params }), deferred.promise]);
      return await deferred.promise;
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }
  async function respond(id: string | number, method: string, params: Record<string, unknown>) {
    const sameRun =
      sending &&
      params.threadId === threadId &&
      !!turnId &&
      params.turnId === turnId &&
      !turn.signal.aborted &&
      !turn.permissionSignal?.aborted;
    const requestId = JSON.stringify(id);
    if (
      method === 'item/commandExecution/requestApproval' ||
      method === 'item/fileChange/requestApproval'
    ) {
      const network = record(params.networkApprovalContext);
      const command =
        typeof params.command === 'string' && typeof params.cwd === 'string'
          ? params.command + '\n' + params.cwd
          : null;
      const approvedChanges =
        !params.grantRoot && typeof params.itemId === 'string'
          ? changesByItem.get(params.itemId)
          : null;
      const summary = network
        ? typeof network.host === 'string' && typeof network.protocol === 'string'
          ? network.protocol +
            ' ' +
            network.host +
            (typeof network.port === 'number' ? ':' + network.port : '')
          : null
        : method === 'item/commandExecution/requestApproval'
          ? command
          : approvedChanges;
      const kind = network
        ? 'network'
        : method === 'item/commandExecution/requestApproval'
          ? 'command'
          : 'file';
      const result =
        sameRun && summary && summary.length <= 4000 && !params.additionalPermissions
          ? await turn.approval(requestId, kind, summary)
          : 'deny';
      await write({
        id,
        result: {
          decision:
            result === 'allow' && !turn.signal.aborted && !turn.permissionSignal?.aborted
              ? 'accept'
              : result === 'cancel'
                ? 'cancel'
                : 'decline',
        },
      });
    } else if (method === 'item/permissions/requestApproval') {
      await write({ id, result: { permissions: {}, scope: 'turn' } });
    } else if (method === 'mcpServer/elicitation/request') {
      await write({ id, result: { action: 'cancel', content: null } });
    } else {
      await write({ id, error: { code: -32601, message: 'Unsupported or out-of-scope request' } });
    }
  }
  const consume = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const message = record(value);
        if (!message) continue;
        const params = record(message.params) ?? {};
        const id = message.id;
        if (typeof id === 'number' && typeof message.method !== 'string') {
          const request = pending.get(id);
          if (record(message.error)) request?.reject(new Error('external-agent-rpc-rejected'));
          else request?.resolve(record(message.result) ?? {});
        } else if (
          typeof message.method === 'string' &&
          (typeof id === 'string' || typeof id === 'number')
        ) {
          void respond(id, message.method, params).catch(() =>
            completion.reject(new Error('external-agent-approval-io')),
          );
        } else if (params.threadId === threadId && sending) {
          const event = record(params.turn);
          if (message.method === 'turn/started' && typeof event?.id === 'string' && !turnId)
            turnId = event.id;
          if (
            turnId &&
            params.turnId === turnId &&
            (message.method === 'item/started' || message.method === 'item/completed')
          ) {
            const item = record(params.item);
            if (
              typeof item?.id === 'string' &&
              (item.type === 'fileChange' || item.type === 'commandExecution')
            ) {
              const summary =
                item.type === 'commandExecution' && typeof item.command === 'string'
                  ? item.command
                  : Array.isArray(item.changes)
                    ? item.changes
                        .flatMap((change) =>
                          typeof record(change)?.path === 'string'
                            ? [record(change)?.path as string]
                            : [],
                        )
                        .join(', ')
                    : '';
              if (summary)
                turn.activity?.(
                  item.id,
                  summary,
                  message.method === 'item/started'
                    ? 'started'
                    : item.status === 'completed'
                      ? 'completed'
                      : 'failed',
                );
            }
            if (typeof item?.id === 'string' && item.type === 'fileChange') {
              if (message.method === 'item/completed') changesByItem.delete(item.id);
              else if (
                changesByItem.size < 256 &&
                Array.isArray(item.changes) &&
                item.changes.length &&
                item.changes.every((change) => typeof record(change)?.path === 'string')
              ) {
                const summary = JSON.stringify(item.changes, null, 2);
                if (summary.length <= 4000) changesByItem.set(item.id, summary);
              }
            }
          }
          if (message.method === 'serverRequest/resolved' && params.requestId !== undefined)
            await turn.approvalResolved(JSON.stringify(params.requestId));
          if (message.method === 'turn/completed' && !!turnId && event?.id === turnId)
            completion.resolve(
              event.status === 'completed'
                ? 'completed'
                : event.status === 'interrupted'
                  ? 'cancelled'
                  : 'failed',
            );
          if (!turnId || params.turnId !== turnId || typeof params.delta !== 'string') continue;
          if (message.method === 'item/agentMessage/delta') turn.text(params.delta);
          if (message.method === 'item/reasoning/summaryTextDelta') turn.reasoning(params.delta);
        }
      }
    } finally {
      const error = new Error('external-agent-protocol-closed');
      for (const request of pending.values()) request.reject(error);
      completion.reject(error);
    }
  })();
  void consume.catch(() => completion.reject(new Error('external-agent-protocol-read')));
  const cancel = () => {
    if (turnId) void request('turn/interrupt', { threadId, turnId }).catch(() => undefined);
  };
  try {
    await request('initialize', { clientInfo: { name: 'limea', title: 'LimeA', version: '1' } });
    await write({ method: 'initialized', params: {} });
    const account = record((await request('account/read', { refreshToken: false })).account);
    const email =
      account?.type === 'chatgpt' && typeof account.email === 'string' ? account.email : null;
    const accountId = email
      ? createHash('sha256')
          .update('codex:' + email)
          .digest('hex')
      : null;
    if (turn.nativeSessionId && (!turn.accountId || accountId !== turn.accountId))
      throw new Error('external-agent-account-changed');
    turn.signal.throwIfAborted();
    const opts = { cwd: turn.cwd, approvalPolicy: 'on-request' };
    const opened = turn.nativeSessionId
      ? await request('thread/resume', { ...opts, threadId: turn.nativeSessionId })
      : await request('thread/start', opts);
    threadId = readId(record(opened.thread)?.id);
    if (turn.nativeSessionId && threadId !== turn.nativeSessionId)
      throw new Error('external-agent-session-changed');
    await turn.session(threadId, accountId);
    turn.signal.throwIfAborted();
    turn.signal.addEventListener('abort', cancel, { once: true });
    sending = true;
    const started = await request('turn/start', {
      threadId,
      input: [{ type: 'text', text: turn.content, text_elements: [] }],
    });
    const actualTurnId = readId(record(started.turn)?.id);
    if (turnId && actualTurnId !== turnId) throw new Error('external-agent-session-changed');
    turnId = actualTurnId;
    await turn.turn(turnId);
    if (turn.signal.aborted) cancel();
    return await completion.promise;
  } finally {
    sending = false;
    turn.signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => undefined);
    writer.releaseLock();
  }
}
