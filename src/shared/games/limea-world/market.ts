import { z } from 'zod';

// 只在财务和员工简报中使用。金额均为整元，持久化交易分录另按分记账。
export const marketActions = [
  z.strictObject({ kind: z.literal('buy-license') }),
  z.strictObject({
    kind: z.literal('bid'),
    offer: z.number().int().positive(),
    amount: z.number().int().min(0).max(100000),
  }),
  z.strictObject({
    kind: z.literal('list'),
    project: z.number().int().positive(),
    paused: z.boolean(),
    price: z.number().int().min(0).max(999),
  }),
] as const;
export type MarketAction = z.infer<(typeof marketActions)[number]>;
export const licensePrice = 600;
export interface MarketOffer {
  id: number;
  kind: 'service' | 'sponsor';
  title: string;
  budget: number;
  deadline: number;
  days: number;
  cost: number;
  bid?: number;
  workerId?: string;
  blocked?: 'cash' | 'busy' | 'content';
}
export interface MarketContract extends Pick<
  MarketOffer,
  'id' | 'kind' | 'title' | 'cost' | 'workerId'
> {
  amount: number;
  due: number;
  status: 'working' | 'paid' | 'lost';
}
export interface MarketReport {
  day: number;
  reach: number;
  orders: number;
  refunds: number;
  sales: number;
  media: number;
  services: number;
  returned: number;
  released: number;
  headline: string;
}
/** 月末快照。收支按现金流，盈亏按工资房租实际归属月，补付不重算。 */
export interface MonthReport {
  day: number;
  opening: number;
  closing: number;
  income: number;
  expenses: number;
  payroll: number;
  arrears: number;
  profit: number;
}
export interface MarketView {
  months?: MonthReport[];
  held: number;
  wageReserve: number;
  arrears: number;
  profit: number;
  verdict: 'running' | 'profit' | 'loss' | 'default';
  tools: boolean;
  openSource: boolean;
  rivals: { score: number; price: number; active: boolean }[];
  offers: MarketOffer[];
  contracts: MarketContract[];
  reports: MarketReport[];
  paused: number[];
}
