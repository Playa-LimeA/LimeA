-- 自动朗读唯一索引从整条消息细化为（消息，可选正文分块），允许同一条回复按正文分块逐段自动合成一次。
DROP INDEX speech_auto_message;
CREATE UNIQUE INDEX speech_auto_message
  ON speech_tasks(json_extract(input, '$.messageId'), coalesce(json_extract(input, '$.partId'), ''))
  WHERE kind = 'synthesis'
    AND json_extract(input, '$.automatic') = 1
    AND json_extract(input, '$.messageId') IS NOT NULL;
