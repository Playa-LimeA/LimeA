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
export interface BrowserPageState {
  pageId: string;
  controlled: boolean;
  loading: boolean;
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
  BrowserRead: z.object({ ...target, frameId: id.optional() }).strict(),
  BrowserInspect: z.object(element).strict(),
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

export const browserUiRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('settings') }).strict(),
  z.object({ action: z.literal('save-settings'), settings: browserSettingsSchema }).strict(),
  z.object({ action: z.literal('clear-cookies') }).strict(),
  z.object({ action: z.literal('list'), sessionId: id }).strict(),
  z.object({ action: z.literal('create'), sessionId: id }).strict(),
  z.object({ action: z.literal('close'), sessionId: id, pageId: id }).strict(),
  z.object({ action: z.literal('stop'), sessionId: id, pageId: id }).strict(),
  z
    .object({ action: z.literal('navigate'), sessionId: id, pageId: id, url: z.string().max(8192) })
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
  | { action: 'state'; sessionId: string }
  | { action: 'origins'; sessionId: string; input: BrowserInput }
  | { action: 'create'; page: BrowserPage; runId?: string }
  | { action: 'popup'; page: BrowserPage; token: string }
  | { action: 'close'; sessionId: string; pageId: string; runId?: string }
  | { action: 'stop'; sessionId: string; pageId: string }
  | {
      action: 'revoke';
      sessionId?: string;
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
        : code,
    );
    this.code = code;
    this.uncertain = uncertain;
  }
}

export function browserOrigin(input: string): string {
  if (input === 'about:blank') return input;
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname)
    throw new Error('browser-invalid-url');
  return url.origin;
}
