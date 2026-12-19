import { useState } from 'react';
import { ChevronDown, ChevronUp, ThumbsUp } from 'lucide-react';
import { useWords } from '../../../panels';
import { aiComments } from './ai';
import { cultureComments } from './culture';
import { lifeComments } from './life';
import { apartmentComments } from './apartment';
import { fanComments } from './fandom';
import { socialComments } from './social';
import { tutorialComments } from './tutorials';
import type { Discussions, Thread } from './types';
import './discussion.css';

const discussions: Discussions = {
  ...aiComments,
  ...cultureComments,
  ...lifeComments,
  ...apartmentComments,
  ...fanComments,
  ...socialComments,
  ...tutorialComments,
};

export function VideoAvatar({ index }: { index: number }) {
  return (
    <span
      aria-hidden="true"
      className="bv-avatar"
      style={{ backgroundPosition: (index % 6) * 20 + '% ' + Math.floor(index / 6) * 20 + '%' }}
    />
  );
}

function avatarPositions(threads: readonly Thread[], authorAvatar: number) {
  // 排序前分配头像，同一个人在楼中楼和主评论中保持一致。
  const names = new Set(
    threads.flatMap(([name, , , , replies]) => [name, ...(replies ?? []).map(([by]) => by)]),
  );
  names.delete('UP');
  const positions = new Map([['UP', authorAvatar]]);
  for (const name of names) positions.set(name, (authorAvatar + positions.size * 7) % 36);
  return positions;
}

type Person = { author: string; avatars: ReadonlyMap<string, number> };

function Comment({
  message,
  author,
  avatars,
  pinned,
  reply,
}: Person & { message: Thread; pinned?: boolean; reply?: boolean }) {
  const t = useWords();
  const [name, age, likes, text] = message;
  const up = name === 'UP';
  const index = avatars.get(name) ?? 0;
  const level = up ? 6 : 2 + (index % 5);
  const ago =
    age < 60
      ? t('bvMinutes', { n: age })
      : age < 1440
        ? t('bvHours', { n: Math.floor(age / 60) })
        : t('bvDays', { n: Math.floor(age / 1440) });
  return (
    <div className="bv-comment" data-reply={reply}>
      <VideoAvatar index={index} />
      <div>
        <div className="bv-byline" data-up={up}>
          {up ? author : name}
          <span className="bv-level" data-level={level}>
            LV{level}
          </span>
          {up && <span className="bv-up">UP</span>}
        </div>
        <p>
          {pinned && <span className="bv-pinned">{t('bvPinned')}</span>}
          {text}
        </p>
        <div className="bv-comment-meta">
          <span>{ago}</span>
          <span title={t('bvLikes')}>
            <ThumbsUp size={14} />
            {likes.toLocaleString()}
          </span>
        </div>
      </div>
    </div>
  );
}

function CommentThread({
  thread,
  pinned,
  ...person
}: Person & { thread: Thread; pinned?: boolean }) {
  const t = useWords();
  const [open, setOpen] = useState(false);
  const replies = thread[4] ?? [];
  return (
    <li className="bv-thread" data-thread={thread[0]} data-pinned={pinned}>
      <Comment {...person} message={thread} pinned={!!pinned} />
      {!!replies.length && (
        <div className="bv-replies">
          {(open ? replies : replies.slice(0, 1)).map((reply, i) => (
            <Comment key={i} {...person} message={reply} reply />
          ))}
          {replies.length > 1 && (
            <button aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? (
                <>
                  {t('bvCollapse')}
                  <ChevronUp size={14} />
                </>
              ) : (
                <>
                  {t('bvExpand', { n: replies.length })}
                  <ChevronDown size={14} />
                </>
              )}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function Discussion({
  videoId,
  author,
  avatar,
}: {
  videoId: string;
  author: string;
  avatar: number;
}) {
  const t = useWords();
  const [latest, setLatest] = useState(false);
  const threads = discussions[videoId];
  if (!threads?.length) return null;
  const [pinned, ...others] = threads;
  const avatars = avatarPositions(threads, avatar);
  const total = threads.reduce((n, thread) => n + 1 + (thread[4]?.length ?? 0), 0);
  others.sort((a, b) => (latest ? a[1] - b[1] : b[2] - a[2]));
  return (
    <section className="bv-discussion" data-discussion={videoId}>
      <div className="bv-sort">
        <h3>
          {t('bvComments')}
          <span>{total}</span>
        </h3>
        <button data-sort="top" aria-pressed={!latest} onClick={() => setLatest(false)}>
          {t('bvTop')}
        </button>
        <button data-sort="recent" aria-pressed={latest} onClick={() => setLatest(true)}>
          {t('netNew')}
        </button>
      </div>
      <ul>
        {pinned && <CommentThread thread={pinned} author={author} avatars={avatars} pinned />}
        {others.map((thread) => (
          <CommentThread key={thread[0]} thread={thread} author={author} avatars={avatars} />
        ))}
      </ul>
    </section>
  );
}
