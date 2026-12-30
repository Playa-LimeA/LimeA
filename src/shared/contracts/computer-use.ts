import type { PermissionMode } from './workspaces.ts';
import type { AskAnswer, AskQuestionView } from './tools/ask.ts';
import { z } from 'zod';

export const computerTools = [
  'ComputerControl',
  'ComputerRead',
  'ComputerScreenshot',
  'ComputerAct',
  'ComputerWait',
] as const;
export type ComputerTool = (typeof computerTools)[number];
export function isComputerTool(name: string): name is ComputerTool {
  return computerTools.some((t) => t === name);
}
const term = z.string().trim().min(1).max(100);
const coord = z.number().int().min(0).max(1599);
const action = z.enum(['invoke', 'setValue', 'pressKey', 'scroll', 'click', 'mouseMove']);
const key = z.enum([
  'left',
  'right',
  'up',
  'down',
  'home',
  'end',
  'w',
  'a',
  's',
  'd',
  'q',
  'e',
  'f',
  'r',
  't',
  'm',
  'b',
  'j',
  'c',
  'v',
  'g',
  'i',
  'l',
  'u',
  'p',
  'x',
  'z',
  '1',
  '2',
  '3',
  '4',
  '5',
  'space',
  'escape',
  'tab',
]);
export const requestComputerSchema = z.strictObject({ action: z.literal('request') });
export const computerSchemas = {
  ComputerControl: z.strictObject({ action: z.enum(['status', 'release', 'assist', 'switch']) }),
  ComputerRead: z.strictObject({ keyword: term.optional(), role: term.optional() }),
  ComputerScreenshot: z.strictObject({}),
  ComputerWait: z.strictObject({
    keyword: term,
    condition: z.enum(['appears', 'disappears', 'changes']),
    timeoutMs: z.number().int().min(250).max(10000).optional(),
  }),
  ComputerAct: z
    .strictObject({
      action,
      observationId: z.string().uuid(),
      ref: z
        .string()
        .regex(/^e\d{1,4}$/)
        .optional(),
      text: z
        .string()
        .min(1)
        .max(500)
        .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
        .optional(),
      key: key.optional(),
      x: coord.optional(),
      y: coord.optional(),
      lines: z.number().int().min(-10).max(10).optional(),
    })
    .refine((v) => {
      const required = {
        invoke: ['ref'],
        setValue: ['ref', 'text'],
        pressKey: ['ref', 'key'],
        click: ['x', 'y'],
        mouseMove: ['x', 'y'],
        scroll: ['x', 'y', 'lines'],
      }[v.action];
      if (v.action === 'pressKey' && v.ref === undefined)
        return !!v.key && Object.keys(v).length === 3;
      return (
        required.every((k) => Object.hasOwn(v, k)) &&
        Object.keys(v).length === required.length + 2 &&
        v.lines !== 0
      );
    }),
};
// Desktop input has its own schema. Window grants never accept desktop shortcuts or window refs.
export const desktopKeys = [
  ...key.options,
  'h',
  'k',
  'n',
  'o',
  'y',
  '0',
  '6',
  '7',
  '8',
  '9',
  'enter',
  'backspace',
  'delete',
  'pageup',
  'pagedown',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
  'ctrl+a',
  'ctrl+c',
  'ctrl+v',
  'ctrl+x',
  'ctrl+z',
  'ctrl+y',
  'ctrl+f',
  'ctrl+l',
  'ctrl+s',
  'ctrl+n',
  'ctrl+o',
  'ctrl+t',
  'ctrl+w',
  'ctrl+tab',
  'ctrl+shift+tab',
  'ctrl+left',
  'ctrl+right',
  'ctrl+home',
  'ctrl+end',
  'alt+tab',
  'alt+shift+tab',
  'alt+left',
  'alt+right',
  'alt+enter',
  'shift+tab',
  'shift+enter',
  'win+d',
  'win+e',
] as const;
export const desktopSchemas = {
  ...computerSchemas,
  ComputerControl: z.strictObject({ action: z.enum(['status', 'assist', 'release']) }),
  ComputerWait: z.strictObject({
    timeoutMs: z.number().int().min(250).max(15000).optional(),
  }),
  ComputerAct: z
    .strictObject({
      action,
      observationId: z.string().uuid(),
      ref: z
        .string()
        .regex(/^w[1-9]\d*$/)
        .optional(),
      text: z
        .string()
        .min(1)
        .max(1000)
        .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
        .optional(),
      key: z.enum(desktopKeys).optional(),
      x: coord.optional(),
      y: coord.optional(),
      lines: z.number().int().min(-20).max(20).optional(),
      button: z.enum(['left', 'right', 'middle']).optional(),
      count: z.union([z.literal(1), z.literal(2)]).optional(),
      endX: coord.optional(),
      endY: coord.optional(),
    })
    .refine((v) => {
      const required = {
        invoke: ['ref'],
        setValue: ['text'],
        pressKey: ['key'],
        scroll: ['x', 'y', 'lines'],
        click: ['x', 'y'],
        mouseMove:
          v.endX === undefined && v.endY === undefined ? ['x', 'y'] : ['x', 'y', 'endX', 'endY'],
      }[v.action];
      const allowed = [
        'observationId',
        'action',
        ...required,
        ...(v.action === 'click' ? ['button', 'count'] : []),
      ];
      return (
        required.every((k) => Object.hasOwn(v, k)) &&
        Object.keys(v).every((k) => allowed.includes(k)) &&
        v.lines !== 0
      );
    }),
};
export type DesktopAct = z.infer<typeof desktopSchemas.ComputerAct>;
export type ComputerAct = z.infer<typeof computerSchemas.ComputerAct>;
export const computerInputSchema = z.strictObject({
  token: z.string().uuid(),
  action: action.optional(),
});
export type ComputerInput =
  z.infer<typeof computerInputSchema> | z.infer<typeof requestComputerSchema>;
