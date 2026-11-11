-- 发布后冻结。图片标注固定归属一张已保存的消息快照：同一 (message_id, source) 只有一份文档。
-- 外键只保证父记录存在；后台写入前仍须确认快照状态为 ready 且能取到预览，
-- 因为快照服务会先写 pending 记录、再写终态。
CREATE TABLE image_annotations (
  message_id    TEXT NOT NULL,
  source        TEXT NOT NULL,
  document_json TEXT NOT NULL
    CHECK(json_valid(document_json) AND length(CAST(document_json AS BLOB)) <= 262144),
  bytes         INTEGER NOT NULL DEFAULT 0 CHECK(bytes >= 0),
  last_accessed INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (message_id, source),
  FOREIGN KEY (message_id, source)
    REFERENCES message_images(message_id, source) ON DELETE CASCADE
) STRICT;

-- 清理派生图时按最后访问时间与体积扫描。
CREATE INDEX image_annotations_accessed ON image_annotations(last_accessed);
