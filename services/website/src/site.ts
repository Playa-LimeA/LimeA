// 账号服务只接受对应官网发起的网页请求。
export const origins = {
  website: 'https://playalimea.cn',
  account: 'https://account.playalimea.cn',
} as const;

export const webOrigin = import.meta.env.DEV ? 'http://localhost:5173' : origins.website;
export const accountOrigin = import.meta.env.DEV ? 'http://localhost:8787' : origins.account;

// Only carry recognized site fragments through login. Never accept an external return URL.
function destination(path: string | null) {
  return path &&
    /^(?:features|friends|providers|play|products(?:\/[a-z0-9-]+(?:\/guide)?)?)$/.test(path)
    ? path
    : 'home';
}

export type AuthPage = 'login' | 'register' | 'reset';

export function loginUrl(source: string, page: AuthPage = 'login') {
  const from = destination(source);
  return webOrigin + '/#' + page + (from === 'home' ? '' : '?from=' + from);
}

export function loginReturn() {
  const params = new URLSearchParams(window.location.hash.split('?')[1]);
  return '#' + destination(params.get('from'));
}

const github = 'https://github.com/Playa-LimeA/LimeA';
export const project = {
  github,
  characters: github + '-Characters',
  characterFormat: github + '/blob/dev/docs/characters/character-card-format.md',
  modelGuide: github + '/blob/dev/docs/models/models.md#真实接口验证入口',
  plugins: github + '-Plugins',
  releases: github + '/releases/latest',
  guide: github + '/tree/dev/docs',
} as const;
