import { ChevronDown, CircleSlash, Scale, UserX, Vote } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { UndercoverLogEntry } from '../../../../../../shared/games/undercover/view';
import { SeatAvatar } from './cast';
import type { SeatActor } from './match-client';

type Section = 'describe' | 'statement' | 'tie' | 'vote' | 'status';

function sectionOf(entry: UndercoverLogEntry): Section {
  if (entry.kind === 'describe' || entry.kind === 'statement' || entry.kind === 'tie')
    return entry.kind;
  if (entry.kind === 'vote') return 'vote';
  return 'status';
}

/** 把一轮的记录按阶段分段，连续的同类条目放在一个小标题下。 */
function groupRound(entries: readonly UndercoverLogEntry[]) {
  const groups: { section: Section; entries: UndercoverLogEntry[] }[] = [];
  for (const entry of entries) {
    const section = sectionOf(entry);
    const last = groups.at(-1);
    if (last && last.section === section) last.entries.push(entry);
    else groups.push({ section, entries: [entry] });
  }
  return groups;
}

/**
 * 本局记录：每轮一张卡片。描述和发言用气泡，投票压成一行一条，
 * 出局、平票、无人出局用带图标的状态条，和说的话区分开。
 */
export function MatchLog({
  entries,
  seats,
  currentRound,
}: {
  entries: readonly UndercoverLogEntry[];
  seats: readonly SeatActor[];
  currentRound: number;
}) {
  const { t } = useTranslation('shell');
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' });
  }, [entries.length]);
  const seat = (id: string) => seats.find((item) => item.id === id);
  const rounds = [...new Set(entries.map((entry) => entry.round))];

  const renderEntry = (entry: UndercoverLogEntry) => {
    if (entry.kind === 'none')
      return (
        <li className="uc-log-status" data-tone="none" key={entry.id}>
          <CircleSlash aria-hidden="true" size={14} />
          {t('gameCenter.undercover.log.none')}
        </li>
      );
    if (entry.kind === 'tied')
      return (
        <li className="uc-log-status" data-tone="tied" key={entry.id}>
          <Scale aria-hidden="true" size={14} />
          {t('gameCenter.undercover.log.tied', {
            names: entry.seats.map((id) => seat(id)?.name ?? '').join('、'),
          })}
        </li>
      );
    const speaker = seat(entry.seat);
    if (!speaker) return null;
    if (entry.kind === 'out')
      return (
        <li className="uc-log-status" data-tone={entry.role} key={entry.id}>
          <UserX aria-hidden="true" size={14} />
          {t('gameCenter.undercover.log.out', {
            name: speaker.name,
            role: t(`gameCenter.undercover.roles.${entry.role}`),
          })}
        </li>
      );
    if (entry.kind === 'vote') {
      const target = entry.target ? seat(entry.target) : undefined;
      return (
        <li className="uc-log-vote" key={entry.id}>
          <span className="uc-log-vote-pair">
            <SeatAvatar seat={speaker} size="xs" />
            <span>{speaker.name}</span>
            <span aria-hidden="true" className="uc-log-arrow">
              →
            </span>
            {target ? (
              <>
                <SeatAvatar seat={target} size="xs" />
                <span>{target.name}</span>
              </>
            ) : (
              <span className="uc-log-abstain">{t('gameCenter.undercover.abstained')}</span>
            )}
          </span>
          {entry.text && <span className="uc-log-reason">{entry.text}</span>}
        </li>
      );
    }
    return (
      <li className="uc-log-line" data-user={speaker.isUser || undefined} key={entry.id}>
        <SeatAvatar seat={speaker} size="sm" />
        <span className="uc-log-said">
          <span className="uc-log-name">{speaker.name}</span>
          <span className="uc-log-bubble" data-empty={entry.text === null || undefined}>
            {entry.text ??
              (entry.kind === 'statement'
                ? t('gameCenter.undercover.skipped')
                : t('gameCenter.undercover.notReady'))}
          </span>
        </span>
      </li>
    );
  };

  return (
    <div className="uc-log" aria-label={t('gameCenter.undercover.logLabel')} ref={list} role="log">
      {rounds.length === 0 && <p className="uc-log-empty">{t('gameCenter.undercover.logEmpty')}</p>}
      {rounds.map((round) => (
        <details className="uc-log-round" key={round} open={round >= currentRound - 1}>
          <summary>
            <span>{t('gameCenter.undercover.roundLabel', { round: round + 1 })}</span>
            <ChevronDown aria-hidden="true" size={14} />
          </summary>
          {groupRound(entries.filter((entry) => entry.round === round)).map((group, index) => (
            <div className="uc-log-section" data-section={group.section} key={index}>
              {group.section !== 'status' && (
                <p className="uc-log-section-label">
                  {group.section === 'vote' && <Vote aria-hidden="true" size={12} />}
                  {t(`gameCenter.undercover.stages.${group.section}`)}
                </p>
              )}
              <ol>{group.entries.map(renderEntry)}</ol>
            </div>
          ))}
        </details>
      ))}
    </div>
  );
}
