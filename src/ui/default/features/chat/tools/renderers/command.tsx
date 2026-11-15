import { builtinToolInput } from '../types';
import { useTranslation } from 'react-i18next';
import { useContext, useEffect, useState } from 'react';
import { SquareTerminal, Activity } from 'lucide-react';
import type { CommandRecord, JobResult } from '../../../../../../shared/contracts/commands';
import { CommandUiContext, usesProcessGroupCleanup } from '../command-context';
import { commandTitle } from '../command-title';
import { ToolInput } from '../../../../components/ai-elements/tool';
import { Button } from '../../../../components/ui/button';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

function CommandDetails({ view, sessionId, getToolResult }: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const services = useContext(CommandUiContext);
  const [record, setRecord] = useState<CommandRecord | null>(null);
  const [page, setPage] = useState<JobResult | null>(null);
  const [stream, setStream] = useState<'stdout' | 'stderr'>('stdout');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const result =
    view.result?.type === 'command' || view.result?.type === 'job' ? view.result : null;
  const executionId = result?.executionId ?? view.executionId;
  useEffect(() => {
    if (!services) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const rows = await services.listCommands(sessionId);
        if (live) setRecord(rows.find((row) => row.executionId === executionId) ?? null);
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
  }, [services, sessionId, executionId, t]);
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
      icon={props.view.name === 'shell' ? <SquareTerminal /> : <Activity />}
      kindLabel={props.view.name === 'shell' ? t('command.title') : t('command.task')}
      primaryText={<span>{title || t('command.preparing')}</span>}
      secondaryText={summary ? t(`command.status.${summary.status}`) : undefined}
      title={title}
      renderContent={() => <CommandDetails {...props} />}
    />
  );
}
