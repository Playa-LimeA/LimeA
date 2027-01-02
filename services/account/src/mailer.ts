import type { Purpose } from './store.ts';

/** 发信只在这里依赖具体服务商。失败时抛错，错误信息不含收件人和验证码。 */
export async function sendCode(
  env: Env,
  email: string,
  code: string,
  purpose: Purpose,
): Promise<void> {
  const action = purpose === 'register' ? '注册账号' : '重设密码';
  if (env.MAIL_MODE === 'log') {
    console.log(`[dev] ${action}验证码 ${code} -> ${email}`);
    return;
  }
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [email],
      subject: `LimeA ${action}验证码`,
      text: `你正在为 LimeA ${action}，验证码是 ${code}，10 分钟内有效。\n如果不是你本人操作，忽略这封邮件即可。`,
    }),
    signal: AbortSignal.timeout(10_000),
    redirect: 'manual',
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`mail_status_${response.status}`);
}
