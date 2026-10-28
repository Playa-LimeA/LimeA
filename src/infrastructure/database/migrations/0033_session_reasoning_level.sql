-- 会话级思考档位：与权限档位同构的会话活值，轮中切换在下一个模型步骤生效。
-- 值域由应用层正则校验（1-64 个 ASCII 字符），这里只约束长度下界。
ALTER TABLE sessions ADD COLUMN reasoning_level TEXT CHECK (reasoning_level IS NULL OR length(reasoning_level) BETWEEN 1 AND 64);
