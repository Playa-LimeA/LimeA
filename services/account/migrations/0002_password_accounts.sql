-- 内部 UUID 和旧会话保持不变。公开 ID 为序号加 9999999，删除账号不回收序号。
CREATE TABLE profiles (
  seq INTEGER PRIMARY KEY AUTOINCREMENT CHECK (seq BETWEEN 1 AND 90000000),
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts (id) ON DELETE CASCADE,
  nickname TEXT,
  password_hash TEXT
);

INSERT INTO profiles (account_id)
SELECT id FROM accounts ORDER BY created_at, id;

-- 老的登录验证码没有用途，不能用于注册或重置密码。
ALTER TABLE challenges ADD COLUMN purpose TEXT CHECK (purpose IN ('register', 'reset'));

CREATE TABLE login_limits (
  bucket TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX login_limits_expiry ON login_limits(expires_at);
CREATE INDEX sessions_account ON sessions(account_id);
