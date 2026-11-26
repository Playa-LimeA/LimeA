import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpenText, ChevronRight, FileText, Folder, Globe, Terminal } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ToolApproval } from '../../../../shared/contracts/approvals';
import { isBrowserTool } from '../../../../shared/contracts/browser';
import { isTeamDirectSession } from '../../../../shared/contracts/team-direct';
import { webFetchInputSchema } from '../../../../shared/contracts/tools/web-fetch';
import { webSearchInputSchema } from '../../../../shared/contracts/tools/web-search';
import { Button } from '../../components/ui/button';
import { Item, ItemActions, ItemContent, ItemTitle } from '../../components/ui/item';
import { commandTitle } from './tools/command-title';
import { ConnectionApprovalCard } from './connection-approval-card';

function webApprovalInput(item: ToolApproval) {
  if (item.kind !== 'domain' || (item.toolName !== 'WebSearch' && item.toolName !== 'WebFetch'))
    return undefined;
  try {
    const input: unknown = JSON.parse(item.inputJson);
    return item.toolName === 'WebSearch'
      ? webSearchInputSchema.safeParse(input).data?.query
      : webFetchInputSchema.safeParse(input).data?.url;
  } catch {
    return undefined;
  }
}

export function ToolApprovalPrompt({
  services,
  sessionId,
  running,
}: {
  services: DesktopApi;
  sessionId: string | null;
  running: boolean;
}) {
  const { t } = useTranslation('shell');
  const [items, setItems] = useState<ToolApproval[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    if (!sessionId || !running) return;
    const poll = async () => {
      try {
        const result = await services.listApprovals(sessionId);
        if (!disposed) setItems(result);
      } catch {
        /* 下一次读取已保存请求，不重发工具 */
      }
      if (!disposed) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [services, sessionId, running]);
  const decide = async (approvalId: string, approved: boolean) => {
    if (pending) return;
    setPending(approvalId);
    setFailed(false);
    try {
      await services.decideApproval({ approvalId, approved });
      setItems((previous) => previous.filter((item) => item.request.approvalId !== approvalId));
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  };
  const visible = running ? items.filter((item) => item.sessionId === sessionId) : [];
  if (!visible.length) return null;
  return (
    <div className="tool-approval-prompt" role="region" aria-label={t('chat.approvalRequests')}>
      {visible.map((item) => {
        if (item.kind === 'connection-write' || item.kind === 'mcp-tool')
          return (
            <ConnectionApprovalCard key={item.request.approvalId} services={services} item={item} />
          );
        const isCommand = item.kind === 'command';
        const isKnowledge = item.kind === 'knowledge-base';

        const isBrowser = item.kind === 'browser' && isBrowserTool(item.toolName ?? '');
        const isBrowserWrite = isBrowser && item.accessMode === 'write';
        const isSearch = item.toolName === 'Glob' || item.toolName === 'Grep';
        const isFileWrite = item.kind === 'file' && item.accessMode === 'write';
        const isImageRead = item.toolName === 'ReadImage';
        const isTeamRead =
          (item.toolName === 'Read' || isImageRead) && isTeamDirectSession(item.sessionId);
        const title = isTeamRead
          ? t(isImageRead ? 'chat.team.readImageApprovalTitle' : 'chat.team.readApprovalTitle')
          : isKnowledge
            ? t(item.accessMode === 'write' ? 'knowledge.approvalWrite' : 'knowledge.approvalRead')
            : isBrowserWrite
              ? t('browser.approveInteraction')
              : isBrowser
                ? t('browser.approveAccess')
                : isSearch
                  ? t('chat.searchApprovalTitle')
                  : isCommand
                    ? t('command.approvalCommandTitle')
                    : isFileWrite
                      ? t('chat.approvalWriteTitle')
                      : item.kind === 'directory'
                        ? item.accessMode === 'write'
                          ? t('command.approvalWriteTitle')
                          : t('command.approvalReadTitle')
                        : item.kind === 'domain'
                          ? t('command.approvalDomainTitle')
                          : t('chat.approvalTitle');
        const scope = isTeamRead
          ? t(isImageRead ? 'chat.team.readImageApprovalScope' : 'chat.team.readApprovalScope')
          : isKnowledge
            ? t(
                item.accessMode === 'write'
                  ? 'knowledge.approvalWriteScope'
                  : 'knowledge.approvalReadScope',
              )
            : isBrowserWrite
              ? t('browser.interactionScope')
              : isBrowser
                ? t('browser.accessScope')
                : isSearch
                  ? t(
                      item.kind === 'directory'
                        ? 'chat.searchApprovalDirectory'
                        : 'chat.searchApprovalFile',
                    )
                  : isCommand
                    ? t('command.approvalCommand')
                    : isFileWrite
                      ? t('chat.approvalWriteScope')
                      : item.kind === 'directory'
                        ? item.accessMode === 'write'
                          ? t('command.approvalWrite')
                          : t('command.approvalRead')
                        : item.kind === 'domain'
                          ? t('command.approvalDomain')
                          : t('chat.approvalReadScope');
        const webInput = webApprovalInput(item);
        let command = '';
        let searchPattern = '';
        if (isSearch) {
          try {
            const input: unknown = JSON.parse(item.inputJson);
            if (
              input &&
              typeof input === 'object' &&
              'pattern' in input &&
              typeof input.pattern === 'string'
            )
              searchPattern = input.pattern;
          } catch {
            /* Saved input remains authoritative. */
          }
        }
        const isBlocked = item.origin === 'sandbox-block';
        if (isCommand || isBlocked) {
          try {
            const input: unknown = JSON.parse(item.inputJson);
            if (input && typeof input === 'object' && 'command' in input)
              command = typeof input.command === 'string' ? input.command : item.inputJson;
          } catch {
            command = item.inputJson;
          }
        }
        let fileChange = '';
        if (isFileWrite) {
          try {
            const input: unknown = JSON.parse(item.inputJson);
            if (input && typeof input === 'object' && 'content' in input)
              fileChange = String(input.content);
            else if (
              input &&
              typeof input === 'object' &&
              'old_string' in input &&
              'new_string' in input
            )
              fileChange = `${String(input.old_string)}\n\n→\n\n${String(input.new_string)}`;
          } catch {
            fileChange = '';
          }
        }
        const Icon = isKnowledge
          ? BookOpenText
          : isCommand
            ? Terminal
            : item.kind === 'directory'
              ? Folder
              : item.kind === 'domain' || isBrowser
                ? Globe
                : FileText;
        return (
          <Item
            key={item.request.approvalId}
            size="sm"
            className="tool-approval-card"
            role="group"
            aria-label={title}
          >
            <ItemContent className="tool-approval-content">
              <ItemTitle className="tool-approval-title">
                <Icon aria-hidden="true" className="size-icon-sm" />
                {title}
              </ItemTitle>
              {isKnowledge ? (
                <span className="tool-approval-target">{item.path}</span>
              ) : (
                <code className="tool-approval-target" title={isCommand ? undefined : item.path}>
                  {isCommand ? commandTitle(command) : item.path}
                </code>
              )}
              <p className="tool-approval-scope">{scope}</p>
              {isBlocked && (
                <p className="tool-approval-origin">{t('command.approvalBlockedOrigin')}</p>
              )}
            </ItemContent>
            <ItemActions className="tool-approval-actions">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending !== null}
                onClick={() => void decide(item.request.approvalId, false)}
              >
                {t('chat.approvalReject')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={pending !== null}
                onClick={() => void decide(item.request.approvalId, true)}
              >
                {t(isCommand ? 'command.approvalExecute' : 'chat.approvalApprove')}
              </Button>
            </ItemActions>
            <details className="tool-approval-details">
              <summary>
                <ChevronRight aria-hidden="true" className="size-icon-xs" />
                {t('chat.approvalDetails')}
              </summary>
              <div className="tool-approval-detail-content">
                {isCommand && <span>{t('command.approvalWorkingDirectory')}</span>}
                {isKnowledge ? <span>{item.path}</span> : <code>{item.path}</code>}
                {isSearch && (
                  <>
                    <span>{t('chat.searchPattern')}</span>
                    <code>{searchPattern}</code>
                  </>
                )}
                {webInput && (
                  <>
                    <span>
                      {t(
                        item.toolName === 'WebSearch'
                          ? 'chat.searchPattern'
                          : 'chat.approvalWebUrl',
                      )}
                    </span>
                    <code>{webInput}</code>
                  </>
                )}
                {(isBrowser || isKnowledge) && (
                  <pre className="command-output" tabIndex={0}>
                    {item.inputJson}
                  </pre>
                )}
                {isCommand && (
                  <pre className="command-output" tabIndex={0} aria-label={t('command.title')}>
                    {command}
                  </pre>
                )}
                {isBlocked && (
                  <>
                    <span>{t('command.approvalBlockedCommand')}</span>
                    <pre
                      className="command-output"
                      tabIndex={0}
                      aria-label={t('command.approvalBlockedCommand')}
                    >
                      {command}
                    </pre>
                  </>
                )}
                {isFileWrite && (
                  <pre className="command-output" tabIndex={0} aria-label={title}>
                    {fileChange}
                  </pre>
                )}
              </div>
            </details>
          </Item>
        );
      })}
      {failed && <p role="alert">{t('chat.approvalFailed')}</p>}
    </div>
  );
}
