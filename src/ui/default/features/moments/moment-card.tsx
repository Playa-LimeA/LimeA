import { useRef, useState } from 'react';
import { Heart, MessageCircle, Send, X } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import type { CharacterSummary } from '../../../../shared/contracts/character-library';
import {
  userId,
  type MomentPost,
  type Actor,
  type MomentReplyNotice,
} from '../../../../shared/contracts/moments';
import type { MomentsWrite } from './use-moments';
import { MomentMentionInput, selectedMomentMentions } from './moment-mention-input';

export function MomentCard({
  post,
  user,
  avatarUrl,
  cards,
  members,
  write,
  busy,
}: {
  post: MomentPost;
  user: Actor;
  avatarUrl: string | null;
  cards: CharacterSummary[];
  members: CharacterSummary[];
  write(request: MomentsWrite): Promise<boolean>;
  busy: boolean;
}) {
  const { t, i18n } = useTranslation('shell');
  const [expanded, setExpanded] = useState(false);
  const [replyTo, setReplyTo] = useState<{ actor: Actor; id: string } | null>();
  const [draft, setDraft] = useState('');
  const [mentionIds, setMentionIds] = useState<string[]>([]);
  const attempt = useRef<{ payload: string; id: string } | null>(null);
  const reduceMotion = useReducedMotion();
  const mine = post.likes.some((actor) => actor.id === userId);
  const name = (actor: Actor) => (actor.id === userId ? user.name : actor.name);
  function avatar(actor: Actor, small = false) {
    const url =
      actor.id === userId
        ? avatarUrl
        : characterAvatarUrl({
            mode: 'custom',
            avatar: cards.find((card) => card.characterId === actor.id)?.avatar ?? null,
          });
    return (
      <CharacterAvatar
        className={small ? 'mom-avatar tiny' : 'mom-avatar'}
        src={url ?? null}
        fallback={name(actor).slice(0, 1)}
      />
    );
  }
  const minutes = Math.max(0, Math.round((Date.now() - post.at) / 60000));
  const relative = new Intl.RelativeTimeFormat(i18n.language, { numeric: 'auto' });
  const time =
    minutes < 1
      ? relative.format(0, 'second')
      : minutes < 60
        ? relative.format(-minutes, 'minute')
        : minutes < 1440
          ? relative.format(-Math.floor(minutes / 60), 'hour')
          : new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' }).format(
              post.at,
            );
  const latest = expanded ? post.replies : post.replies.slice(-2);
  const names = new Intl.ListFormat(i18n.language, { style: 'short', type: 'conjunction' }).format(
    post.likes.slice(0, 2).map(name),
  );
  async function reply() {
    if (busy || !draft.trim() || draft.length > 500) return;
    const mentions = selectedMomentMentions(members, mentionIds, draft).slice(0, 16);
    const payload = JSON.stringify([replyTo?.id, draft, mentions]);
    if (attempt.current?.payload !== payload)
      attempt.current = { payload, id: crypto.randomUUID() };
    if (
      !(await write({
        op: 'comment',
        id: attempt.current.id,
        postId: post.id,
        text: draft,
        replyTo: replyTo?.id,
        mentions,
      }))
    )
      return;
    attempt.current = null;
    setDraft('');
    setMentionIds([]);
    setExpanded(true);
    setReplyTo(undefined);
  }
  function renderNotice(notice: MomentReplyNotice) {
    return (
      <div key={notice.id} className="mom-comment mom-reply-notice">
        <span role="status">{t(`moments.replyNotice.${notice.state}`, { name: notice.name })}</span>
        {notice.retryable && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void write({ op: 'retry-reply', postId: post.id, reactionId: notice.id })
            }
          >
            {t('moments.retryReply')}
          </button>
        )}
      </div>
    );
  }
  return (
    <article className="mom-post" aria-label={name(post.author)}>
      <header>
        {avatar(post.author)}
        <div>
          <strong>{name(post.author)}</strong>
          <time dateTime={new Date(post.at).toISOString()}>{time}</time>
        </div>
      </header>
      <p className="mom-post-text">{post.text}</p>
      <div className="mom-actions">
        <button
          className="mom-action"
          type="button"
          aria-pressed={mine}
          aria-label={t(mine ? 'moments.unlike' : 'moments.likeAction')}
          disabled={busy}
          onClick={() => void write({ op: 'like', postId: post.id, liked: !mine })}
        >
          <motion.span
            key={String(mine)}
            initial={mine && !reduceMotion ? { scale: 0.78 } : false}
            animate={{ scale: 1 }}
          >
            <ScrapbookIcon
              name={mine ? 'heart-liked' : 'heart'}
              fallback={Heart}
              fill={mine ? 'currentColor' : 'none'}
            />
          </motion.span>
          {t('moments.likeAction')}
        </button>
        <button
          type="button"
          className="mom-action"
          aria-expanded={replyTo !== undefined}
          disabled={busy}
          onClick={() => setReplyTo(replyTo === undefined ? null : undefined)}
        >
          <ScrapbookIcon name="comment" fallback={MessageCircle} />
          {t('moments.addComment')}
        </button>
      </div>
      {(post.likes.length > 0 || post.replies.length > 0 || !!post.replyNotices?.length) && (
        <div className="mom-thread">
          {post.likes.length > 0 && (
            <div className="mom-liked">
              <div className="mom-avatar-stack" aria-hidden="true">
                {post.likes.slice(0, 3).map((actor) => (
                  <span key={actor.id}>{avatar(actor, true)}</span>
                ))}
              </div>
              <span>
                {t(post.likes.length > 2 ? 'moments.alsoLiked' : 'moments.liked', {
                  names,
                  count: post.likes.length,
                })}
              </span>
            </div>
          )}
          {post.replies.length > 2 && (
            <button className="mom-more" onClick={() => setExpanded(!expanded)}>
              {t(expanded ? 'moments.collapse' : 'moments.showMore', {
                count: post.replies.length,
              })}
            </button>
          )}
          {latest.map((comment) => (
            <div key={comment.id} className="mom-comment">
              <button
                type="button"
                disabled={busy}
                title={t('moments.respondTo', { name: name(comment.author) })}
                onClick={() => setReplyTo({ actor: comment.author, id: comment.id })}
              >
                {name(comment.author)}
              </button>
              {comment.target && (
                <>
                  {' '}
                  <span>{t('moments.reply')}</span> <b>{name(comment.target)}</b>
                </>
              )}
              <span className="mom-comment-separator"> · </span>
              {comment.text}
              {comment.replyNotices?.map(renderNotice)}
            </div>
          ))}
          {post.replyNotices?.map(renderNotice)}
        </div>
      )}
      {replyTo !== undefined && (
        <div className="mom-reply-box">
          <MomentMentionInput
            key={replyTo?.id ?? 'root'}
            members={members}
            ids={mentionIds}
            onIdsChange={setMentionIds}
            text={draft}
            onTextChange={setDraft}
            autoFocus
            rows={1}
            maxLength={500}
            label={t('moments.replyPlaceholder')}
            placeholder={
              replyTo
                ? t('moments.respondTo', { name: name(replyTo.actor) })
                : t('moments.replyPlaceholder')
            }
            disabled={busy}
          />
          <button
            className="mom-icon"
            disabled={busy || !draft.trim() || draft.length > 500}
            aria-label={t('moments.sendReply')}
            onClick={() => void reply()}
          >
            <ScrapbookIcon name="send-message" fallback={Send} />
          </button>
          <button
            className="mom-icon"
            aria-label={t('moments.cancel')}
            disabled={busy}
            onClick={() => setReplyTo(undefined)}
          >
            <X />
          </button>
        </div>
      )}
    </article>
  );
}
