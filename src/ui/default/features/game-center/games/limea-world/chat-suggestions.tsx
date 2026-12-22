import { ArrowDownLeft } from 'lucide-react';
import type { ChatRoom, WorldView } from '../../../../../../shared/games/limea-world/world';
import type { chatTopics } from './chat-topics';
import { meetingSummary } from './meeting-summary';
import { useWords } from './panels';
import { picture } from './pack';

const idea = picture('icons/ideas.svg');
const project = picture('icons/studio.svg');
const market = picture('icons/news.svg');
const cash = picture('icons/cash.svg');
const book = picture('icons/history.svg');
const teamArt = picture('meeting-team.webp');

const icons = { idea, project, market, money: cash };

export function Workload({ w }: { w: WorldView }) {
  const t = useWords();
  const ideas = w.projects.filter((p) => p.status === 'idea').length;
  const active = w.projects.filter((p) => p.status === 'active');
  const tomorrow = active.filter((p) => p.due === w.day + 1).length;
  return (
    <small>
      {t('chatIdeas', { n: ideas })} ·{' '}
      {tomorrow ? t('chatTomorrow', { n: tomorrow }) : t('chatActive', { n: active.length })}
    </small>
  );
}

export function MeetingWelcome({ w }: { w: WorldView }) {
  const t = useWords();
  return (
    <div className="lw-im-welcome" data-meeting-welcome="">
      <img alt="" src={teamArt} width="1983" height="793" draggable={false} />
      <h2>{t('chatWelcome')}</h2>
      <Workload w={w} />
    </div>
  );
}

export function Suggestions({
  meeting,
  topics,
  pick,
}: {
  meeting: boolean;
  topics: ReturnType<typeof chatTopics>;
  pick: (text: string) => void;
}) {
  return (
    <div className={meeting ? 'lw-im-topics' : 'lw-im-followups'}>
      {topics.map(({ kind, text, label }) => {
        return (
          <button
            key={label}
            title={text}
            data-topic-prompt={meeting || undefined}
            data-followup={!meeting || undefined}
            onClick={() => pick(text)}
          >
            {meeting && <img src={icons[kind]} alt="" width="23" />}
            <span>{label}</span>
            {meeting && <ArrowDownLeft size={15} aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}

export function MeetingRecap({ w, name }: { w: WorldView; name: (role: ChatRoom) => string }) {
  const t = useWords();
  const summary = meetingSummary(w.messages);
  if (!summary) return null;
  return (
    <section className="lw-im-summary" data-meeting-summary="">
      <div>
        <img src={book} alt="" width="20" />
        <b>{t('chatSummary')}</b>
        <small data-meeting-subject="" title={summary.subject}>
          {summary.subject}
        </small>
      </div>
      <ul>
        {summary.notes.map(({ role, text }) => (
          <li key={role}>
            <b title={name(role)}>{name(role)}</b>
            <span>{text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
