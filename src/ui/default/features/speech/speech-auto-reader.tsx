import { useEffect, useRef } from 'react';
import type { ChatMessage } from '../../../../shared/contracts/chat';
import { useSpeech } from './speech-context';
import {
  collectAutoReads,
  emptyAutoReaderRecord,
  type AutoReaderRecord,
} from './speech-auto-reader-state';

/**
 * 只观察当前会话新到达的答复；重载与历史前插不触发自动合成，卸载或切换会话时停止朗读并清空排队。
 * 助手正文按分块朗读：每个正文分块完成即入队（含工具调用前的正文），不等整条消息结束；思考与工具过程不读。
 */
export function SpeechAutoReader({
  sessionId,
  messages,
  loading = false,
  freshRunId = null,
}: {
  sessionId: string | null;
  messages: ChatMessage[];
  loading?: boolean;
  freshRunId?: string | null;
}) {
  const { settings, playback } = useSpeech();
  const observed = useRef<AutoReaderRecord>(emptyAutoReaderRecord());
  useEffect(
    () => () => {
      void playback.stop();
    },
    [playback],
  );
  useEffect(() => {
    const result = collectAutoReads(observed.current, {
      sessionId,
      messages,
      loading,
      readable: Boolean(settings?.enabled && settings.autoRead),
      freshRunId,
    });
    observed.current = result.record;
    if (result.stop) void playback.stop();
    for (const read of result.reads)
      void playback.enqueue({
        text: read.text,
        sessionId: read.sessionId,
        messageId: read.messageId,
        partId: read.partId,
        automatic: true,
      });
  }, [messages, sessionId, loading, freshRunId, settings, playback]);
  return null;
}
