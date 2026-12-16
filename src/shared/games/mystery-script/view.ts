/**
 * 界面看到的剧本杀视图。后台按用户座位裁剪：只有自己人物已解锁的角色本、已公开线索和看得到的发言；
 * 对局结束后，复盘请求才公开全部角色本和发言。
 */

export type MysteryRating = 'general' | 'teen' | 'adult';

export interface MysteryRoleInfo {
  id: string;
  name: string;
  gender: 'female' | 'male' | 'any';
  summary: string;
  /** limea-script 协议地址；没有立绘时为空。 */
  portrait: string | null;
}

/** 已安装剧本的列表项。 */
export interface MysteryScriptSummary {
  scriptId: string;
  digest: string;
  version: string;
  title: string;
  author: string;
  summary: string;
  rating: MysteryRating;
  durationMinutes: [number, number];
  players: number;
  cover: string | null;
  source: 'builtin' | 'market' | 'import';
  broken: boolean;
}

export interface MysteryScriptDetail extends MysteryScriptSummary {
  credits: string | null;
  contentWarning: string | null;
  host: { name: string; portrait: string | null };
  roles: MysteryRoleInfo[];
  acts: { id: string; title: string }[];
  /** 开局页的预计模型调用次数（按每位角色）。 */
  estimatedCallsPerCharacter: number;
}

/** 剧本库（在线目录）条目。 */
export interface MysteryCatalogItem {
  id: string;
  title: string;
  author: string;
  summary: string;
  version: string;
  players: number;
  genders: { female: number; male: number; any: number };
  durationMinutes: [number, number];
  rating: MysteryRating;
  sha256: string;
  compatible: boolean;
  installedVersion: string | null;
  updateAvailable: boolean;
  hasCover: boolean;
}

export interface MysterySeatView {
  id: string;
  kind: 'user' | 'character';
  characterId?: string;
  name: string;
  role: string;
  roleName: string;
  portrait: string | null;
  color: string;
  modelLabel?: string;
}

export interface MysteryLineView {
  lineNo: number;
  stepId: string;
  scope: string;
  seatId: string | null;
  kind: 'say' | 'report' | 'nudge' | 'narrate' | 'recite' | 'note';
  addressee: string | null;
  content: string;
}

export interface MysteryFragmentView {
  id: string;
  title: string;
  text: string;
  advice: string | null;
  holds: string[];
}

export interface MysteryClueView {
  id: string;
  title: string;
  text: string;
  image: string | null;
  act: number;
}

export interface MysteryScopeView {
  scope: string;
  members: string[];
  lines: number;
  maxLines: number;
  done: boolean;
  /** 只有用户所在的范围给出正在思考的人。 */
  thinking: string | null;
  addressee: string | null;
  /** 'round' 为轮流发言（例如自我介绍）。 */
  mode: 'free' | 'round';
  /** 等用户看完的那句发言；点下一位或朗读结束后发 next。 */
  awaiting: number | null;
  /** 下一句已经想好的人。 */
  ready: string | null;
  /** 轮流发言轮到的座位。 */
  turn: string | null;
}

export type MysteryStageView =
  | { type: 'read' }
  | { type: 'narrate' }
  | { type: 'discuss'; scope: MysteryScopeView }
  | {
      type: 'groups';
      phase: 'choose' | 'talk' | 'report';
      groupCount: number;
      groups: string[][];
      scopes: MysteryScopeView[];
      reporter: string | null;
      reportThinking: boolean;
    }
  | {
      type: 'perform';
      action: { kind: 'recite'; seat: string } | { kind: 'pause'; seconds: number } | null;
    }
  | {
      type: 'choice';
      prompt: string;
      options: { id: string; text: string }[];
      noteMaxChars: number;
      submitted: string[];
      mine: { option: string; note: string } | null;
    }
  | { type: 'ending'; parts: { id: string; title?: string; text: string }[] }
  | { type: 'memory'; pending: number };

export interface MysteryMatchView {
  id: string;
  sequence: number;
  status: 'active' | 'paused' | 'finished' | 'abandoned';
  /** 剧本包不可用时的原因；这时不能继续。 */
  unavailable: string | null;
  script: {
    id: string;
    digest: string;
    title: string;
    hostName: string;
    hostPortrait: string | null;
  };
  seats: MysterySeatView[];
  userSeat: string;
  act: { index: number; count: number; id: string; title: string };
  step: { id: string; type: string; title: string | null };
  stage: MysteryStageView;
  book: MysteryFragmentView[];
  clues: MysteryClueView[];
  /** 当前这一幕用户看得到的发言。 */
  lines: MysteryLineView[];
  choices: Record<string, { option: string; note: string; auto: boolean }>;
  finished: boolean;
  modelCalls: number;
}

export interface MysteryMatchSummary {
  id: string;
  status: 'active' | 'paused' | 'finished' | 'abandoned';
  createdAt: number;
  updatedAt: number;
  seatNames: string[];
  title: string;
  /** 当前第几幕（从 0 起）和总幕数；与其他游戏的局数字段同名，主屏“继续游戏”共用。 */
  roundIndex: number;
  roundCount: number;
  unavailable: boolean;
}

/** 复盘：只对已结束的对局开放。 */
export interface MysteryReview {
  books: { seatId: string; role: string; fragments: { title: string; text: string }[] }[];
  choices: Record<string, { option: string; note: string; auto: boolean }>;
}
