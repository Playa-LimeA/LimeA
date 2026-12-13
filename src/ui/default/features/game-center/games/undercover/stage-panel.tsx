import { Check, CircleSlash, GripHorizontal, Scale, UserX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { UndercoverLogEntry } from '../../../../../../shared/games/undercover/view';
import { SeatAvatar } from './cast';
import type { PresentedGame, SeatActor } from './match-client';
import { useDraggable } from './use-draggable';

const POSITION_KEY = 'limea.gameCenter.undercover.panelPosition';

type VoteEntry = Extract<UndercoverLogEntry, { kind: 'vote' }>;
type LineEntry = Extract<UndercoverLogEntry, { kind: 'describe' | 'statement' | 'tie' }>;

/** 本轮里属于当前阶段的记录。重投只算平票之后的票。 */
function stageEntries(game: PresentedGame) {
  const round = game.log.filter((entry) => entry.round === game.round);
  if (game.stage === 'vote' || game.stage === 'revote') {
    const tiedAt = round.findIndex((entry) => entry.kind === 'tied');
    const scoped =
      game.stage === 'revote'
        ? round.slice(tiedAt + 1)
        : tiedAt >= 0
          ? round.slice(0, tiedAt + 1)
          : round;
    return {
      votes: scoped.filter((entry): entry is VoteEntry => entry.kind === 'vote'),
      result: scoped.find(
        (entry) => entry.kind === 'out' || entry.kind === 'none' || entry.kind === 'tied',
      ),
    };
  }
  const kind = game.stage;
  return {
    lines: round.filter((entry): entry is LineEntry => entry.kind === kind),
  };
}

/**
 * 左上角常驻卡片：只看当前阶段。描述、发言阶段按顺序列出谁说了什么、谁正在说、
 * 谁还没轮到；投票阶段列出每个人投给了谁。完整记录在顶部的“本局记录”里。
 */
export function StagePanel({ game, seats }: { game: PresentedGame; seats: readonly SeatActor[] }) {
  const { t } = useTranslation('shell');
  const drag = useDraggable(POSITION_KEY);
  const seat = (id: string) => seats.find((item) => item.id === id);
  const beat = game.beat;
  const current =
    beat.type === 'thinking' || beat.type === 'line'
      ? beat.seat
      : beat.type === 'await' && game.stage !== 'vote' && game.stage !== 'revote'
        ? game.userSeat
        : undefined;
  const entries = stageEntries(game);

  let body;
  if (entries.votes) {
    const voters =
      game.voters.length > 0
        ? game.voters
        : game.alive.filter((id) => game.stage === 'vote' || !game.tied.includes(id));
    const cast = new Map(entries.votes.map((entry) => [entry.seat, entry]));
    body = (
      <ol className="uc-panel-list">
        {voters.map((id) => {
          const voter = seat(id);
          if (!voter) return null;
          const vote = cast.get(id);
          const target = vote?.target ? seat(vote.target) : undefined;
          const waiting = !vote;
          return (
            <li data-state={waiting ? 'waiting' : 'done'} key={id}>
              <SeatAvatar seat={voter} size="sm" />
              <span className="uc-panel-name">{voter.name}</span>
              <span className="uc-panel-vote">
                {waiting ? (
                  id === game.userSeat && beat.type === 'await' ? (
                    <em data-tone="you">{t('gameCenter.undercover.panel.yourVote')}</em>
                  ) : (
                    <em>{t('gameCenter.undercover.panel.voting')}</em>
                  )
                ) : target ? (
                  <>
                    <span aria-hidden="true">→</span>
                    <SeatAvatar seat={target} size="xs" />
                    {target.name}
                  </>
                ) : (
                  <em>{t('gameCenter.undercover.abstained')}</em>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    );
  } else {
    const done = entries.lines ?? [];
    const spoken = new Set(done.map((entry) => entry.seat));
    const pending = game.queue.filter((id) => !spoken.has(id));
    body = (
      <ol className="uc-panel-list">
        {done.map((entry) => {
          const speaker = seat(entry.seat);
          if (!speaker) return null;
          return (
            <li data-state="done" key={entry.id}>
              <SeatAvatar seat={speaker} size="sm" />
              <span className="uc-panel-said">
                <span className="uc-panel-name">{speaker.name}</span>
                <span className="uc-panel-text" data-empty={entry.text === null || undefined}>
                  {entry.text ??
                    (entry.kind === 'statement'
                      ? t('gameCenter.undercover.skipped')
                      : t('gameCenter.undercover.notReady'))}
                </span>
              </span>
            </li>
          );
        })}
        {pending.map((id) => {
          const speaker = seat(id);
          if (!speaker) return null;
          const speaking = id === current;
          return (
            <li data-state={speaking ? 'speaking' : 'waiting'} key={id}>
              <SeatAvatar seat={speaker} size="sm" />
              <span className="uc-panel-name">{speaker.name}</span>
              <em className="uc-panel-wait">
                {speaking
                  ? id === game.userSeat
                    ? t('gameCenter.undercover.panel.yourTurn')
                    : t('gameCenter.undercover.panel.thinking')
                  : t('gameCenter.undercover.panel.waiting')}
              </em>
            </li>
          );
        })}
      </ol>
    );
  }

  // 出局那一拍还没写进展示记录，先按当前这一拍显示结果。
  const result =
    beat.type === 'out'
      ? ({ kind: 'out', seat: beat.seat, role: beat.role } as const)
      : entries.result;
  const total = entries.votes
    ? game.voters.length > 0
      ? game.voters.length
      : game.alive.filter((id) => game.stage === 'vote' || !game.tied.includes(id)).length
    : (entries.lines?.length ?? 0) +
      game.queue.filter((id) => !(entries.lines ?? []).some((e) => e.seat === id)).length;
  const finished = entries.votes ? entries.votes.length : (entries.lines?.length ?? 0);

  return (
    <section
      aria-label={t('gameCenter.undercover.panel.label')}
      className="uc-panel"
      data-dragging={drag.dragging || undefined}
      ref={drag.ref}
      style={drag.style}
    >
      <button
        aria-label={t('gameCenter.undercover.panel.drag')}
        className="uc-panel-head"
        title={t('gameCenter.undercover.panel.dragHint')}
        type="button"
        {...drag.handle}
      >
        <strong>{t(`gameCenter.undercover.stages.${game.stage}`)}</strong>
        <GripHorizontal aria-hidden="true" className="uc-panel-grip" size={16} />
        <span>{t('gameCenter.undercover.panel.progress', { done: finished, total })}</span>
      </button>
      {body}
      {result && (
        <p className="uc-log-status" data-tone={result.kind === 'out' ? result.role : result.kind}>
          {result.kind === 'out' ? (
            <>
              <UserX aria-hidden="true" size={14} />
              {t('gameCenter.undercover.log.out', {
                name: seat(result.seat)?.name ?? '',
                role: t(`gameCenter.undercover.roles.${result.role}`),
              })}
            </>
          ) : result.kind === 'tied' ? (
            <>
              <Scale aria-hidden="true" size={14} />
              {t('gameCenter.undercover.log.tied', {
                names: result.seats.map((id) => seat(id)?.name ?? '').join('、'),
              })}
            </>
          ) : (
            <>
              <CircleSlash aria-hidden="true" size={14} />
              {t('gameCenter.undercover.log.none')}
            </>
          )}
        </p>
      )}
      {!result && !entries.votes && finished === total && total > 0 && (
        <p className="uc-panel-foot">
          <Check aria-hidden="true" size={13} />
          {t('gameCenter.undercover.panel.allDone')}
        </p>
      )}
    </section>
  );
}
