import { z } from 'zod';

// 虚拟报价。两种服务分别按 7 个游戏日收费，所有别名共用同一台主机。
export const hostingPlans = {
  free: { name: 'Cloudflare', cost: 0, visits: 100, trials: 30 },
  basic: { name: '阿里云', cost: 100, visits: 500, trials: 150 },
  event: { name: '腾讯云', cost: 249, visits: 1800, trials: 600 },
} as const;
export type HostingPlan = keyof typeof hostingPlans;
export const defaultHost = 'studio.pages.world';
export const domainRates: Readonly<Record<string, readonly [number, number]>> = {
  com: [49, 59],
  cn: [29, 39],
  net: [39, 49],
  org: [39, 49],
  app: [69, 89],
  dev: [49, 69],
  io: [99, 129],
  ai: [149, 169],
  me: [29, 49],
  studio: [19, 89],
  shop: [10, 129],
  site: [10, 99],
  xyz: [10, 79],
  tech: [10, 149],
  online: [10, 199],
  top: [10, 199],
};
export const domainLimit = 8;
export const revisionLimit = 60;
export const bodyLimit = 900;
export const titleLimit = 48;
const positive = z.number().int().positive();
const auto = z.strictObject({
  count: z.number().int().min(0).max(4),
  cap: z.number().int().min(0).max(999),
  floor: z.number().int().min(0).max(1000000),
});
export const hostingCommand = z.strictObject({
  kind: z.literal('hosting'),
  action: z.discriminatedUnion('op', [
    z.strictObject({
      op: z.literal('register'),
      host: z.string().trim().min(1).max(96),
      price: positive.max(10000),
    }),
    z.strictObject({ op: z.literal('renew'), lease: positive, price: positive.max(10000) }),
    z.strictObject({ op: z.literal('automatic'), lease: positive, policy: auto }),
    z.strictObject({
      op: z.literal('plan'),
      plan: z.enum(['free', 'basic', 'event']),
      price: z.number().int().min(0).max(999),
    }),
    z.strictObject({
      op: z.literal('publish'),
      project: positive,
      title: z.string().trim().min(1).max(titleLimit),
      body: z.string().trim().min(1).max(bodyLimit),
    }),
    z.strictObject({ op: z.literal('restore'), version: positive }),
    z.strictObject({ op: z.literal('unpublish'), project: positive }),
  ]),
});
export type HostingCommand = z.infer<typeof hostingCommand>;
export type DomainLease = {
  host: string;
  lease: number;
  since: number;
  /** 到期日开市即停止解析，保留原归属两天。 */
  until: number;
  policy?: z.infer<typeof auto>;
};
export type Edition = {
  project: number;
  version: number;
  title: string;
  body: string;
  day: number;
};
export interface Hosting {
  plan: HostingPlan;
  until: number;
  domains: DomainLease[];
  usedPromos: string[];
  sequence: number;
  versions: Edition[];
  live: { project: number; version: number; since: number }[];
}
export function initialHosting(): Hosting {
  return {
    plan: 'free',
    until: 0,
    domains: [],
    usedPromos: [],
    sequence: 0,
    versions: [],
    live: [],
  };
}
export function hostingCapacity(h: Hosting, day: number) {
  return h.plan === 'free' || day < h.until ? hostingPlans[h.plan].visits : 0;
}
export function trialCapacity(h: Hosting, day: number) {
  return hostingCapacity(h, day) ? hostingPlans[h.plan].trials : 0;
}
export type HostedSite = Pick<Edition, 'project' | 'version' | 'title' | 'body'> & {
  host: string;
  lease: number;
  indexed: boolean;
};
export function hostedSites(h: Hosting, day: number): HostedSite[] {
  if (!hostingCapacity(h, day)) return [];
  const addresses = [
    { host: defaultHost, lease: 0, since: 0 },
    ...h.domains.filter((d) => day < d.until),
  ];
  return h.live.flatMap((page) => {
    const edition = h.versions.find(
      (v) => v.version === page.version && v.project === page.project,
    );
    if (!edition) return [];
    const { title, body, version, project } = edition;
    return addresses.map(({ host, lease, since }) => ({
      host,
      lease,
      version,
      project,
      title,
      body,
      indexed: day > Math.max(since, page.since),
    }));
  });
}

// URL 只用于统一国际化域名表示，永远不以此请求 DNS 或网络资源。
export function normalizeDomain(raw: string) {
  const input = raw
    .trim()
    .toLowerCase()
    .replace(/[。．｡]/g, '.')
    .replace(/\.$/, '');
  if (!/^[\p{L}\p{N}\p{M}-]+\.[a-z]+$/u.test(input) || input.length > 96) return '';
  try {
    const host = new URL('https://' + input).hostname;
    const [name, suffix] = host.split('.');
    if (
      !name ||
      !suffix ||
      !Object.hasOwn(domainRates, suffix) ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)
    )
      return '';
    return host;
  } catch {
    return '';
  }
}

const reserved = new Set([
  'cloudflare.com',
  'aliyun.com',
  'tencent.com',
  'google.com',
  'blibili.com',
  'xiangdao.cn',
  'shiguang.studio',
]);
const introductory = new Set(['studio', 'shop', 'site', 'xyz', 'tech', 'online', 'top']);
export function domainQuote(h: Hosting, raw: string) {
  const host = normalizeDomain(raw);
  if (!host) return;
  const suffix = host.slice(host.indexOf('.') + 1);
  const [first, renewal] = domainRates[suffix]!;
  const promotional = introductory.has(suffix);
  const price = promotional && h.usedPromos.includes(suffix) ? renewal : first;
  const taken = reserved.has(host) || h.domains.some((d) => d.host === host);
  return { host, suffix, price, renewal, promotional, taken };
}

// 售价只在商品按钮上展示，避免调价后旧页面继续报出过时价格。
export function invalidCopy(text: string) {
  return /<\/?[a-z!][^>]*>|[¥￥$]\s*\d|\d(?:[.,]\d+)?\s*(?:元|块钱|人民币|CNY|RMB)/i.test(text);
}
