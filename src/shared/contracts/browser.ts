import { z } from 'zod';

const id = z.string().min(1).max(128);
export const browserSensitiveActionsSchema = z
  .object({
    passwords: z.boolean(),
    verificationCodes: z.boolean(),
    payments: z.boolean(),
  })
  .strict();
export type BrowserSensitiveActions = z.infer<typeof browserSensitiveActionsSchema>;
export const DEFAULT_BROWSER_SENSITIVE_ACTIONS: BrowserSensitiveActions = {
  passwords: false,
  verificationCodes: false,
  payments: false,
};
export const browserSettingsSchema = z
  .object({
    isolateSessions: z.boolean(),
    requireHumanAssistance: z.boolean().default(true),
    sensitiveActions: browserSensitiveActionsSchema.default(DEFAULT_BROWSER_SENSITIVE_ACTIONS),
  })
  .strict();
export type BrowserSettings = z.infer<typeof browserSettingsSchema>;
export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  isolateSessions: false,
  requireHumanAssistance: true,
  sensitiveActions: DEFAULT_BROWSER_SENSITIVE_ACTIONS,
};
export const browserPageSchema = z
  .object({
    pageId: id,
    sessionId: id,
    profileId: id,
    url: z.string().max(8192),
    title: z.string().max(512),
    status: z.enum(['suspended', 'live', 'closed', 'unknown']),
  })
  .strict();
export type BrowserPage = z.infer<typeof browserPageSchema>;
export const BROWSER_ZOOM_PERCENTAGES = [50, 67, 80, 90, 100] as const;
const browserZoomPercentSchema = z.literal(BROWSER_ZOOM_PERCENTAGES);
export interface BrowserPageState {
  pageId: string;
  controlled: boolean;
  loading: boolean;
  zoomPercent: number;
  error?: 'load-failed' | 'popup-blocked' | 'popup-failed';
}
export interface BrowserDisplayHint {
  pageId: string;
  revision: number;
}
/** Main-process popup ticket; never accepted from the renderer or model. */
export interface BrowserPopupRequest {
  sessionId: string;
  sourcePageId: string;
  token: string;
  url: string;
}
export interface BrowserProfile {
  profileId: string;
  isolated: boolean;
}

export const browserTools = [
  'BrowserControl',
  'BrowserTabs',
  'BrowserNavigate',
  'BrowserRead',
  'BrowserInspect',
  'BrowserAct',
  'BrowserScreenshot',
  'BrowserWait',
] as const;
export type BrowserToolName = (typeof browserTools)[number];
export function isBrowserTool(name: string): name is BrowserToolName {
  return (browserTools as readonly string[]).includes(name);
}
const target = { pageId: id };
const element = { ...target, observationId: id, ref: id };
export const browserToolSchemas = {
  BrowserControl: z
    .object({
      action: z.enum(['start', 'status', 'select', 'release', 'assist']),
      pageId: id.optional(),
      reason: z.string().min(1).max(800).optional(),
    })
    .strict(),
  BrowserTabs: z
    .object({
      action: z.enum(['list', 'create', 'close']),
      pageId: id.optional(),
      url: z.string().max(8192).optional(),
    })
    .strict(),
  BrowserNavigate: z
    .object({
      ...target,
      action: z.enum(['goto', 'back', 'forward', 'reload']),
      url: z.string().max(8192).optional(),
    })
    .strict(),
  BrowserRead: z
    .object({
      ...target,
      frameId: id.optional(),
      mode: z.enum(['overview', 'text', 'region']).optional(),
      observationId: id.optional(),
      ref: id.optional(),
      roles: z.array(z.string().min(1).max(64)).min(1).max(16).optional(),
      nameContains: z.string().min(1).max(200).optional(),
      offset: z.number().int().min(0).max(100000).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    })
    .strict()
    .superRefine((value, context) => {
      if ((value.ref || (value.offset ?? 0) > 0) && !value.observationId)
        context.addIssue({ code: 'custom', message: 'ref and continuation require observationId' });
      if (value.mode === 'region' && !value.ref)
        context.addIssue({ code: 'custom', message: 'region requires ref' });
    }),
  BrowserInspect: z
    .object({
      ...element,
      section: z.enum(['summary', 'computed', 'rules']).optional(),
      properties: z.array(z.string().min(1).max(128)).min(1).max(32).optional(),
      offset: z.number().int().min(0).max(100000).optional(),
      limit: z.number().int().min(1).max(20).optional(),
    })
    .strict(),
  BrowserAct: z
    .object({
      ...target,
      action: z.enum([
        'click',
        'fill',
        'append',
        'clear',
        'select',
        'press',
        'scroll',
        'hover',
        'drag',
        'mouse_down',
        'mouse_move',
        'mouse_up',
      ]),
      observationId: id.optional(),
      ref: id.optional(),
      text: z.string().max(10000).optional(),
      key: z
        .enum([
          'Enter',
          'Escape',
          'Tab',
          'ArrowUp',
          'ArrowDown',
          'ArrowLeft',
          'ArrowRight',
          'Backspace',
          'Delete',
          'Home',
          'End',
          'PageUp',
          'PageDown',
        ])
        .optional(),
      deltaY: z.number().int().min(-2000).max(2000).optional(),
      toRef: id.optional(),
      position: z
        .object({ x: z.number().min(0).max(10000), y: z.number().min(0).max(10000) })
        .strict()
        .optional(),
      toPosition: z
        .object({ x: z.number().min(0).max(10000), y: z.number().min(0).max(10000) })
        .strict()
        .optional(),
    })
    .strict(),
  BrowserScreenshot: z.object(target).strict(),
  BrowserWait: z
    .object({
      ...target,
      condition: z.enum(['text', 'url', 'loaded']),
      value: z.string().max(1000).optional(),
      timeoutMs: z.number().int().min(100).max(15000).default(5000),
    })
    .strict(),
};
export type BrowserInput = z.infer<(typeof browserToolSchemas)[BrowserToolName]>;
export const browserResultSchema = z
  .object({
    type: z.literal('browser'),
    action: z.string(),
    pageId: id.optional(),
    pages: z.array(browserPageSchema).max(32).optional(),
    content: z.string().max(28000),
    observationId: id.optional(),
    outcome: z.enum(['completed', 'timeout', 'blocked']).default('completed'),
  })
  .strict();
