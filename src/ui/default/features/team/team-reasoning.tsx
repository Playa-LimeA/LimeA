import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';

type Choice = { level: string; saving: boolean; failed: boolean };
interface TeamReasoning {
  choices: Record<string, Choice>;
  change: (characterId: string, sessionId: string | null, level: string) => void;
  admitted: (characterId: string, level: string | null, previous: Choice | undefined) => void;
}
const Context = createContext<TeamReasoning | null>(null);

// 两个入口共享首条消息前的选择；已有私聊的档位写入会话。
export function TeamReasoningProvider({
  services,
  children,
}: {
  services: DesktopApi;
  children: ReactNode;
}) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const writes = useRef(new Map<string, Promise<void>>());
  function change(characterId: string, sessionId: string | null, level: string) {
    const choice = { level, saving: !!sessionId, failed: false };
    setChoices((old) => ({ ...old, [characterId]: choice }));
    if (!sessionId) return;
    const previous = writes.current.get(characterId) ?? Promise.resolve();
    const write = previous.then(async () => {
      let failed = false;
      try {
        await services.setReasoningLevel({ sessionId, level });
      } catch {
        failed = true;
      }
      setChoices((old) =>
        old[characterId] === choice
          ? { ...old, [characterId]: { level, saving: false, failed } }
          : old,
      );
    });
    writes.current.set(characterId, write);
    void write.then(() => {
      if (writes.current.get(characterId) === write) writes.current.delete(characterId);
    });
  }
  function admitted(characterId: string, level: string | null, previous: Choice | undefined) {
    if (level)
      setChoices((old) =>
        old[characterId] === previous
          ? { ...old, [characterId]: { level, saving: false, failed: false } }
          : old,
      );
  }
  return <Context.Provider value={{ choices, change, admitted }}>{children}</Context.Provider>;
}

export function useTeamReasoning() {
  const context = useContext(Context);
  if (!context) throw new Error('Missing TeamReasoningProvider');
  return context;
}
