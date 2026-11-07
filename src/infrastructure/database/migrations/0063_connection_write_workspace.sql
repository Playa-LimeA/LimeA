-- 审计保存写入时的服务方工作区身份，历史记录可能没有可用身份。
ALTER TABLE connection_writes ADD COLUMN workspace_id TEXT;
ALTER TABLE connection_writes ADD COLUMN workspace_name TEXT;
