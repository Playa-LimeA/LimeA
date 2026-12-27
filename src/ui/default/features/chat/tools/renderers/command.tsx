import { builtinToolInput } from '../types';
import { useTranslation } from 'react-i18next';
import { useCallback, useContext, useEffect, useState } from 'react';
import { SquareTerminal, Activity } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import type { CommandRecord, JobResult } from '../../../../../../shared/contracts/commands';
import { CommandUiContext, usesProcessGroupCleanup } from '../command-context';
import { commandTitle } from '../command-title';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { Button } from '../../../../components/ui/button';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';
import { CommandRuntimeUiContext, commandExecutionId } from '../command-view-context';

type LogPageMode = 'head' | 'tail' | 'next';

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
  const [page, setPage] = useState<{
    stdout: JobResult | null;
    stderr: JobResult | null;
    mode: LogPageMode;
  } | null>(null);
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
  const status = record?.status ?? result?.status;
  const outputMayGrow = Boolean(
    status && ['prepared', 'running', 'stopping', 'backgrounded', 'unknown'].includes(status),
  );
  async function output(mode: LogPageMode) {
    if (!services) return;
    setPending(true);
    setError('');
    try {
      const read = (stream: 'stdout' | 'stderr') => {
        const previous = page?.[stream];
        if (mode === 'next' && (!previous?.more || !previous.nextCursor)) return null;
        if (!outputMayGrow && record?.[`${stream}Saved`] === 0) return null;
        const cursor = mode === 'head' ? 0 : mode === 'next' ? previous?.nextCursor : undefined;
        return services.controlCommand({
          sessionId,
          input: {
            action: 'output',
            execution_id: executionId,
            stream,
            ...(cursor == null ? {} : { cursor }),
          },
        });
      };
      const [stdout, stderr] = await Promise.all([read('stdout'), read('stderr')]);
      setPage({ stdout, stderr, mode });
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
  const [previewFailed, setPreviewFailed] = useState(false);
  const hasResult = Boolean(result);
  useEffect(() => {
    if (!hasResult) return;
    let current = true;
    void getToolResult({ sessionId, executionId: view.executionId })
      .then((value) => {
        if (!current) return;
        if (value && (value.type === 'command' || value.type === 'job')) {
          setSaved({ stdout: value.stdout, stderr: value.stderr });
          setPreviewFailed(false);
        } else setPreviewFailed(true);
      })
      .catch(() => {
        if (current) setPreviewFailed(true);
      });
    return () => {
      current = false;
    };
  }, [getToolResult, sessionId, view.executionId, hasResult, view.status]);

  const expectedBytes = record
    ? record.stdoutSaved + record.stderrSaved
    : (result?.persistedBytes ?? 0);
  const previewBytes = saved ? new TextEncoder().encode(saved.stdout + saved.stderr).length : 0;
  const incomplete = Boolean(
    result?.viewTruncated ||
    ((saved || previewFailed || !hasResult) && previewBytes < expectedBytes),
  );
  // Keep paging where the reader left off. A tail refresh can yield to the complete final result.
  const shownPage = page?.mode === 'tail' && saved && !outputMayGrow && !incomplete ? null : page;
  const stdout = (shownPage ? shownPage.stdout?.stdout : saved?.stdout) ?? '';
  const stderr = (shownPage ? shownPage.stderr?.stderr : saved?.stderr) ?? '';
  const separator =
    stdout && stderr && !stdout.endsWith('\n') && !stderr.startsWith('\n') ? '\n' : '';
  const text = stdout + separator + stderr;
  const canRead = Boolean(services && (record || result) && !record?.logsClearedAt);
  const canReadHead = canRead && incomplete && shownPage?.mode !== 'head';
  const canReadNext = canRead && Boolean(shownPage?.stdout?.more || shownPage?.stderr?.more);
  const pageBytes = Math.max(
    shownPage?.stdout?.persistedBytes ?? 0,
    shownPage?.stderr?.persistedBytes ?? 0,
  );
  const canRefresh =
    canRead && (outputMayGrow || Boolean(shownPage && (incomplete || pageBytes < expectedBytes)));
  const outcome = record ?? result;
  const notes = [
    outcome?.exitCode ? t('command.exitCode', { code: outcome.exitCode }) : '',
    outcome?.terminationReason,
    outcome?.cleanupState === 'unknown' ? t('command.cleanupUnknown') : '',
    outcome?.captureTruncated ? t('command.truncated') : '',
    record?.logsClearedAt && incomplete ? t('command.logsExpired') : '',
  ].filter(Boolean);
  const emptyMessage =
    hasResult && !saved && !previewFailed && !page
      ? t('command.loadingOutput')
      : !page && expectedBytes > 0
        ? t('command.outputNotLoaded')
        : t('command.lifecycle.noOutput');
  const message =
    error ||
    view.errorMessage ||
    view.errorCode ||
    (previewFailed && !page ? t('command.readFailed') : '');
  return (
    <>
      <ToolInput label={t('command.input')} input={view.input} rawText={view.inputText} />
      <ToolOutput
        label={t('command.output')}
        output={
          text ? (
            <pre
              key={
                shownPage
                  ? `${shownPage.stdout?.startByte}:${shownPage.stderr?.startByte}`
                  : 'preview'
              }
              className="command-output"
              tabIndex={0}
              aria-label={t('command.output')}
            >
              {text}
            </pre>
          ) : (
            <p className="command-result-empty" role="status">
              {emptyMessage}
            </p>
          )
        }
      />
      {message && (
        <p role="alert" className="chat-tool-note">
          {message}
        </p>
      )}
      {notes.length > 0 && <p className="chat-tool-note">{notes.join(' · ')}</p>}
      {usesProcessGroupCleanup(record) && (
        <p className="chat-tool-note">{t('command.processGroupCleanup')}</p>
      )}
      <div className="command-output-actions">
        {canReadHead && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => void output('head')}>
            {t('command.head')}
          </Button>
        )}
        {canReadNext && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => void output('next')}>
            {t('command.next')}
          </Button>
        )}
        {canRefresh && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => void output('tail')}>
            {t('command.tail')}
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
      icon={
        props.view.name === 'shell' ? (
          <ScrapbookIcon fallback={SquareTerminal} name="terminal" />
        ) : (
          <ScrapbookIcon fallback={Activity} name="tools" />
        )
      }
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
      renderContent={() => (
        <CommandDetails
          key={`${props.sessionId}:${props.view.executionId}:${executionId}`}
          {...props}
          onRecord={onRecord}
        />
      )}
    />
  );
}
