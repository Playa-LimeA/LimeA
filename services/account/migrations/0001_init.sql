CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  ip_mac TEXT NOT NULL,
  code_mac TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT,
  revoked_at INTEGER
);
CREATE INDEX challenges_email ON challenges (email, created_at);
CREATE INDEX challenges_ip ON challenges (ip_mac, created_at);
CREATE INDEX challenges_created ON challenges (created_at);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE captchas (
  id TEXT PRIMARY KEY,
  answer_mac TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
