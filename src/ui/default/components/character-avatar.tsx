import { useState, type ReactNode } from 'react';
import { Bot } from 'lucide-react';
import type { CharacterState } from '../../../shared/contracts/characters';
import limiaAvatar from '../assets/assistant-avatar.png?url';

export function characterAvatarUrl(
  state: Pick<CharacterState, 'mode' | 'avatar'> | null,
): string | null {
  if (!state || state.mode === 'none') return null;
  if (state.mode === 'limia' || state.avatar?.kind === 'builtin') return limiaAvatar;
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
        (fallback ?? <Bot className="size-icon-lg" />)
      )}
    </span>
  );
}
