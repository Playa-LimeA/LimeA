import { useLayoutEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../../../../shared/contracts/chat';
import type { FileChangeDetailsIdentity } from './file-change-details';
import {
  useFileChangeCard,
  type FileChangeCardApi,
  type FileChangeCardCache,
} from './use-file-change-card';
import { FileChangeSummary } from './file-change-summary';

export function FileChangeTurn({
  services,
  message,
  cache,
  preferences,
  onOpen,
  onLayout,
}: {
  services: FileChangeCardApi;
  message: ChatMessage;
  cache: FileChangeCardCache;
  preferences: Map<string, boolean>;
  onOpen: (identity: FileChangeDetailsIdentity) => void;
  onLayout: (element: HTMLElement) => void;
}) {
  const identity = { sessionId: message.sessionId, runId: message.runId };
  const key = JSON.stringify([identity.sessionId, identity.runId]);
  const changes = useFileChangeCard(services, identity, [message], cache);
  const [expanded, setExpanded] = useState(() => preferences.get(key) ?? false);
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (element.current) onLayout(element.current);
  }, [changes.card, onLayout]);
  return (
    <div className="file-change-turn" data-run-id={message.runId} ref={element}>
      <FileChangeSummary
        card={changes.card}
        loading={changes.loading}
        error={changes.error}
        expanded={expanded}
        onExpandedChange={(value) => {
          preferences.delete(key);
          preferences.set(key, value);
          if (preferences.size > 256) preferences.delete(preferences.keys().next().value!);
          setExpanded(value);
        }}
        onRetry={() => void changes.refresh()}
        onOpenChanges={() => onOpen(identity)}
        onOpenFileDiff={(path) => onOpen({ ...identity, path })}
      />
    </div>
  );
}
