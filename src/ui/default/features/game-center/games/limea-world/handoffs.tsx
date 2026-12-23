import { Fragment } from 'react';
import { ChevronDown, Reply, X } from 'lucide-react';
import type { Handoff, Letter } from '../../../../../../shared/games/limea-world/handoff';
import type { ChatRoom, World, WorldView } from '../../../../../../shared/games/limea-world/world';
import { TeamReplyDots } from '../../../team/team-reply-indicator';
import { ChatMarkdown } from './chat-content';
import { plainChatText } from './chat-markup';
import { picture } from './pack';
import { useWords } from './panels';
import { ProposalCard } from './proposals';
import './handoffs.css';

const mail = picture('icons/mail.svg');
const labels = {
  waiting: 'handoffWaiting',
  working: 'handoffWorking',
  done: 'handoffDone',
  incomplete: 'handoffIncomplete',
} as const;

export function colleague(w: World, room: ChatRoom) {
  const bound = (role: ChatRoom) => w.people.some((p) => p.role === role && p.characterId);
  if (!w.director || room === 'meeting' || !bound(room)) return;
  return (['studio', 'product', 'growth', 'assistant'] as const).find(
    (role) => role !== room && bound(role),
  );
}

export function roomHandoffs(w: WorldView, room: ChatRoom, thread: World['messages']) {
  const running = w.task?.room === room ? w.task.handoff : undefined;
  const items = w.handoffs?.filter((h) => h.from === room && h.id !== running?.id) ?? [];
  // 续办后，只在最近一次回执下展示完整往来。历史消息滚出窗口后仍可补充。
  const latest = new Map<number, World['messages'][number]>();
  for (const m of thread) {
    if (m.role !== 'owner' && m.handoffId !== undefined) latest.set(m.handoffId, m);
  }
  const linked = new Map<World['messages'][number], Handoff>();
  const waiting: Handoff[] = [];
  const history: Handoff[] = [];
  for (const item of items) {
    const message = latest.get(item.id);
    if (message) linked.set(message, item);
    else if (item.status === 'waiting') waiting.push(item);
    else history.push(item);
  }
  return { running, linked, waiting, history };
}

export function HandoffHistory({
  items,
  w,
  onSelect,
}: {
  items: Handoff[];
  w: WorldView;
  onSelect: (id: number, trigger: HTMLButtonElement) => void;
}) {
  const t = useWords();
  if (!items.length) return null;
  return (
    <details className="lw-handoff-history">
      <summary>{t('handoffHistory', { n: items.length })}</summary>
      {items.map((item) => (
        <Fragment key={item.id}>
          <HandoffCard item={item} w={w} />
          {item.proposalId !== undefined && (
            <ProposalCard
              p={w.projects.find((p) => p.id === item.proposalId)}
              closed={w.closed}
              onSelect={onSelect}
            />
          )}
        </Fragment>
      ))}
    </details>
  );
}

export function HandoffDraft({
  id,
  item,
  hasImage,
  cancel,
}: {
  id: number;
  item: Handoff | undefined;
  hasImage: boolean;
  cancel: () => void;
}) {
  const t = useWords();
  return (
    <div data-handoff-draft={id}>
      <Reply size={15} aria-hidden />
      <b>{t('handoffReply', { id })}</b>
      <span>
        {!item
          ? t('handoffUnavailable')
          : hasImage
            ? t('handoffNoImages')
            : plainChatText(item.letters.at(-1)?.content ?? '')}
      </span>
      <button data-handoff-cancel="" aria-label={t('handoffCancel')} onClick={cancel}>
        <X size={15} aria-hidden />
      </button>
    </div>
  );
}

export function HandoffCard({
  item,
  w,
  disabled,
  reply,
  standalone,
}: {
  item: Handoff;
  w: WorldView;
  disabled?: boolean;
  reply?: (id: number) => void;
  standalone?: boolean;
}) {
  const t = useWords();
  const { id, from, to, letters, kind, status } = item;
  const name = (role: Letter['from']) => {
    const label = w.people.find((p) => p.role === role)?.name;
    return label ? t('handoffPerson', { name: label, role: t(role) }) : t(role);
  };
  const waiting = status === 'waiting';
  const running = item === w.task?.handoff;
  const failed = running && w.task?.failed;
  const latest = letters.at(-1);
  const state = failed
    ? 'handoffFailed'
    : waiting && w.closed
      ? 'handoffClosed'
      : status === 'done' && kind === 'proposal' && !item.proposalId
        ? 'handoffNoDraft'
        : labels[status];
  return (
    <article
      className="lw-handoff"
      data-handoff={id}
      data-status={status}
      data-handoff-pending={running || undefined}
    >
      <details>
        <summary>
          <img src={mail} width="28" alt="" />
          <span>
            <b>{t(kind === 'proposal' ? 'handoffProposal' : 'handoffConsult', { id })}</b>
            <small>
              {name(from)} → {name(to)}
            </small>
          </span>
          <span className="lw-handoff-state">
            {running && !failed && <TeamReplyDots />}
            {t(state)}
          </span>
          <ChevronDown size={16} aria-hidden />
        </summary>
        <ol>
          {letters.map((letter, index) => (
            <li key={index} data-handoff-letter={letter.from}>
              <small>
                {t('day', { n: letter.day })} · {name(letter.from)} → {name(letter.to)}
              </small>
              <div className="lw-im-bubble">
                <ChatMarkdown text={letter.content} />
              </div>
            </li>
          ))}
        </ol>
      </details>
      {latest && (running || (standalone && waiting)) && (
        <p className="lw-handoff-latest">{plainChatText(latest.content)}</p>
      )}
      {waiting && !running && !w.closed && reply && (
        <button data-handoff-reply={id} disabled={disabled} onClick={() => reply(id)}>
          <Reply size={14} aria-hidden />
          {t('handoffReply', { id })}
        </button>
      )}
    </article>
  );
}
