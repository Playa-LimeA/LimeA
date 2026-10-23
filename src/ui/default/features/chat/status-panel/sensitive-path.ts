/**
 * 文件名层面的凭据判定。
 *
 * 只按名字判断，不读内容：目的是在提交前把「名字一看就像凭据」的文件标出来，
 * 让用户勾选之前就知道自己在提交什么。判错的代价只是多一个图标，所以宁可多标。
 *
 * 结果分两档，只影响提示文案，不影响是否标记：
 *   secret —— 基本可以确定是密钥/凭据，进仓库就是事故；
 *   config —— 团队共享的配置文件，可能含 token，也可能完全没问题。
 * 注意 `*.pub` / `.env.example` 这类是公开信息或模板，不算敏感，别误伤。
 */
export type SensitiveKind = 'secret' | 'config';

/** 一定装着凭据的文件名。 */
const SECRET_NAMES = new Set([
  '.git-credentials',
  '.htpasswd',
  '.pgpass',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
]);

/** 可能含 token 的共享配置，团队里常常是正常文件。 */
const CONFIG_NAMES = new Set(['.netrc', '.npmrc', '.pypirc']);

/** 通常只装密钥、证书或密钥库的后缀。 */
const SECRET_SUFFIXES = [
  '.jks',
  '.key',
  '.keystore',
  '.p8',
  '.p12',
  '.pem',
  '.pfx',
  '.ppk',
  '.secret',
  '.secrets',
];

/** 各种 secrets 清单文件。 */
const SECRET_FILES = new Set(['secrets.json', 'secrets.toml', 'secrets.yaml', 'secrets.yml']);

/** 模板文件是给人看格式的，不含真实凭据。 */
const ENV_TEMPLATES = new Set([
  '.env.defaults',
  '.env.dist',
  '.env.example',
  '.env.sample',
  '.env.template',
]);

function fileName(path: string): string {
  // git 输出的是正斜杠，但状态面板也可能被别处调用，两种分隔符都认。
  return path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
}

export function sensitiveKind(path: string): SensitiveKind | null {
  const name = fileName(path);
  if (!name || ENV_TEMPLATES.has(name)) return null;

  if (CONFIG_NAMES.has(name)) return 'config';
  if (SECRET_NAMES.has(name)) return 'secret';
  // .env / .env.local / .env.production.local
  if (name === '.env' || name.startsWith('.env.')) return 'secret';
  if (name.startsWith('credentials')) return 'secret';
  if (SECRET_FILES.has(name)) return 'secret';
  return SECRET_SUFFIXES.some((suffix) => name.endsWith(suffix)) ? 'secret' : null;
}

export function isSensitivePath(path: string): boolean {
  return sensitiveKind(path) !== null;
}
