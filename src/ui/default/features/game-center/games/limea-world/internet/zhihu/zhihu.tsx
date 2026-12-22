import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Flame,
  MessageCircle,
  Triangle,
} from 'lucide-react';
import { Brand, useWords } from '../../panels';
import { sites, type Browser, type PublicWorld } from '../browser';
import type { Entry } from '../feed';
import { SiteMatches } from '../use-world-search';
import { VideoAvatar } from '../blibili/comments/discussion';
import { useReaction } from '../reactions';
import { topics, type Answer, type QuestionInfo } from './catalog';
import './zhihu.css';
import { picture } from '../../pack';

const classroom = picture('internet/zhihu/class.webp');

type Props = { browser: Browser; entries: Entry[]; world: PublicWorld; search: ReactNode };
type Question = Entry & { question: QuestionInfo };
const isQuestion = (e: Entry): e is Question => !!e.question;
const count = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
const tabs = { all: 'netPopular', hot: 'zhiRank', live: 'zhiLive', own: 'netUser' } as const;
// 正文和评论的展开位置跟随对应的历史页面。
const positions = new WeakMap<Browser['page'], number>();
type Reading = { expanded: boolean; comments: boolean };
const reading = new WeakMap<Browser['page'], Map<Answer, Reading>>();

function Header({ browser, world, search }: Omit<Props, 'entries'>) {
  const t = useWords();
  const { page, go } = browser;
  const active = page.filter && Object.hasOwn(tabs, page.filter) ? page.filter : 'all';
  return (
    <header className="zhi-header">
      <div className="zhi-wrap">
        <button className="zhi-logo" onClick={() => go({ site: 'question' })}>
          <span className="wn-mark" data-mark="question" aria-hidden="true" />
          {sites.question.name}
        </button>
        <nav>
          {Object.entries(tabs).map(([id, label]) => (
            <button
              key={id}
              data-topic={id}
              aria-pressed={!page.query && !page.article && active === id}
              onClick={() => go({ site: 'question', filter: id })}
            >
              {t(label)}
            </button>
          ))}
        </nav>
        {search}
        <Brand name={world.company} />
      </div>
    </header>
  );
}

function Actions({ answer, open, toggle }: { answer: Answer; open: boolean; toggle: () => void }) {
  const t = useWords();
  const { vote, mark } = useReaction(answer);
  return (
    <div className="zhi-actions">
      <button className="zhi-vote" data-zhi-vote aria-pressed={vote === 1} onClick={() => mark(1)}>
        <Triangle size={12} fill="currentColor" />
        {t(vote === 1 ? 'zhiUpDone' : 'zhiUp')} {count.format(answer.votes + Number(vote === 1))}
      </button>
      <button
        className="zhi-vote zhi-down"
        aria-label={t('zhiDown')}
        aria-pressed={vote === -1}
        onClick={() => mark(-1)}
      >
        <Triangle size={12} fill="currentColor" />
      </button>
      <button data-zhi-comments aria-expanded={open} onClick={toggle}>
        <MessageCircle size={16} />
        {open ? t('zhiHide') : t('zhiReplies', { n: answer.comments.length })}
      </button>
    </div>
  );
}

