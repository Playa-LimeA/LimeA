import { ApiError } from './http.ts';
import { MINUTE, SESSION_TTL, type Purpose } from './store.ts';

const ID_OFFSET = 9_999_999;
type Profile = { seq: number; nickname: string | null };
type Member = Profile & { email: string; has_password: number };

function profile(row: Profile) {
  const userId = String(ID_OFFSET + row.seq);
  return { userId, nickname: row.nickname ?? '青柠' + userId.slice(-4) };
}

// A fresh mark links the writes to the request that actually consumed the email challenge.
function consume(db: D1Database, id: string, purpose: Purpose, mark: string, now: number) {
  return db
    .prepare(
      `UPDATE challenges SET consumed_at = ?
     WHERE id = ? AND purpose = ? AND expires_at > ? AND consumed_at IS NULL AND revoked_at IS NULL`,
    )
    .bind(mark, id, purpose, now);
}

export async function register(
  db: D1Database,
  challengeId: string,
  hash: string,
  nickname: string | null,
) {
  const now = Date.now();
  const id = crypto.randomUUID();
  const mark = crypto.randomUUID();
  const [claimed, , inserted] = await db.batch<Profile>([
    consume(db, challengeId, 'register', mark, now),
    db
      .prepare(
        `INSERT INTO accounts (id, email, created_at)
       SELECT ?, email, ? FROM challenges WHERE id = ? AND consumed_at = ?
       ON CONFLICT(email) DO NOTHING`,
      )
      .bind(id, now, challengeId, mark),
    db
      .prepare(
        `INSERT INTO profiles (account_id, password_hash, nickname)
       SELECT id, ?, ? FROM accounts WHERE id = ?
       RETURNING seq, nickname`,
      )
      .bind(hash, nickname, id),
  ]);
  if (!claimed.meta.changes) throw new ApiError('code_invalid');
  if (!inserted.results.length) throw new ApiError('already_registered', 409);
  return profile(inserted.results[0]);
}

export async function resetPassword(db: D1Database, challengeId: string, hash: string) {
  const mark = crypto.randomUUID();
  const accountId = `SELECT a.id FROM accounts a JOIN challenges c ON c.email = a.email
                     WHERE c.id = ? AND c.consumed_at = ?`;
  const [claimed, updated] = await db.batch<Profile>([
    consume(db, challengeId, 'reset', mark, Date.now()),
    db
      .prepare(
        `UPDATE profiles SET password_hash = ? WHERE account_id = (${accountId})
                RETURNING seq, nickname`,
      )
      .bind(hash, challengeId, mark),
    db.prepare(`DELETE FROM sessions WHERE account_id = (${accountId})`).bind(challengeId, mark),
  ]);
  if (!claimed.meta.changes) throw new ApiError('code_invalid');
  if (!updated.results.length) throw new ApiError('not_registered', 404);
  return profile(updated.results[0]);
}

export async function findCredentials(db: D1Database, identifier: string) {
  const byEmail = identifier.includes('@');
  return db
    .prepare(
      `SELECT a.id, p.password_hash FROM accounts a JOIN profiles p ON p.account_id = a.id
     WHERE ${byEmail ? 'a.email' : 'p.seq'} = ?`,
    )
    .bind(byEmail ? identifier : Number(identifier) - ID_OFFSET)
    .first<{ id: string; password_hash: string | null }>();
}

// Reserve attempts before the expensive password check. ID and email share the same account bucket.
export async function allowLogin(db: D1Database, ipKey: string, accountKey: string, now: number) {
  const count = (key: string) =>
    db
      .prepare(
        `INSERT INTO login_limits (bucket, hits, expires_at) VALUES (?1, 1, ?2)
     ON CONFLICT(bucket) DO UPDATE SET
       hits = CASE WHEN expires_at <= ?3 THEN 1 ELSE hits + 1 END,
       expires_at = CASE WHEN expires_at <= ?3 THEN ?2 ELSE expires_at END
     RETURNING hits`,
      )
      .bind(key, now + MINUTE, now);
  const [ip, account] = await db.batch<{ hits: number }>([count(ipKey), count(accountKey)]);
  return ip.results[0].hits <= 20 && account.results[0].hits <= 8;
}

function memberQuery(db: D1Database, tokenHash: string, now: number) {
  return db
    .prepare(
      `SELECT a.email, p.seq, p.nickname, p.password_hash IS NOT NULL AS has_password
     FROM sessions s JOIN accounts a ON s.account_id = a.id JOIN profiles p ON p.account_id = a.id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(tokenHash, now);
}

function session(row: Member | undefined, expiresAt: number) {
  return row
    ? { ...profile(row), email: row.email, hasPassword: !!row.has_password, expiresAt }
    : null;
}

export async function openSession(db: D1Database, id: string, hash: string, tokenHash: string) {
  const now = Date.now();
  const expiresAt = now + SESSION_TTL;
  // An overlapping password reset cannot leave a new session for the old password.
  const [, found] = await db.batch<Member>([
    db
      .prepare(
        `INSERT INTO sessions (token_hash, account_id, expires_at)
       SELECT ?, account_id, ? FROM profiles WHERE account_id = ? AND password_hash = ?`,
      )
      .bind(tokenHash, expiresAt, id, hash),
    memberQuery(db, tokenHash, now),
  ]);
  return session(found.results[0], expiresAt);
}

export async function renewSession(db: D1Database, tokenHash: string, now: number) {
  const expiresAt = now + SESSION_TTL;
  const [, found] = await db.batch<Member>([
    db
      .prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ? AND expires_at > ?')
      .bind(expiresAt, tokenHash, now),
    memberQuery(db, tokenHash, now),
  ]);
  return session(found.results[0], expiresAt);
}

export async function rename(db: D1Database, tokenHash: string, nickname: string) {
  const changed = await db
    .prepare(
      `UPDATE profiles SET nickname = ?
     WHERE account_id = (SELECT account_id FROM sessions WHERE token_hash = ? AND expires_at > ?)
     RETURNING nickname`,
    )
    .bind(nickname, tokenHash, Date.now())
    .first<{ nickname: string }>();
  if (!changed) throw new ApiError('unauthorized', 401);
  return changed;
}
