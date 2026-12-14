import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { Side } from '../../../../../../shared/games/undercover/scoring';
import type { SeatActor } from './match-client';

export function SeatAvatar({
  seat,
  size = 'md',
}: {
  seat: Pick<SeatActor, 'name' | 'color' | 'avatar'>;
  size?: 'xs' | 'sm' | 'md';
}) {
  return (
    <span
      aria-hidden="true"
      className={`uc-avatar uc-avatar-${size}`}
      style={{ '--avatar': seat.color } as CSSProperties}
    >
      {seat.avatar ? <img alt="" draggable={false} src={seat.avatar} /> : [...seat.name][0]}
    </span>
  );
}

/**
 * 立绘：用角色卡的 3:4 封面；没有封面的（包括用户自己）按座位色画半身剪影，
 * 画幅同样是 3:4，排在一起高度一致，气泡锚点不变。
 */
function Figure({ seat }: { seat: SeatActor }) {
  if (seat.portrait)
    return (
      <img alt="" className="uc-figure-art uc-figure-photo" draggable={false} src={seat.portrait} />
    );
  return (
    <svg
      aria-hidden="true"
      className="uc-figure-art"
      preserveAspectRatio="xMidYMax slice"
      viewBox="0 0 120 220"
    >
      <path className="uc-figure-body" d="M10 220c0-46 18-70 50-74 32 4 50 28 50 74z" />
      <path className="uc-figure-neck" d="M50 128h20v22H50z" />
      <ellipse className="uc-figure-head" cx="60" cy="98" rx="30" ry="34" />
      <path
        className="uc-figure-hair"
        d="M29 96c-2-30 14-46 31-46s34 14 31 46c-6-14-16-22-31-24-15 2-25 10-31 24z"
      />
      <text className="uc-figure-initial" x="60" y="196">
        {[...seat.name][0]}
      </text>
    </svg>
  );
}

export interface CastProps {
  seats: readonly SeatActor[];
  alive?: readonly string[];
  out?: Record<string, { role: Side }>;
  speaking?: string | undefined;
  thinking?: string | undefined;
  /** muted：开了朗读但这句没读出来，气泡里加一个小标记。 */
  bubble?: { seat: string; text: string; muted?: boolean } | undefined;
  tied?: readonly string[];
  /** 投票或开局页离座时可以点的人。 */
  selectable?: readonly string[];
  selected?: string | null | undefined;
  onSelect?: (seat: string) => void;
  tally?: { votes: Record<string, string | null>; counts: Record<string, number> } | undefined;
  /** 开局页：名牌下显示模型（朗读通道确认后补充音色）。 */
  showSetup?: boolean;
  showVoice?: boolean;
  dealing?: boolean;
  /** 一局结束后翻开所有人的身份。 */
  revealed?: Record<string, { role: Side; word: string }> | undefined;
}

/** 立绘一字排开，说话的人头顶冒气泡，投票时立绘本身就是选项。 */
export function Cast({
  seats,
  alive,
  out = {},
  speaking,
  thinking,
  bubble,
  tied = [],
  selectable = [],
  selected,
  onSelect,
  tally,
  showSetup = false,
  showVoice = false,
  dealing = false,
  revealed,
}: CastProps) {
  const { t } = useTranslation('shell');
  const votersOf = (id: string) =>
    tally
      ? Object.entries(tally.votes)
          .filter(([, target]) => target === id)
          .map(([voter]) => seats.find((seat) => seat.id === voter))
          .filter((seat): seat is SeatActor => Boolean(seat))
      : [];
  return (
    <ol className="uc-cast" aria-label={t('gameCenter.undercover.seatsLabel')}>
      {seats.map((seat, index) => {
        const isOut = Boolean(out[seat.id]) || (alive ? !alive.includes(seat.id) : false);
        const canSelect = selectable.includes(seat.id);
        const reveal = revealed?.[seat.id];
        const role = out[seat.id]?.role ?? reveal?.role;
        const voters = votersOf(seat.id);
        const figure = (
          <>
            <span className="uc-figure">
              <Figure seat={seat} />
              {role && (
                <span className="uc-stamp uc-figure-stamp" data-role={role}>
                  {t(`gameCenter.undercover.roles.${role}`)}
                </span>
              )}
              {dealing && <span aria-hidden="true" className="uc-dealt-card" />}
            </span>
            <span className="uc-plate">
              <span className="uc-plate-name">{seat.name}</span>
              {tied.includes(seat.id) && (
                <span className="uc-plate-tag" data-tone="tied">
                  {t('gameCenter.undercover.tied')}
                </span>
              )}
            </span>
            {showSetup && (
              <span className="uc-plate-meta">
                <span>{seat.isUser ? '\u00a0' : seat.model || '\u00a0'}</span>
                {showVoice && (
                  <span data-missing={seat.voice ? undefined : true}>
                    {seat.isUser ? '\u00a0' : (seat.voice ?? t('gameCenter.undercover.noVoice'))}
                  </span>
                )}
              </span>
            )}
            {reveal && <span className="uc-plate-word">{reveal.word}</span>}
          </>
        );
        return (
          <li
            className="uc-actor"
            data-out={isOut || undefined}
            data-selected={selected === seat.id || undefined}
            data-speaking={speaking === seat.id || undefined}
            data-user={seat.isUser || undefined}
            key={seat.id}
            style={
              {
                '--actor': seat.color,
                '--deal-delay': `${index * 120}ms`,
              } as CSSProperties
            }
          >
            <div className="uc-above">
              {bubble?.seat === seat.id && (
                <p className="uc-bubble" key={bubble.text}>
                  {bubble.text}
                  {bubble.muted && (
                    <span className="uc-bubble-muted">{t('gameCenter.undercover.notRead')}</span>
                  )}
                </p>
              )}
              {thinking === seat.id && (
                <span
                  aria-label={t('gameCenter.undercover.thinking', { name: seat.name })}
                  className="uc-bubble uc-thinking"
                  role="img"
                >
                  <i />
                  <i />
                  <i />
                </span>
              )}
              {voters.length > 0 && (
                <span
                  className="uc-votes"
                  aria-label={t('gameCenter.undercover.votesFor', { count: voters.length })}
                >
                  {voters.map((voter, order) => (
                    <span key={voter.id} style={{ '--delay': `${order * 140}ms` } as CSSProperties}>
                      <SeatAvatar seat={voter} size="xs" />
                    </span>
                  ))}
                  <strong>{voters.length}</strong>
                </span>
              )}
            </div>
            {canSelect ? (
              <button
                aria-pressed={selected === seat.id}
                className="uc-actor-body"
                onClick={() => onSelect?.(seat.id)}
                type="button"
              >
                {figure}
              </button>
            ) : (
              <div className="uc-actor-body">{figure}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
