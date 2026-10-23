/**
 * 文件名层面的凭据判定。
 *
 * 只按名字判断，不读内容：目的是在提交前把「名字一看就是凭据」的文件标出来，
 * 让用户勾选之前就知道自己在提交什么。判错的代价只是多一个图标，所以宁可多标。
 *
 * 注意 `*.pub` / `.env.example` 这类是公开信息或模板，不算敏感，别误伤。
 */
const CREDENTIAL_NAMES = new Set([
  '.git-credentials',
  '.htpasswd',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
]);

/** 这些后缀基本只装密钥、证书或密钥库。 */
const CREDENTIAL_SUFFIXES = ['.jks', '.key', '.keystore', '.p12', '.pem', '.pfx', '.ppk'];

/** 模板文件是给人看格式的，不含真实凭据。 */
const ENV_TEMPLATES = new Set([
  '.env.defaults',
  '.env.dist',
  '.env.example',
  '.env.sample',
  '.env.template',
]);

export function isSensitivePath(path: string): boolean {
  // git 输出的是正斜杠，但状态面板也可能被别处调用，两种分隔符都认。
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (!name || ENV_TEMPLATES.has(name)) return false;
  if (CREDENTIAL_NAMES.has(name)) return true;
  // .env / .env.local / .env.production.local
  if (name === '.env' || name.startsWith('.env.')) return true;
  if (name.startsWith('credentials')) return true;
  return CREDENTIAL_SUFFIXES.some((suffix) => name.endsWith(suffix));
}
