import { useState } from 'react';
import { ArrowLeft, ArrowDownUp, ChevronDown, ChevronUp, ThumbsUp } from 'lucide-react';
import { useWords } from '../../panels';
import type { Entry } from '../feed';
import type { Browser } from '../browser';
import { videoEntries } from '../blibili/catalog';
import { boardOf, boards, replyCount } from './catalog';
import { Person, Pictures, PostAuthor, Stats } from './posts';
import type { Floor, Seed } from './types';

function FloorPost({ floor, number, author }: { floor: Floor; number: number; author: string }) {
  const t = useWords();
  const [open, setOpen] = useState(false);
  const [user, text, likes, replies] = floor;
  const owner = user === '楼主' || user === author;
  return (
    <section data-floor={number} data-owner={owner} className="tb-floor">
      <div className="tb-person">
        <Person name={owner ? author : user} owner={owner} />
        <small>{t('tbFloor', { n: number })}</small>
      </div>
      <div className="tb-answer">
        <p>{text}</p>
        <div className="tb-actions">
          {replies?.length ? (
            <button data-toggle-replies aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              {open ? t('bvCollapse') : t('tbNested', { n: replies.length })}
            </button>
          ) : null}
          <span title={t('bvLikes')}>
            <ThumbsUp size={14} />
            {likes}
          </span>
        </div>
        {open && (
          <div className="tb-nested">
            {replies?.map(([by, body], i) => {
              const op = by === '楼主' || by === author;
              return (
                <p key={i} data-reply>
                  <b>{op ? author : by}</b>
                  {op && <span className="tb-owner">{t('tbOwner')}</span>} {body}
                </p>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

function Floors({ thread }: { thread: Seed }) {
  const t = useWords();
  const [only, setOnly] = useState(false);
  const [reverse, setReverse] = useState(false);
  const all = thread.floors.map((floor, i) => ({ floor, number: i + 2 }));
  const byOwner = all.filter(({ floor }) => floor[0] === '楼主' || floor[0] === thread.author);
  const shown = only ? byOwner : all;
  if (reverse) shown.reverse();
  return (
    <div className="tb-panel tb-floors" data-floors>
      <div className="tb-floor-head">
        <h3>
          {t('tbReplies')} <small>{replyCount(thread)}</small>
        </h3>
        {byOwner.length > 0 && (
          <button data-only-owner aria-pressed={only} onClick={() => setOnly(!only)}>
            {t('tbOnly')}
          </button>
        )}
        <button data-reverse aria-pressed={reverse} onClick={() => setReverse(!reverse)}>
          <ArrowDownUp size={14} />
          {reverse ? t('tbForward') : t('tbReverse')}
        </button>
      </div>
      {shown.map(({ floor, number }) => (
        <FloorPost key={number} number={number} floor={floor} author={thread.author} />
      ))}
    </div>
  );
}

export function Thread({ item, browser }: { item: Entry; browser: Browser }) {
  const t = useWords();
  const board = boardOf(item);
  const thread = item.thread;
  const video =
    thread?.video === undefined
      ? undefined
      : videoEntries.find((v) => v.id === 'guide-' + thread.video);
  return (
    <div className="tb-main" data-article={item.id}>
      <article className="tb-panel tb-article">
        <div className="tb-trail">
          <button
            onClick={() => (browser.canBack ? browser.step(-1) : browser.go({ site: 'forum' }))}
          >
            <ArrowLeft size={16} />
            {t('netBack')}
          </button>
          <button
            className="tb-source"
            onClick={() => browser.go({ site: 'forum', filter: board })}
          >
            {t(boards[board])}
          </button>
        </div>
        <h2>{item.title}</h2>
        <PostAuthor item={item} detail />
        {item.body !== item.title && <p>{item.body}</p>}
        {thread?.images && <Pictures images={thread.images} detail />}
        {video && (
          <button
            className="tb-reference"
            data-video-link={video.id}
            onClick={() => browser.go({ site: 'video', article: video.id })}
          >
            <img src={video.video.image} alt="" />
            <span>
              <small>{t('tbAttached')} · Blibili</small>
              <b>{video.title}</b>
            </span>
          </button>
        )}
        {thread && <Stats thread={thread} />}
      </article>
      {thread && <Floors thread={thread} />}
    </div>
  );
}
