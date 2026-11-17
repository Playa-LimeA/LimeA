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
  const [error, setError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [receiptRevision, setReceiptRevision] = useState(0);
  const refreshReceipts = () => setReceiptRevision((revision) => revision + 1);
  const inFlight = useRef(false);
  const pending = useRef(
    new Map<
      string,
      { draft: Draft; input: SubmitConversationCommandInput; unconfirmed: boolean; epoch: number }
    >(),
  );
  const current = useRef({ sessionId, active, navigate, refresh, clearDraft });
  current.current = { sessionId, active, navigate, refresh, clearDraft };
  const generation = useRef(0);
  const latestRecords = useRef(records);
  latestRecords.current = records;
  const record = (receipt: ConversationCommandReceipt) => {
    if (current.current.sessionId !== receipt.sourceSessionId) return;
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
    const unresolved = [...pending.current.values()].find(
      (item) => item.input.sourceSessionId === sessionId && item.unconfirmed,
    );
    const unknownKey = unresolved?.input.requestKey ?? null;
    setUnknown(unknownKey);
    if (unknownKey) setError('unknown');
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
      } catch {
        if (!disposed) setError('loadFailed');
      }
      const unresolved = [...pending.current.values()].some(
        (item) => item.input.sourceSessionId === sessionId && item.unconfirmed,
      );
      if (!disposed && (values.some(commandPending) || unresolved))
        timer = setTimeout(() => void read(), 1500);
    };
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [services, sessionId, active, receiptRevision]);

  const accept = async (receipt: ConversationCommandReceipt, submitted: Draft, epoch: number) => {
    record(receipt);
    const mayNavigate =
      current.current.active &&
      current.current.sessionId === receipt.sourceSessionId &&
      currentDraft.current === submitted &&
      navigationEpoch.current === epoch;
    if (
      receipt.bodyDispatched ||
      receipt.stage === 'completed' ||
      (receipt.command === 'compact' && receipt.targetRunId && commandPending(receipt))
    )
      current.current.clearDraft(submitted);
    if (
      mayNavigate &&
      receipt.stage !== 'accepted' &&
      receipt.targetSessionId &&
      receipt.stage !== 'failed' &&
      receipt.stage !== 'cancelled' &&
      receipt.stage !== 'interrupted'
    )
      await Promise.resolve(current.current.navigate(receipt)).catch(() => setError('loadFailed'));
    if (current.current.sessionId === receipt.sourceSessionId && receipt.command === 'compact')
      await current.current.refresh().catch(() => setError('loadFailed'));
    const failure = commandError(receipt);
    if (failure && current.current.sessionId === receipt.sourceSessionId) setError(failure);
    return receipt.bodyDispatched || receipt.stage === 'completed' || commandPending(receipt);
  };
  const submit = async (content: string, reasoningLevel?: string) => {
    const draft = currentDraft.current;
    if (inFlight.current || unknown || !sessionId || !draft.command || draft.inputContext)
      return false;
    const existing = pending.current.get(draft.id);
    if (existing && existing.draft !== draft && existing.unconfirmed) {
      setError('unknown');
      return false;
    }
    const request =
      existing?.draft === draft
        ? existing
        : {
            draft,
            unconfirmed: false,
            epoch: navigationEpoch.current,
            input: {
              requestKey: crypto.randomUUID(),
              sourceSessionId: sessionId,
              command: draft.command,
              content,
              ...(reasoningLevel ? { reasoningLevel } : {}),
            },
          };
    pending.current.set(draft.id, request);
    const epoch = navigationEpoch.current;
    inFlight.current = true;
    setSending(true);
    setError(null);
    try {
      const previous =
        existing?.draft === draft
          ? await services.getConversationCommand({ requestKey: request.input.requestKey })
          : null;
      const receipt = previous ?? (await services.submitConversationCommand(request.input));
      request.unconfirmed = false;
      setUnknown(null);
      return await accept(receipt, draft, epoch);
    } catch (cause) {
      try {
        const receipt = await services.getConversationCommand({
          requestKey: request.input.requestKey,
        });
        if (receipt) {
          request.unconfirmed = false;
          setUnknown(null);
          return await accept(receipt, draft, epoch);
        }
        pending.current.delete(draft.id);
        if (current.current.sessionId === sessionId)
          setError(
            cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : 'failed',
          );
      } catch {
        request.unconfirmed = true;
        refreshReceipts();
        if (current.current.sessionId === sessionId) {
          setUnknown(request.input.requestKey);
          setError('unknown');
        }
      }
      return false;
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  const check = async () => {
    if (!unknown) {
      refreshReceipts();
      setError(null);
      return;
    }
    try {
      const receipt = await services.getConversationCommand({ requestKey: unknown });
      if (receipt) {
        const request = [...pending.current.values()].find(
          (item) => item.input.requestKey === unknown,
        );
        if (request) {
          request.unconfirmed = false;
          await accept(receipt, request.draft, request.epoch);
        } else record(receipt);
      } else
        for (const [id, request] of pending.current)
          if (request.input.requestKey === unknown) pending.current.delete(id);
      setUnknown(null);
      setError(receipt ? commandError(receipt) : null);
    } catch {
      setError('unknown');
    }
  };
  return { sending, error, unknown, submit, check };
}
