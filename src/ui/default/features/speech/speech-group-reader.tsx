import { useEffect, useRef } from 'react';
import type { TeamGroupMessage } from '../../../../shared/contracts/team-group';
import { useSpeech } from './speech-context';
import { collectGroupReads, type GroupReaderRecord } from './speech-group-reader-state';
/** 群聊自动朗读：成员回复发布后按顺序排队，音色由后台按回复所属会话的角色绑定解析。 */
export function SpeechGroupReader({
  roomId,
  messages,
}: {
  roomId: string;
  messages: TeamGroupMessage[] | undefined;
}) {
  const { settings, playback } = useSpeech();
  const record = useRef<GroupReaderRecord>({ roomId: null, seen: new Set() });
  useEffect(() => {
    const switched = record.current.roomId !== roomId;
    const result = collectGroupReads(record.current, roomId, messages);
    record.current = result.record;
    if (switched) void playback.stop();
    if (!settings?.enabled || !settings.autoRead) return;
    for (const read of result.reads)
      void playback.enqueue({
        text: read.text,
        sessionId: read.sessionId,
        messageId: read.messageId,
        automatic: true,
      });
  }, [roomId, messages, settings, playback]);
  return null;
}