export type BrowserResult = z.infer<typeof browserResultSchema>;

export const BROWSER_HOME_URL = 'https://www.bing.com/';
export const BROWSER_ADDRESS_LIMIT = 8192;

export const browserUiRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('settings') }).strict(),
  z.object({ action: z.literal('save-settings'), settings: browserSettingsSchema }).strict(),
  z.object({ action: z.literal('clear-cookies') }).strict(),
  z.object({ action: z.literal('list'), sessionId: id }).strict(),
  z
    .object({
      action: z.literal('create'),
      sessionId: id,
      home: z.enum(['if-empty', 'new-tab']).optional(),
    })
    .strict(),
  z.object({ action: z.literal('close'), sessionId: id, pageId: id }).strict(),
  z.object({ action: z.literal('stop'), sessionId: id, pageId: id }).strict(),
  z
    .object({
      action: z.literal('zoom'),
      sessionId: id,
      pageId: id,
      zoomPercent: browserZoomPercentSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('navigate'),
      sessionId: id,
      pageId: id,
      url: z.string().max(BROWSER_ADDRESS_LIMIT),
    })
    .strict(),
  z.object({ action: z.literal('takeover'), sessionId: id }).strict(),
]);
export type BrowserUiRequest = z.infer<typeof browserUiRequestSchema>;
export type BrowserUiReply = {
  settings?: BrowserSettings;
  pages?: BrowserPage[];
  states?: BrowserPageState[];
  display?: BrowserDisplayHint;
  clearedProfiles?: number;
};
export const browserMountSchema = z
  .object({
    mountId: id,
    sequence: z.number().int().nonnegative(),
    sessionId: id,
    pageId: id.nullable(),
    bounds: z
      .object({
        x: z.number().int().min(0).max(30000),
        y: z.number().int().min(0).max(30000),
        width: z.number().int().min(1).max(10000),
        height: z.number().int().min(1).max(10000),
      })
      .strict()
      .optional(),
  })
  .strict();
export type BrowserMount = z.infer<typeof browserMountSchema>;
export interface BrowserApi {
  browserRequest(input: BrowserUiRequest): Promise<BrowserUiReply>;
  browserMount(input: BrowserMount): Promise<void>;
}

