export type JudgementRole = 'software' | 'content' | 'consumer';

// 软件竞争和调价共用一个购买偏好档位，内容用有效观看占比的百分点。
const preference = 3;
export const judgementImpact = { software: preference, consumer: preference, content: 4 } as const;

/** 只保存通过核验的公开判断。key 绑定当时的版本、报价和关联市场事件。 */
export interface Judgement {
  key: string;
  role: JudgementRole;
  source: 'model' | 'local';
  day: number;
  /** 含当日，公开版本或市场前提改变时提前失效。 */
  until: number;
  project: number;
  title: string;
  price: number;
  trigger: string;
  audience: string;
  evidence: string[];
  level: -1 | 0 | 1;
  reason: string;
  review: string;
}
