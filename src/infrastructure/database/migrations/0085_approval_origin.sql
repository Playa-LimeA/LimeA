-- 审批来源：sandbox-block 表示命令被沙箱拦截后按推断路径补充授权；普通审批与旧记录为 NULL。
ALTER TABLE tool_approvals ADD COLUMN origin TEXT CHECK (origin IS NULL OR origin = 'sandbox-block');
