import { useState, type ReactNode } from 'react';
import { Bot } from 'lucide-react';
import { ScrapbookIcon } from './scrapbook-icon';
import type { CharacterState } from '../../../shared/contracts/characters';

export function characterAvatarUrl(
  state: Pick<CharacterState, 'mode' | 'avatar'> | null,
): string | null {
  if (!state || state.mode === 'none') return null;
  return state.avatar?.kind === 'image' ? state.avatar.dataUrl : null;
}

export function CharacterAvatar({
  src,
  className,
  fallback,
}: {
  src: string | null;
  className: string;
  fallback?: ReactNode;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span aria-hidden="true" className={className}>
      {src && src !== failed ? (
        <img alt="" draggable={false} src={src} onError={() => setFailed(src)} />
      ) : (
        (fallback ?? <ScrapbookIcon name="subagent" fallback={Bot} className="size-icon-lg" />)
      )}
    </span>
  );
}