function AnswerBlock({
  item,
  answer,
  browser,
  detail = false,
}: {
  item: Question;
  answer: Answer;
  browser: Browser;
  detail?: boolean;
}) {
  const t = useWords();
  const { page, go } = browser;
  const [{ expanded, comments }, setReading] = useState(
    () => reading.get(page)?.get(answer) ?? { expanded: detail, comments: false },
  );
  const [image, setImage] = useState(
    item.question.answers[0] === answer ? item.question.image : undefined,
  );
  function update(next: Reading) {
    const state = reading.get(page) ?? new Map<Answer, Reading>();
    state.set(answer, next);
    reading.set(page, state);
    setReading(next);
  }
  return (
    <div className="zhi-answer" data-answer={answer.author}>
      {expanded ? (
        <>
          <div className="zhi-author">
            <VideoAvatar index={answer.avatar} />
            <b>{answer.author}</b>
            <span>{answer.bio}</span>
          </div>
          {image && (
            <img className="zhi-photo" src={image} onError={() => setImage(undefined)} alt="" />
          )}
          <p>{answer.body}</p>
        </>
      ) : (
        <button
          className="zhi-excerpt"
          data-zhi-expand
          aria-expanded={false}
          onClick={() => update({ expanded: true, comments })}
        >
          {image && <img src={image} onError={() => setImage(undefined)} alt="" />}
          <span>
            <span className="zhi-snippet">
              {answer.author}：{answer.body}
            </span>
            <span className="zhi-more">
              {t('zhiFull')}
              <ChevronDown size={15} />
            </span>
          </span>
        </button>
      )}
      <div className="zhi-row">
        <Actions
          answer={answer}
          open={comments}
          toggle={() => update({ expanded, comments: !comments })}
        />
        {!detail && (
          <>
            <button
              className="zhi-to-detail"
              onClick={() => go({ site: 'question', article: item.id })}
            >
              {t('zhiAnswers', { n: item.question.answers.length })}
              <ChevronRight size={15} />
            </button>
            {expanded && (
              <button
                data-zhi-expand
                aria-expanded
                onClick={() => update({ expanded: false, comments })}
              >
                {t('zhiLess')}
                <ChevronUp size={15} />
              </button>
            )}
          </>
        )}
      </div>
      {comments && (
        <div className="zhi-comments" data-zhi-replies>
          {answer.comments.map(([name, text]) => (
            <p key={name}>
              <b>{name}</b>
              {text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

function QuestionPage({ item, browser }: { item: Question; browser: Browser }) {
  const t = useWords();
  const { topic, prompt, answers, views } = item.question;
  return (
    <div data-article={item.id}>
      <article className="zhi-panel zhi-question">
        <button className="zhi-tag" onClick={() => browser.go({ site: 'question', filter: topic })}>
          {t(topics[topic])}
        </button>
        <h2>{item.title}</h2>
        <p>{prompt}</p>
        <span>
          {t('zhiViews')} {count.format(views)}
        </span>
      </article>
      <section className="zhi-panel zhi-detail">
        <h3>{t('zhiAnswers', { n: answers.length })}</h3>
        {answers.map((answer) => (
          <AnswerBlock key={answer.author} item={item} answer={answer} browser={browser} detail />
        ))}
      </section>
    </div>
  );
}

function CompanyQuestion({
  item,
  browser,
  detail = false,
}: {
  item: Entry;
  browser: Browser;
  detail?: boolean;
}) {
  const t = useWords();
  const image = item.post?.image;
  const open = () => browser.go({ site: 'question', article: item.id });
  return (
    <article className={detail ? 'zhi-panel zhi-question' : undefined} data-question={item.id}>
      {detail ? (
        <h2>{item.title}</h2>
      ) : (
        <button className="zhi-title" data-entry={item.id} onClick={open}>
          {item.title}
        </button>
      )}
      <div className="zhi-answer">
        {detail ? (
          <>
            <div className="zhi-author">
              <Brand name={item.author} />
              <b>{item.author}</b>
              <span>{t('day', { n: item.day })}</span>
            </div>
            {image && <img className="zhi-photo" src={image} alt={item.title} />}
            {item.body !== item.title && <p>{item.body}</p>}
          </>
        ) : (
          <button className="zhi-excerpt" onClick={open}>
            {image && <img src={image} alt="" />}
            <span>
              {item.body !== item.title && <span className="zhi-snippet">{item.body}</span>}
              <span className="zhi-more">
                {item.author} · {t('day', { n: item.day })} <ChevronRight size={15} />
              </span>
            </span>
          </button>
        )}
      </div>
    </article>
  );
}

function Listing({
  browser,
  entries,
  hot,
}: Pick<Props, 'browser' | 'entries'> & { hot: Question[] }) {
  const t = useWords();
  const { page, go } = browser;
  const { filter = 'all', query } = page;
  const matches = useContext(SiteMatches);
  function visible() {
    if (query) return matches;
    if (filter === 'hot') return hot;
    if (filter === 'live') return entries.filter((entry) => entry.day);
    if (filter === 'own') return entries.filter((entry) => entry.post);
    if (filter !== 'all') return entries.filter((entry) => entry.question?.topic === filter);
    const questions: Entry[] = entries.filter(isQuestion);
    const live = entries.filter((entry) => entry.day);
    live
      .slice(0, 3)
      .forEach((entry, i) => questions.splice(i === 0 && entry.post ? 0 : 2 + i * 5, 0, entry));
    return questions;
  }
  const list = visible();
  return (
    <section className="zhi-panel zhi-list">
      {query ? (
        <h3>
          {t('netFind')} · {query}
        </h3>
      ) : filter === 'live' || filter === 'hot' || filter === 'own' ? (
        <h3>{filter === 'hot' ? t('zhiTrending') : t(tabs[filter])}</h3>
      ) : (
        <nav className="zhi-topics">
          {Object.entries({ all: 'all', ...topics } as const).map(([id, label]) => (
            <button
              data-topic={id === 'all' ? undefined : id}
              aria-pressed={filter === id}
              key={id}
              onClick={() => go({ site: 'question', filter: id })}
            >
              {t(label)}
            </button>
          ))}
        </nav>
      )}
      {list.map((entry, i) =>
        isQuestion(entry) ? (
          <article key={entry.id} data-question={entry.id}>
            <button
              className="zhi-title"
              data-entry={entry.id}
              onClick={() => go({ site: 'question', article: entry.id })}
            >
              {filter === 'hot' && <span className="zhi-index">{i + 1}</span>}
              {entry.title}
            </button>
            <AnswerBlock item={entry} answer={entry.question.answers[0]} browser={browser} />
          </article>
        ) : entry.post ? (
          <CompanyQuestion key={entry.id} item={entry} browser={browser} />
        ) : (
          <article key={entry.id}>
            <button
              className="zhi-title"
              data-entry={entry.id}
              onClick={() => go({ site: entry.site, article: entry.id })}
            >
              {entry.title}
              <ArrowUpRight size={16} />
            </button>
            <small>
              {sites[entry.site].name} ·{' '}
              {entry.author !== sites[entry.site].name && entry.author + ' · '}
              {t('day', { n: entry.day })}
            </small>
          </article>
        ),
      )}
      {!list.length && (
        <p className="zhi-empty">
          {filter === 'own' ? t('netNoPosts') : filter === 'live' ? t('zhiEmpty') : t('netNone')}
        </p>
      )}
    </section>
  );
}

function Rail({
  browser,
  hot,
  item,
}: {
  browser: Browser;
  hot: Question[];
  item: Question | undefined;
}) {
  const t = useWords();
  const [failed, setFailed] = useState(false);
  const picks = item
    ? hot
        .filter((entry) => entry !== item)
        .sort(
          (a, b) =>
            Number(b.question.topic === item.question.topic) -
            Number(a.question.topic === item.question.topic),
        )
    : hot;
  return (
    <aside>
      <section className="zhi-panel zhi-rank">
        <h3>
          <Flame size={19} fill="currentColor" />
          {t(item ? 'zhiRelated' : 'zhiTrending')}
        </h3>
        {picks.slice(0, 6).map((entry, i) => (
          <button
            key={entry.id}
            data-zhi-rank={i + 1}
            title={entry.title}
            onClick={() => browser.go({ site: 'question', article: entry.id })}
          >
            <i>{i + 1}</i>
            <span>{entry.title}</span>
          </button>
        ))}
      </section>
      {!browser.page.query && !failed && (
        <div className="zhi-class" data-ad-slot="zhihu-sidebar" data-product="zhihu-photo-class">
          <img src={classroom} alt="" onError={() => setFailed(true)} />
          <small>{t('bvAd')}</small>
          <strong>{t('zhiAdBrand')}</strong>
          <b>{t('zhiAdTitle')}</b>
          <span>{t('zhiAdCopy')}</span>
        </div>
      )}
    </aside>
  );
}

export function Zhihu({ browser, entries, world, search }: Props) {
  const t = useWords();
  const { page } = browser;
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const surface = root.current?.closest('.wn-surface');
    if (!surface) return;
    surface.scrollTop = positions.get(page) ?? 0;
    return () => {
      positions.set(page, surface.scrollTop);
    };
  }, [page]);
  const hot = entries.filter(isQuestion).sort((a, b) => b.question.views - a.question.views);
  const item = page.article ? hot.find((entry) => entry.id === page.article) : undefined;
  const post = page.article
    ? entries.find((entry) => entry.post && entry.id === page.article)
    : undefined;
  return (
    <div className="zhi-site" ref={root} data-website="question">
      <Header browser={browser} world={world} search={search} />
      <div className="zhi-wrap zhi-layout">
        {item ? (
          <QuestionPage browser={browser} item={item} />
        ) : post ? (
          <div data-article={post.id}>
            <CompanyQuestion item={post} browser={browser} detail />
          </div>
        ) : page.article ? (
          <div className="zhi-panel zhi-empty">
            <p>{t('zhiMissing')}</p>
            <button onClick={() => browser.go({ site: 'question' })}>{t('zhiHome')}</button>
          </div>
        ) : (
          <Listing browser={browser} entries={entries} hot={hot} />
        )}
        <Rail browser={browser} hot={hot} item={item} />
      </div>
    </div>
  );
}