/** 只有后台装配层可以构造，模型与渲染进程均不能传入租约或登录分区。 */
export type BrowserHostRequest =
  | { action: 'assist'; sessionId: string; pageId: string; runId: string }
  | { action: 'control-state'; sessionId: string; runId: string }
  | { action: 'state'; sessionId: string }
  | { action: 'origins'; sessionId: string; input: BrowserInput }
  | { action: 'create'; page: BrowserPage; runId?: string }
  | { action: 'popup'; page: BrowserPage; token: string }
  | { action: 'close'; sessionId: string; pageId: string; runId?: string }
  | { action: 'stop'; sessionId: string; pageId: string }
  | {
      action: 'zoom';
      sessionId: string;
      pageId: string;
      zoomPercent: z.infer<typeof browserZoomPercentSchema>;
    }
  | {
      action: 'revoke';
      sessionId?: string;
      /** 停止、关闭只在目标页正被控制时中断运行；显式接管不带此条件。 */
      ifControllingPageId?: string;
      runId?: string;
      manual?: boolean;
      permanent?: boolean;
      finished?: boolean;
    }
  | {
      action: 'open';
      sessionId: string;
      pageId: string;
      url: string;
      origins: string[];
      full: boolean;
      manual?: boolean;
      runId?: string;
    }
  | { action: 'clear-cookies'; profileIds: string[] }
  | {
      action: 'execute';
      sessionId: string;
      runId: string;
      tool: BrowserToolName;
      input: BrowserInput;
      origins: string[];
      full: boolean;
      interactive: boolean;
      sensitiveActions?: BrowserSensitiveActions;
    };
export interface BrowserHostReply {
  control?: {
    state: 'not-acquired' | 'owned' | 'busy' | 'revoked' | 'unavailable';
    pageId?: string;
  };
  origins?: string[];
  states?: BrowserPageState[];
  display?: BrowserDisplayHint;
  result?: BrowserResult;
  png?: Uint8Array;
  page?: BrowserPage;
}
export interface BrowserHostPort {
  request(input: BrowserHostRequest, signal?: AbortSignal): Promise<BrowserHostReply>;
}

export class BrowserError extends Error {
  readonly code: string;
  readonly uncertain: boolean;
  constructor(code: string, uncertain = false) {
    super(
      code === 'browser-control-revoked' || code === 'browser-transport-timeout'
        ? `${code}: Browser control for this run has ended. Do not retry or replay the action in this run. Ask the user to check the page and start a new run if needed.`
        : `${code}${browserRecovery[code] ? ': ' + browserRecovery[code] : ''}`,
    );
    this.code = code;
    this.uncertain = uncertain;
  }
}

const browserRecovery: Record<string, string> = {
  'browser-control-required':
    'This tool has not executed. This run has no control of the requested page. Use BrowserControl select with pageId first; if the page is unknown, list BrowserTabs, or use BrowserControl start when no page exists. Pages survive runs; control and observations do not.',
  'browser-control-busy':
    'Another run owns the page. Do not take over or repeatedly retry; continue independent work or ask the user how to proceed.',
  'browser-observation-stale':
    'The observation expired, was evicted, or was invalidated by a page/control change. Do a fresh BrowserRead without observationId, ref or offset, then locate the target again. Do not reuse old offsets/refs against the new snapshot or automatically replay an action.',
  'browser-observation-read-only':
    'This retained observation is readable but cannot be used by BrowserAct or BrowserInspect. Use the current observation, or capture a fresh BrowserRead and identify the target again. Old reads never promote old refs to current refs.',
  'browser-element-missing':
    'This ref was not returned by the specified observation or its element is gone. Read/filter that observation for a valid ref; for a current action, obtain a fresh BrowserRead. Do not guess a replacement ref.',
  'browser-frame-unavailable':
    'The frame no longer exists. Obtain a fresh BrowserRead and use a returned frameId; do not reuse the old frame identity.',
  'browser-frame-mismatch':
    'The region ref belongs to a different frameId. Use the frame returned with that ref, or remove the conflicting frameId.',
  'browser-reading-cache-limit':
    'The captured observation exceeds the bounded reading cache. No action was executed. Narrow the page content before retrying; do not loop on the same request.',
  'browser-sensitive-input':
    'The browser settings do not allow this sensitive interaction. Do not bypass the setting. Ask for user input/decision with Ask, or request BrowserControl assist when the user must operate the page.',
  'browser-result-unknown':
    'Completion could not be confirmed. Never automatically replay the action. Check control status and inspect the actual page if permitted, or ask the user to verify the outcome.',
};

export function browserOrigin(input: string): string {
  if (input === 'about:blank') return input;
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname)
    throw new Error('browser-invalid-url');
  return url.origin;
}
