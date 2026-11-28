import { useEffect, useRef } from 'react';
import type { ChatMessage } from '../../../../shared/contracts/chat';
import { useSpeech } from './speech-context';
/**
 * 只观察当前会话新到达的答复；重载与历史前插不触发自动合成。
 * 助手正文按段朗读：每个正文段完成即入队（含工具调用前的正文），不等整条消息结束；思考与工具过程不读。
 */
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
    /** 正在观察的助手消息及其已处理（已入队或已跳过）的正文段。 */
    watched: Map<string, Set<string>>;
    enteredAt: number;
  }>({ sessionId: null, known: new Set(), watched: new Map(), enteredAt: Date.now() });
  useEffect(() => {
    let record = observed.current;
    if (record.sessionId !== sessionId) {
      record = {
        sessionId,
        known: new Set(messages.map((m) => m.messageId)),
        // 进入时已在生成的消息继续观察，但已完成的正文段不补读。
        watched: new Map(
          messages
            .filter((m) => m.role === 'assistant' && m.status === 'partial')
            .map((m) => [
              m.messageId,
              new Set(m.parts.filter((p) => p.state === 'complete').map((p) => p.partId)),
            ]),
        ),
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
          record.watched.set(message.messageId, new Set());
      }
      const handled = record.watched.get(message.messageId);
      if (!handled) continue;
      const readable =
        settings?.enabled && settings.autoRead && message.source !== 'command-notification';
      for (const part of [...message.parts].sort((a, b) => a.ordinal - b.ordinal)) {
        if (part.kind !== 'text' || part.state !== 'complete' || handled.has(part.partId)) continue;
        handled.add(part.partId);
        if (readable && part.text.trim())
          void playback.enqueue({
            text: part.text,
            sessionId: message.sessionId,
            messageId: message.messageId,
            partId: part.partId,
            automatic: true,
          });
      }
      if (message.status !== 'partial') record.watched.delete(message.messageId);
    }
    while (record.known.size > 512) record.known.delete(record.known.values().next().value!);
  }, [messages, sessionId, settings, playback]);
  return null;
}
