import { useId, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TeamGroupReplyTool } from '../../../../shared/contracts/team-group';

const statusKeys = {
  'call-failed': 'chat.team.groupChat.toolStatusFailed',
  'call-cancelled': 'chat.team.groupChat.toolStatusCancelled',
  'outcome-unknown': 'chat.team.groupChat.toolStatusUnknown',
} as const;

const issueKeys = {
  'call-failed': 'chat.team.groupChat.toolIssueFailed',
  'call-cancelled': 'chat.team.groupChat.toolIssueCancelled',
  'outcome-unknown': 'chat.team.groupChat.toolIssueUnknown',
} as const;

type IssueStatus = keyof typeof issueKeys;
const isIssue = (status: TeamGroupReplyTool['status']): status is IssueStatus =>
  status in issueKeys;

/** 「插件 · 工具」按插件合并，例如「Todoist · 查询待办任务、更新任务」。 */
function groupedTitles(tools: TeamGroupReplyTool[], separator: string) {
  const groups: { plugin: string | null; names: string[] }[] = [];
  for (const { title } of tools) {
    const at = title.indexOf(' · ');
    const plugin = at < 0 ? null : title.slice(0, at);
    const name = at < 0 ? title : title.slice(at + 3);
    const last = groups.at(-1);
    if (plugin !== null && last?.plugin === plugin) {
      if (!last.names.includes(name)) last.names.push(name);
    } else groups.push({ plugin, names: [name] });
  }
  return groups
    .map(({ plugin, names }) =>
      plugin === null ? names.join(separator) : `${plugin} · ${names.join(separator)}`,
    )
    .join(separator);
}

export function TeamGroupReplyTools({
  tools,
  toolCalls,
}: {
  tools: TeamGroupReplyTool[];
  toolCalls?: number | undefined;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const listId = useId();
  const listed = tools.reduce((sum, item) => sum + item.count, 0);
  const count = Math.max(toolCalls ?? listed, listed);
  const separator = t('chat.team.groupChat.toolSeparator');
  const issues = (Object.keys(issueKeys) as IssueStatus[]).flatMap((status) => {
    const total = tools
      .filter((item) => item.status === status)
      .reduce((sum, item) => sum + item.count, 0);
    return total ? [t(issueKeys[status], { count: total })] : [];
  });
  const summary = issues.length
    ? t('chat.team.groupChat.toolSummaryIssues', { count, issues: issues.join(separator) })
    : t('chat.team.groupChat.toolSummary', { count, items: groupedTitles(tools, separator) });
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="team-group-reply-tools" data-testid="team-group-reply-tools">
      <button
        type="button"
        className="team-group-reply-tools-summary"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >
        <span>{summary}</span>
        <Chevron size={13} aria-hidden="true" />
      </button>
      {open && (
        <ul id={listId} className="team-group-reply-tools-list">
          {tools.map((item) => (
            <li key={`${item.title}/${item.status}`}>
              {item.title}
              {item.count > 1 && ` ${t('chat.team.groupChat.toolTimes', { count: item.count })}`}
              {isIssue(item.status) && <span>{t(statusKeys[item.status])}</span>}
            </li>
          ))}
          {count > listed && (
            <li>{t('chat.team.groupChat.toolUnlisted', { count: count - listed })}</li>
          )}
        </ul>
      )}
    </div>
  );
}
