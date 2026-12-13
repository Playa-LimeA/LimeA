import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { FeedEntry, SeatView } from '../../../../../../shared/games/draw-guess/view';
import { Avatar, type PlayerFace } from './players';

export function Feed({
  items,
  seats,
  faces,
}: {
  items: readonly FeedEntry[];
  seats: readonly SeatView[];
  faces: Record<string, PlayerFace>;
}) {
  const { t } = useTranslation('shell');
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [items.length]);
  return (
    <ol aria-live="polite" className="dg-feed" ref={list}>
      {items.length === 0 && (
        <li className="dg-feed-empty">{t('gameCenter.drawGuess.feedEmpty')}</li>
      )}
      {items.map((item) => {
        const seat = seats.find((candidate) => candidate.id === item.seat);
        if (!seat) return null;
        const face = faces[seat.id] ?? seat;
        switch (item.kind) {
          case 'chat':
            return (
              <li
                className="dg-feed-chat"
                data-self={seat.kind === 'user' || undefined}
                key={item.id}
              >
                <Avatar player={face} size="sm" />
                <div>
                  <span className="dg-feed-name">{seat.name}</span>
                  <p>{item.text}</p>
                </div>
              </li>
            );
          case 'wrong':
            return (
              <li className="dg-feed-guess" key={item.id}>
                <Avatar player={face} size="sm" />
                <span className="dg-feed-name">{seat.name}</span>
                <s>{item.text}</s>
              </li>
            );
          case 'correct':
            return (
              <li className="dg-feed-system" data-tone="correct" key={item.id}>
                {t(
                  item.viaChat
                    ? 'gameCenter.drawGuess.feed.correctViaChat'
                    : 'gameCenter.drawGuess.feed.correct',
                  { name: seat.name, points: item.points },
                )}
              </li>
            );
          case 'out':
            return (
              <li className="dg-feed-system" data-tone="out" key={item.id}>
                {t('gameCenter.drawGuess.feed.out', { name: seat.name })}
              </li>
            );
          case 'hidden':
            return (
              <li className="dg-feed-system" key={item.id}>
                {t('gameCenter.drawGuess.feed.hidden', { name: seat.name })}
              </li>
            );
          case 'extra':
            return (
              <li className="dg-feed-system" data-tone="extra" key={item.id}>
                {t('gameCenter.drawGuess.feed.extra', { name: seat.name })}
              </li>
            );
        }
      })}
    </ol>
  );
}