export const computerResultSchema = z.strictObject({
  type: z.literal('computer'),
  content: z.string().max(512),
  outcome: z.enum(['observed', 'not-sent', 'responded', 'review', 'unknown', 'paused']),
});
export type ComputerResult = z.infer<typeof computerResultSchema>;
export type ComputerImage = { data: string; width: number; height: number };
export type Observation = { id: string; text: string; image?: ComputerImage };
export const shortcuts = [
  'Ctrl+Alt+Shift+Escape',
  'Ctrl+Alt+Shift+F12',
  'Ctrl+Alt+Shift+F10',
] as const;
export type ComputerPreferences = {
  enabled: boolean;
  confirmBeforeControl: boolean;
  allowWindowSelection: boolean;
  shortcut: (typeof shortcuts)[number];
  screenshots: boolean;
  actions: boolean;
};
export function canSelectComputerWindow(prefs: ComputerPreferences) {
  return prefs.confirmBeforeControl && prefs.allowWindowSelection;
}

// Both the composer and the assistant request use the same start policy.
// The host checks the actual model and permission again when the run binds.
export function computerStartMode(prefs: ComputerPreferences, full: boolean, vision: boolean) {
  if (!prefs.confirmBeforeControl) {
    if (!prefs.enabled)
      return { kind: 'unavailable', message: '请先在「设置 → 电脑控制」启用电脑控制。' } as const;
    if (full && vision) return { kind: 'direct' } as const;
  } else {
    if (full && vision) return { kind: 'confirm' } as const;
    if (canSelectComputerWindow(prefs)) return { kind: 'window' } as const;
  }
  const reason = full
    ? '当前模型不支持桌面截图，请换用支持图片的模型'
    : '整个桌面需要「完全访问」权限';
  return {
    kind: 'unavailable',
    message: reason + '。也可以在「设置 → 电脑控制」开启弹窗确认和窗口选择。',
  } as const;
}

export const desktopRequest = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('settings'),
    enabled: z.boolean(),
    confirmBeforeControl: z.boolean().default(true),
    allowWindowSelection: z.boolean().default(false),
    shortcut: z.enum(shortcuts),
    screenshots: z.boolean(),
    actions: z.boolean(),
  }),
  z.strictObject({ kind: z.literal('prepare-desktop'), sessionId: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('select'),
    id: z.string().uuid(),
    visual: z.boolean().optional(),
    desktop: z.literal(true).optional(),
    promptId: z.string().uuid().optional(),
    sessionId: z.string().min(1),
    screenshots: z.boolean(),
    actions: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('view'),
    sessionId: z.string().optional(),
    preview: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal('decline'), promptId: z.string().uuid() }),
  z.strictObject({
    kind: z.enum([
      'desktop-offer',
      'windows',
      'pause',
      'resume',
      'stop',
      'resolve',
      'discard',
      'health',
    ]),
  }),
]);
export type DesktopRequest = z.infer<typeof desktopRequest>;
export interface ComputerView extends ComputerPreferences {
  supported: boolean;
  health: string;
  hotkey: boolean;
  pending: boolean;
  message: string;
  notice?: string;
  prompt?: { id: string; sessionId: string; vision: boolean; full: boolean };
  pickerRoute?: string;
  desktopChoice?: { id: string; displays: number; shortcut: ComputerPreferences['shortcut'] };
  choices?: { id: string; label: string; game?: boolean }[];
  selection?: { ticket: string; label: string; sessionId: string };
  task?: {
    desktop?: boolean;
    visual?: boolean;
    continuous: boolean;
    waitingForWindow?: boolean;
    label: string;
    sessionId: string;
    paused: boolean;
    actions: boolean;
    screenshots: boolean;
    events: string[];
    at?: number;
    summary?: string;
    image?: ComputerImage;
    point?: { x: number; y: number };
  };
}
export type ComputerHostRequest = { runId: string } & (
  | {
      kind: 'bind';
      ticket: string;
      interactive?: boolean;
      sessionId: string;
      workspaceId: string;
      requestKey: string;
      route: string;
      vision: boolean;
      permissionMode: PermissionMode;
    }
  // suspend/unsuspend bracket a wait for the user's reply; busy/idle bracket ordinary tools.
  | { kind: 'gate' | 'end' | 'unsuspend' | 'reveal' | 'busy' | 'idle' }
  // bubble：回应走提问气泡，整桌面不必露出主窗。
  | { kind: 'suspend'; bubble?: boolean }
  | { kind: 'prompt'; questions: AskQuestionView[] }
  | { kind: 'tool'; epoch: number; executionId: string; name: ComputerTool; input: unknown }
);
export interface ComputerReply {
  desktop?: boolean;
  continuous?: boolean;
  visual?: boolean;
  epoch: number;
  result: ComputerResult;
  observation?: Observation;
  answers?: AskAnswer[];
}
export type ComputerHostPort = (request: ComputerHostRequest) => Promise<ComputerReply>;
export function receipt(outcome: ComputerResult['outcome'], content: string): ComputerResult {
  return { type: 'computer', outcome, content };
}

export interface ComputerApi {
  computerRequest(input: DesktopRequest): Promise<ComputerView>;
}
