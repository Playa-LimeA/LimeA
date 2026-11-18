import { builtinToolInput } from '../types';
import { useTranslation } from 'react-i18next';
import { useCallback, useContext, useEffect, useState } from 'react';
import { SquareTerminal, Activity } from 'lucide-react';
import type { CommandRecord, JobResult } from '../../../../../../shared/contracts/commands';
import { CommandUiContext, usesProcessGroupCleanup } from '../command-context';
import { commandTitle } from '../command-title';
import { ToolInput } from '../../../../components/ai-elements/tool';
import { Button } from '../../../../components/ui/button';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';
import { CommandRuntimeUiContext, commandExecutionId } from '../command-view-context';

function CommandDetails({
  view,
  sessionId,
  getToolResult,
  onRecord,
}: ToolRendererProps & { onRecord(record: CommandRecord): void }) {
  const { t } = useTranslation('shell');
  const services = useContext(CommandUiContext);
  const runtime = useContext(CommandRuntimeUiContext);
  const liveRecord =
    runtime?.sessionId === sessionId
      ? runtime.snapshot.records.find((row) => row.executionId === commandExecutionId(view))
      : undefined;
  const hasLiveRecord = Boolean(liveRecord);
  const [savedRecord, setRecord] = useState<CommandRecord | null>(null);
  const record = liveRecord ?? savedRecord;
  const [page, setPage] = useState<JobResult | null>(null);
  const [stream, setStream] = useState<'stdout' | 'stderr'>('stdout');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const result =
    view.result?.type === 'command' || view.result?.type === 'job' ? view.result : null;
  const executionId = result?.executionId ?? view.executionId;
  useEffect(() => {
    if (!services || hasLiveRecord) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const rows = await services.listCommands(sessionId);
        if (live) {
          const found = rows.find((row) => row.executionId === executionId) ?? null;
          setRecord(found);
          if (found) onRecord(found);
          if (found && !['prepared', 'running', 'stopping'].includes(found.status)) return;
        }
      } catch {
        if (live) setError(t('command.stateFailed'));
      }
      if (live) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [services, sessionId, executionId, t, hasLiveRecord, onRecord]);
  async function lifecycle(action: 'detach' | 'read') {
    if (!services || !record) return;
    setPending(true);
    setError('');
    try {
      if (action === 'read') {
        const snapshot = await services.commandRuntime({ action: 'read', sessionId, executionId });
        const updated = snapshot.records.find((row) => row.executionId === executionId);
        if (updated) {
          setRecord(updated);
          onRecord(updated);
        }
      } else if (record.jobId) {
        await services.controlCommand({
          sessionId,
          input: {
            action: 'detach',
            job_id: record.jobId,
            reason: 'User explicitly released the completion dependency',
          },
        });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('command.stopFailed'));
    } finally {
      setPending(false);
    }
  }
  async function output(cursor?: 0 | string) {
    if (!services) return;
    setPending(true);
    setError('');
    try {
      setPage(
        await services.controlCommand({
          sessionId,
          input: {
            action: 'output',
            execution_id: executionId,
            stream,
            ...(cursor === undefined ? {} : { cursor }),
          },
        }),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('command.readFailed'));
    } finally {
      setPending(false);
    }
  }
  async function stop() {
    if (!services || !record?.jobId) return;
    setPending(true);
    setError('');
    try {
      await services.controlCommand({ sessionId, input: { action: 'stop', job_id: record.jobId } });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('command.stopFailed'));
    } finally {
      setPending(false);
    }
  }
  const [saved, setSaved] = useState<{ stdout: string; stderr: string } | null>(null);
  useEffect(() => {
    let current = true;
    void getToolResult({ sessionId, executionId: view.executionId })
      .then((value) => {
        if (current && value && (value.type === 'command' || value.type === 'job'))
          setSaved({ stdout: value.stdout, stderr: value.stderr });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [getToolResult, sessionId, view.executionId]);
  return (
    <>
      <ToolInput label={t('command.input')} input={view.input} rawText={view.inputText} />
      {record && (
        <p className="chat-tool-note">
          {record.shell.name} · {t(`command.status.${record.status}`)} ·{' '}
          {t('command.bytes', { count: record.stdoutSaved + record.stderrSaved })}
          {record.exitCode !== null ? ` · ${t('command.exitCode', { code: record.exitCode })}` : ''}
          {record.terminationReason ? ` · ${record.terminationReason}` : ''}
          {record.cleanupState === 'unknown' ? ` · ${t('command.cleanupUnknown')}` : ''}
        </p>
      )}
      {usesProcessGroupCleanup(record) && (
        <p className="chat-tool-note">{t('command.processGroupCleanup')}</p>
      )}
      <div className="command-output-actions">
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setStream('stdout');
            setPage(null);
          }}
        >
          {t('command.stdout')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setStream('stderr');
            setPage(null);
          }}
        >
          {t('command.stderr')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending || !services}
          onClick={() => void output()}
        >
          {t('command.tail')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending || !services}
          onClick={() => void output(0)}
        >
          {t('command.head')}
        </Button>
        {page?.more && (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => void output(page.nextCursor ?? 0)}
          >
            {t('command.next')}
          </Button>
        )}
        {record?.jobId && ['running', 'stopping'].includes(record.status) && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => void stop()}>
            {t('command.stopTask')}
          </Button>
        )}
        {record?.jobId &&
          record.completionPolicy === 'required' &&
          record.originRunId === runtime?.snapshot.runId &&
          ['prepared', 'running'].includes(record.status) &&
          !record.terminationReason && (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => void lifecycle('detach')}
            >
              {t('command.lifecycle.detach')}
            </Button>
          )}
        {record &&
          !record.noticeReadAt &&
          (record.legacyNotice ||
            record.status === 'unknown' ||
            record.status === 'failed' ||
            record.status === 'timed_out' ||
            (record.status === 'exited' && record.exitCode !== 0) ||
            runtime?.snapshot.failedRunExecutionIds.includes(record.executionId)) && (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => void lifecycle('read')}
            >
              {t('command.lifecycle.read')}
            </Button>
          )}
      </div>
      {(page || saved) && (
        <pre className="command-output" tabIndex={0} aria-label={t('command.output')}>
          {page ? (stream === 'stdout' ? page.stdout : page.stderr) : saved?.[stream]}
        </pre>
      )}
      {page && (
        <p className="chat-tool-note">
          {t('command.byteRange', { start: page.startByte, end: page.endByte })}
          {page.more ? ` · ${t('command.more')}` : ''}
          {page.captureTruncated ? ` · ${t('command.truncated')}` : ''}
        </p>
      )}
      {(view.errorCode || error) && (
        <p role="alert" className="chat-tool-note">
          {error || view.errorMessage || view.errorCode}
        </p>
      )}
    </>
  );
}
export function CommandRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const runtime = useContext(CommandRuntimeUiContext);
  const executionId = commandExecutionId(props.view);
  const liveRecord =
    runtime?.sessionId === props.sessionId
      ? runtime.snapshot.records.find((row) => row.executionId === executionId)
      : undefined;
  const [confirmedRecord, setConfirmedRecord] = useState<CommandRecord | null>(null);
  const onRecord = useCallback((record: CommandRecord) => setConfirmedRecord(record), []);
  useEffect(() => {
    if (liveRecord && !['prepared', 'running', 'stopping'].includes(liveRecord.status))
      setConfirmedRecord(liveRecord);
  }, [liveRecord]);
  const record =
    liveRecord ??
    (confirmedRecord?.executionId === executionId &&
    !['prepared', 'running', 'stopping'].includes(confirmedRecord.status)
      ? confirmedRecord
      : null);
  const input = builtinToolInput(props.view);
  const command =
    input && 'command' in input
      ? input.command
      : input && 'action' in input
        ? (input.action ?? 'status')
        : '';
  const title = commandTitle(command);
  const summary =
    props.view.result?.type === 'command' || props.view.result?.type === 'job'
      ? props.view.result
      : null;
  return (
    <ToolLayout
      {...props}
      renderer="command"
      navigationExecutionId={executionId}
      navigationSessionId={props.sessionId}
      icon={props.view.name === 'shell' ? <SquareTerminal /> : <Activity />}
      kindLabel={props.view.name === 'shell' ? t('command.title') : t('command.task')}
      primaryText={<span>{title || t('command.preparing')}</span>}
      secondaryText={
        record
          ? t(`command.status.${record.status}`)
          : summary
            ? summary.jobId &&
              ['backgrounded', 'prepared', 'running', 'stopping'].includes(summary.status)
              ? t('command.checkState')
              : t(`command.status.${summary.status}`)
            : undefined
      }
      title={title}
      renderContent={() => <CommandDetails {...props} onRecord={onRecord} />}
    />
  );
}
