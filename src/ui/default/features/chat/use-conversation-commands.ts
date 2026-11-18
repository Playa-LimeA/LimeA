import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  ConversationCommandReceipt,
  SubmitConversationCommandInput,
} from '../../../../shared/contracts/conversation-commands';
import type { Draft } from './use-workspace-choice';

const commandPending = (record: ConversationCommandReceipt) =>
  ['accepted', 'target-prepared', 'run-bound'].includes(record.stage);
const commandError = (record: ConversationCommandReceipt) =>
  !record.bodyDispatched && ['failed', 'cancelled', 'interrupted'].includes(record.stage)
    ? (record.errorCode ?? 'failed')
    : null;

interface CommandAction {
  requestKey: string;
  sourceSessionId: string;
  submitted?: Draft | undefined;
  viewed: Draft | null;
  epoch: number;
}

/** Receipts are read from storage. Unknown submission outcomes are checked with their original key. */
export function useConversationCommands({
  services,
  sessionId,
  active,
  currentDraft,
  clearDraft,
  navigate,
  refresh,
  navigationEpoch,
}: {
  services: DesktopApi;
  sessionId: string | null;
  active: boolean;
  currentDraft: MutableRefObject<Draft>;
  clearDraft(draft: Draft): void;
  navigate(record: ConversationCommandReceipt): Promise<void> | void;
  refresh(): Promise<void>;
  navigationEpoch: MutableRefObject<number>;
}) {
  const [records, setRecords] = useState<ConversationCommandReceipt[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ code: string; requestKey?: string } | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<ReadonlyMap<string, CommandAction>>(new Map());
  const unknown = sessionId ? unconfirmed.get(sessionId) : undefined;
  const [receiptRevision, setReceiptRevision] = useState(0);
  const refreshReceipts = () => setReceiptRevision((revision) => revision + 1);
  const inFlight = useRef(false);
  const pending = useRef(
    new Map<string, { draft: Draft; input: SubmitConversationCommandInput }>(),
  );
  const current = useRef({ sessionId, active, navigate, refresh, clearDraft });
  current.current = { sessionId, active, navigate, refresh, clearDraft };
  const generation = useRef(0);
  const latestRecords = useRef(records);
  latestRecords.current = records;
  const record = (receipt: ConversationCommandReceipt) => {
    if (current.current.sessionId !== receipt.sourceSessionId || !current.current.active) return;
    generation.current++;
    setRecords((previous) =>
      [receipt, ...previous.filter((item) => item.requestKey !== receipt.requestKey)].sort(
        (a, b) => b.createdAt - a.createdAt,
      ),
    );
    refreshReceipts();
  };
  useEffect(() => {
    setRecords([]);
    setError(null);
  }, [sessionId, active]);
  useEffect(() => {
    const revision = ++generation.current;
    if (!sessionId || !active) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      let values = latestRecords.current.filter((record) => record.sourceSessionId === sessionId);
      try {
        values = await services.listConversationCommands({ sourceSessionId: sessionId });
        if (disposed || revision !== generation.current) return;
        setRecords(values.sort((a, b) => b.createdAt - a.createdAt));
        setError((previous) => (previous?.code === 'loadFailed' ? null : previous));
      } catch {
        if (!disposed && revision === generation.current) setError({ code: 'loadFailed' });
      }
      if (!disposed && revision === generation.current && (values.some(commandPending) || unknown))
        timer = setTimeout(() => void read(), 1500);
    };
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [services, sessionId, active, receiptRevision, unknown]);

  const accept = async (receipt: ConversationCommandReceipt, action: CommandAction) => {
    record(receipt);
    const mayNavigate =
      current.current.active &&
      current.current.sessionId === receipt.sourceSessionId &&
      currentDraft.current === action.viewed &&
      navigationEpoch.current === action.epoch;
    if (
      action.submitted &&
      (receipt.bodyDispatched ||
        receipt.stage === 'completed' ||
        (receipt.command === 'compact' && receipt.targetRunId && commandPending(receipt)))
    )
      current.current.clearDraft(action.submitted);
    if (
      mayNavigate &&
      receipt.stage !== 'accepted' &&
      receipt.targetSessionId &&
      receipt.stage !== 'failed' &&
      receipt.stage !== 'cancelled' &&
      receipt.stage !== 'interrupted'
    )
      await Promise.resolve(current.current.navigate(receipt)).catch(() => {
        if (current.current.sessionId === receipt.sourceSessionId) setError({ code: 'loadFailed' });
      });
    if (current.current.sessionId === receipt.sourceSessionId && receipt.command === 'compact')
      await current.current.refresh().catch(() => {
        if (current.current.sessionId === receipt.sourceSessionId) setError({ code: 'loadFailed' });
      });
    return receipt.bodyDispatched || receipt.stage === 'completed' || commandPending(receipt);
  };
  const perform = async (
    action: CommandAction,
    execute: () => Promise<ConversationCommandReceipt | null>,
  ) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const updateUnknown = (uncertain: boolean) =>
      setUnconfirmed((previous) => {
        const next = new Map(previous);
        if (uncertain) next.set(action.sourceSessionId, action);
        else next.delete(action.sourceSessionId);
        return next;
      });
    const report = (code: string) => {
      if (current.current.sessionId === action.sourceSessionId)
        setError({ code, requestKey: action.requestKey });
    };
    try {
      let receipt: ConversationCommandReceipt | null;
      let operationError: string | null = null;
      try {
        receipt = await execute();
      } catch (cause) {
        operationError =
          cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : 'failed';
        try {
          receipt = await services.getConversationCommand({ requestKey: action.requestKey });
        } catch {
          updateUnknown(true);
          return false;
        }
      }
      updateUnknown(false);
      if (!receipt) {
        if (
          action.submitted &&
          pending.current.get(action.submitted.id)?.input.requestKey === action.requestKey
        )
          pending.current.delete(action.submitted.id);
        if (current.current.sessionId === action.sourceSessionId) {
          generation.current++;
          setRecords((previous) =>
            previous.filter((item) => item.requestKey !== action.requestKey),
          );
          refreshReceipts();
        }
        if (operationError) report(operationError);
        return false;
      }
      if (operationError && commandError(receipt)) report(operationError);
      return await accept(receipt, action);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  const submit = async (content: string, reasoningLevel?: string) => {
    const draft = currentDraft.current;
    if (inFlight.current || unknown || !sessionId || !draft.command || draft.inputContext)
      return false;
    const existing = pending.current.get(draft.id);
    const sameDraft = existing?.draft === draft;
    const input = sameDraft
      ? existing.input
      : {
          requestKey: crypto.randomUUID(),
          sourceSessionId: sessionId,
          command: draft.command,
          content,
          ...(reasoningLevel ? { reasoningLevel } : {}),
        };
    pending.current.set(draft.id, { draft, input });
    const action = {
      sourceSessionId: sessionId,
      requestKey: input.requestKey,
      submitted: draft,
      viewed: draft,
      epoch: navigationEpoch.current,
    };
    return perform(action, async () => {
      const receipt = sameDraft
        ? await services.getConversationCommand({ requestKey: input.requestKey })
        : null;
      return receipt ?? services.submitConversationCommand(input);
    });
  };
  const latest = active
    ? records.find((receipt) => receipt.sourceSessionId === sessionId)
    : undefined;
  const failure = latest ? commandError(latest) : null;
  const retryable =
    !unknown && failure && (!error || error.requestKey === latest?.requestKey) ? latest : undefined;
  const retry = async () => {
    if (!retryable || inFlight.current) return;
    const draft = currentDraft.current;
    const existing = pending.current.get(draft.id);
    const submitted =
      existing?.input.requestKey === retryable.requestKey ? existing.draft : undefined;
    const viewed =
      (!draft.content && !draft.command && !draft.inputContext) || draft === submitted
        ? draft
        : null;
    const { sourceSessionId, requestKey } = retryable;
    await perform(
      { sourceSessionId, requestKey, submitted, viewed, epoch: navigationEpoch.current },
      () => services.retryConversationCommand({ requestKey }),
    );
  };
  const check = () => {
    if (unknown)
      return perform(unknown, () =>
        services.getConversationCommand({ requestKey: unknown.requestKey }),
      );
    setError(null);
    refreshReceipts();
  };
  return {
    sending,
    error: unknown ? 'unknown' : (error?.code ?? failure),
    unknown: unknown?.requestKey ?? null,
    retryable,
    retry,
    submit,
    check,
  };
}
