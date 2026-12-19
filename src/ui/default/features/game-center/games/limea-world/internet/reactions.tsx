import { createContext, type ReactNode, useContext, useState } from 'react';
import type { ShortInfo } from './douying/catalog';
import type { NoteInfo } from './notes/catalog';
import type { Answer } from './zhihu/catalog';

type Target = Answer | ShortInfo | NoteInfo;
type Vote = 1 | -1;
const Reactions = createContext<{
  votes: ReadonlyMap<Target, Vote>;
  toggle: (target: Target, direction: Vote) => void;
} | null>(null);

// 预设目录对象跨页稳定。本局公开动态不参与，返回桌面后清空。
export function BrowserReactions({ children }: { children: ReactNode }) {
  const [votes, setVotes] = useState(() => new Map<Target, Vote>());
  function toggle(target: Target, direction: Vote) {
    setVotes((current) => {
      const next = new Map(current);
      if (next.get(target) === direction) next.delete(target);
      else next.set(target, direction);
      return next;
    });
  }
  return <Reactions.Provider value={{ votes, toggle }}>{children}</Reactions.Provider>;
}

export function useReaction(target: Target | undefined) {
  const { votes, toggle } = useContext(Reactions)!;
  const vote = target ? (votes.get(target) ?? 0) : 0;
  function mark(direction: Vote) {
    if (target) toggle(target, direction);
  }
  return { vote, liked: vote === 1, mark };
}
