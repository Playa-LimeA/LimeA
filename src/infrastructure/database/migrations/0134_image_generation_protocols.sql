-- 扩展图像生成服务配置，支持多协议、参考图传输方式、参考图数量上限与默认清晰度。
ALTER TABLE image_generation_service
  ADD COLUMN protocol TEXT NOT NULL DEFAULT 'openai-images'
  CHECK (protocol IN ('openai-images', 'google-gemini'));

ALTER TABLE image_generation_service
  ADD COLUMN edit_transport TEXT NOT NULL DEFAULT 'auto'
  CHECK (edit_transport IN ('auto', 'edits-multipart', 'edits-json', 'generations-json'));

ALTER TABLE image_generation_service
  ADD COLUMN reference_limit INTEGER
  CHECK (reference_limit IS NULL OR reference_limit BETWEEN 1 AND 16);

ALTER TABLE image_generation_service
  ADD COLUMN resolution TEXT NOT NULL DEFAULT 'auto'
  CHECK (resolution IN ('auto', '1K', '2K', '4K'));
