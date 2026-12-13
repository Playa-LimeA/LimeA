import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { DemoPlayer } from './demo-data';
import type { FeedItem } from './round-state';
import { Avatar } from './players';

export function Feed({
  items,
  players,
}: {
  items: readonly FeedItem[];
  players: readonly DemoPlayer[];
}) {
  const { t } = useTranslation('shell');
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [items.length]);
  const find = (id: string) => players.find((player) => player.id === id);
  return (
    <ol aria-live="polite" className="dg-feed" ref={list}>
      {items.length === 0 && (
        <li className="dg-feed-empty">{t('gameCenter.drawGuess.feedEmpty')}</li>
      )}
      {items.map((item) => {
        const player = find(item.playerId);
        if (!player) return null;
        switch (item.kind) {
          case 'chat':
            return (
              <li className="dg-feed-chat" data-self={player.isUser || undefined} key={item.id}>
                <Avatar player={player} size="sm" />
                <div>
                  <span className="dg-feed-name">{player.name}</span>
                  <p>{item.text}</p>
                </div>
              </li>
            );
          case 'wrong':
            return (
              <li className="dg-feed-guess" key={item.id}>
                <Avatar player={player} size="sm" />
                <span className="dg-feed-name">{player.name}</span>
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
                  { name: player.name, points: item.points },
                )}
              </li>
            );
          case 'out':
            return (
              <li className="dg-feed-system" data-tone="out" key={item.id}>
                {t('gameCenter.drawGuess.feed.out', { name: player.name })}
              </li>
            );
          case 'hidden':
            return (
              <li className="dg-feed-system" key={item.id}>
                {t('gameCenter.drawGuess.feed.hidden', { name: player.name })}
              </li>
            );
          case 'extra':
            return (
              <li className="dg-feed-system" data-tone="extra" key={item.id}>
                {t('gameCenter.drawGuess.feed.extra', { name: player.name })}
              </li>
            );
        }
      })}
    </ol>
  );
}
