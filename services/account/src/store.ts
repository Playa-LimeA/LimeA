export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const CAPTCHA_TTL = 5 * MINUTE;
export const CODE_TTL = 10 * MINUTE;
export const SESSION_TTL = 90 * DAY;
export const RESEND_DELAY = MINUTE;
export const CHALLENGE_RETENTION = 30 * DAY;
export type Purpose = 'register' | 'reset';
const MAX_ATTEMPTS = 5;
export const LIMITS = { emailPerDay: 5, ipPerDay: 20, siteDay: 90, siteMonth: 2700 };

export async function addCaptcha(db: D1Database, id: string, answerMac: string, now: number) {
  await db
    .prepare('INSERT INTO captchas (id, answer_mac, expires_at) VALUES (?, ?, ?)')
    .bind(id, answerMac, now + CAPTCHA_TTL)
    .run();
}

/** 取出即删除：一张图只能提交一次。 */
export async function takeCaptcha(db: D1Database, id: string, now: number) {
  return db
    .prepare('DELETE FROM captchas WHERE id = ? AND expires_at > ? RETURNING answer_mac')
    .bind(id, now)
    .first<string>('answer_mac');
}

/**
 * 检查限额和写入是同一条语句，并发请求无法一起越过上限。
 * 写入成功才作废旧码，所以被限流的重发不影响手里的验证码。
 */
export async function addChallenge(
  db: D1Database,
  input: {
    id: string;
    email: string;
    purpose: Purpose;
    ipMac: string;
    codeMac: string;
    now: number;
  },
): Promise<boolean> {
  const { id, email, ipMac, codeMac, now } = input;
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO challenges (id, email, ip_mac, code_mac, created_at, expires_at, purpose)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?14
         WHERE (SELECT COUNT(*) FROM challenges WHERE email = ?2 AND created_at > ?7) = 0
           AND (SELECT COUNT(*) FROM challenges WHERE email = ?2 AND created_at > ?8) < ?9
           AND (SELECT COUNT(*) FROM challenges WHERE ip_mac = ?3 AND created_at > ?8) < ?10
           AND (SELECT COUNT(*) FROM challenges WHERE created_at > ?8) < ?11
           AND (SELECT COUNT(*) FROM challenges WHERE created_at > ?12) < ?13`,
      )
      .bind(
        id,
        email,
        ipMac,
        codeMac,
        now,
        now + CODE_TTL,
        now - RESEND_DELAY,
        now - DAY,
        LIMITS.emailPerDay,
        LIMITS.ipPerDay,
        LIMITS.siteDay,
        now - CHALLENGE_RETENTION,
        LIMITS.siteMonth,
        input.purpose,
      ),
    db
      .prepare(
        `UPDATE challenges SET revoked_at = ?1
         WHERE email = ?2 AND id <> ?3 AND revoked_at IS NULL AND consumed_at IS NULL
           AND EXISTS (SELECT 1 FROM challenges WHERE id = ?3)`,
      )
      .bind(now, email, id),
  ]);
  return inserted.meta.changes === 1;
}

export async function revokeChallenge(db: D1Database, id: string, now: number) {
  await db.prepare('UPDATE challenges SET revoked_at = ? WHERE id = ?').bind(now, id).run();
}

export async function claimAttempt(db: D1Database, id: string, purpose: Purpose, now: number) {
  return db
    .prepare(
      `UPDATE challenges SET attempts = attempts + 1
       WHERE id = ? AND purpose = ? AND attempts < ? AND expires_at > ?
         AND consumed_at IS NULL AND revoked_at IS NULL
       RETURNING code_mac`,
    )
    .bind(id, purpose, MAX_ATTEMPTS, now)
    .first<string>('code_mac');
}

export async function endSession(db: D1Database, tokenHash: string) {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export async function purge(db: D1Database, now: number) {
  await db.batch([
    db.prepare('DELETE FROM login_limits WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM captchas WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM challenges WHERE created_at <= ?').bind(now - CHALLENGE_RETENTION),
  ]);
}
