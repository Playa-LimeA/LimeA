-- 图片上传先记录意图，再保存凭据作用域内的远端文件缓存；中断不自动补传。
CREATE TABLE image_uploads (
  upload_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (length(scope)=64),
  variant_id TEXT NOT NULL CHECK (length(variant_id) BETWEEN 1 AND 192),
  status TEXT NOT NULL CHECK (status IN ('uploading','ready','unknown','invalid')),
  file_id TEXT CHECK (file_id IS NULL OR length(file_id) BETWEEN 1 AND 512),
  size_bytes INTEGER CHECK (size_bytes IS NULL OR size_bytes > 0),
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  expires_at INTEGER,
  CHECK (status <> 'ready' OR (file_id IS NOT NULL AND size_bytes IS NOT NULL AND expires_at > created_at))
) STRICT;
CREATE INDEX image_uploads_lookup ON image_uploads(scope,variant_id,status,expires_at);
