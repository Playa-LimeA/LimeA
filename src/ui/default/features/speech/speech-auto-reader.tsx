import { useEffect, useRef } from 'react';
import type { ChatMessage } from '../../../../shared/contracts/chat';
import { completedMessageActions } from '../chat/message-events';
import { useSpeech } from './speech-context';
/** 只观察当前会话新到达的答复；重载与历史前插不触发自动合成。 */
export function SpeechAutoReader({
  sessionId,
  messages,
}: {
  sessionId: string | null;
  messages: ChatMessage[];
}) {
  const { settings, playback } = useSpeech();
  const observed = useRef<{
    sessionId: string | null;
    known: Set<string>;
    pending: Set<string>;
    enteredAt: number;
  }>({ sessionId: null, known: new Set(), pending: new Set(), enteredAt: Date.now() });
  useEffect(() => {
    let record = observed.current;
    if (record.sessionId !== sessionId) {
      record = {
        sessionId,
        known: new Set(messages.map((m) => m.messageId)),
        pending: new Set(messages.filter((m) => m.status === 'partial').map((m) => m.messageId)),
        enteredAt: Date.now(),
      };
      observed.current = record;
      void playback.stop();
      return;
    }
    for (const message of messages) {
      if (!record.known.has(message.messageId)) {
        record.known.add(message.messageId);
        if (message.role === 'assistant' && message.createdAt >= record.enteredAt)
          record.pending.add(message.messageId);
      }
      if (
        message.role !== 'assistant' ||
        message.status !== 'complete' ||
        !record.pending.delete(message.messageId)
      )
        continue;
      if (!settings?.enabled || !settings.autoRead || message.source === 'command-notification')
        continue;
      const answer = completedMessageActions(message);
      const state = playback.getSnapshot();
      if (answer && !['playing', 'paused', 'synthesizing'].includes(state.status))
        void playback.play({
          text: answer.content,
          sessionId: message.sessionId,
          messageId: message.messageId,
          automatic: true,
        });
    }
    while (record.known.size > 512) record.known.delete(record.known.values().next().value!);
  }, [messages, sessionId, settings, playback]);
  return null;
}
