import type { ChatMessagePart } from '../../../../shared/contracts/chat.ts';
import type { ChatToolView } from '../../../../shared/contracts/tools/tool.ts';
import type { TodoItem } from '../../../../shared/contracts/tools/todo.ts';
import { nativeSearchObservationSchema } from '../../../../shared/contracts/tools/web-search.ts';

/**
 * 精简模式的展示推导：只读持久分块，不改变分块顺序、模型历史或工具状态。
 * 纯函数，便于 `node --test` 直接验证。
 */

/** 摘要类别；数组顺序即摘要中的固定展示顺序。 */
export const PROCESS_CATEGORIES = [
  'created',
  'edited',
  'read',
  'searchFiles',
  'searchWeb',
  'fetchWeb',
  'command',
  'skill',
  'agent',
  'knowledge',
  'browser',
  'mcp',
  'plugin',
  'other',
] as const;
export type ProcessCategory = (typeof PROCESS_CATEGORIES)[number];

export interface ProcessSummary {
  counts: Partial<Record<ProcessCategory, number>>;
  /** 终态为失败、取消或未知的调用数，不计入任何类别。 */
  unsuccessful: number;
}

/** 计划卡片、交互卡片与图库各自展示，不进入计数。 */
const EXCLUDED_TOOLS = new Set(['Todo', 'Ask', 'PopQuiz', 'GenerateImage']);
const AGENT_TOOLS = new Set(['SpawnAgent', 'GetAgent', 'SendAgent', 'WaitAgents', 'StopAgent']);
const UNSUCCESSFUL = new Set(['failed', 'cancelled', 'unknown']);
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'unknown']);

export function isTerminalTool(view: Pick<ChatToolView, 'status'>): boolean {
  return TERMINAL.has(view.status);
}

export function isUnsuccessfulTool(view: Pick<ChatToolView, 'status'>): boolean {
  return UNSUCCESSFUL.has(view.status);
}

/** 写入的具体类别要看结果；尚未完成的写入按编辑展示动作。 */
export function toolCategory(view: Pick<ChatToolView, 'name' | 'result'>): ProcessCategory | null {
  const name = view.name;
  if (EXCLUDED_TOOLS.has(name)) return null;
  if (name === 'Write')
    return view.result?.type === 'file-mutation' && view.result.action === 'created'
      ? 'created'
      : 'edited';
  if (name === 'Edit') return 'edited';
  if (name === 'Read' || name === 'ReadImage') return 'read';
  if (name === 'Glob' || name === 'Grep') return 'searchFiles';
  if (name === 'WebSearch') return 'searchWeb';
  if (name === 'WebFetch') return 'fetchWeb';
  // job 只管理已启动的后台命令（查状态、取输出、停止），不算新命令。
  if (name === 'shell') return 'command';
  if (name === 'job') return null;
  if (name === 'Skill') return 'skill';
  if (AGENT_TOOLS.has(name)) return 'agent';
  if (name.startsWith('Knowledge')) return 'knowledge';
  if (name.startsWith('Browser')) return 'browser';
  if (name.startsWith('mcp_')) return 'mcp';
  if (name.startsWith('plugin_')) return 'plugin';
  return 'other';
}

function inputField(view: Pick<ChatToolView, 'input'>, key: string): string | undefined {
  const input = view.input as Record<string, unknown> | undefined;
  const value = input?.[key];
  return typeof value === 'string' && value ? value : undefined;
}

function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\.\//, '');
}

/** 去重身份：文件按路径、网页按网址、技能按名称；取不到时退回单次调用。 */
function identity(view: ChatToolView, category: ProcessCategory): string | null {
  switch (category) {
    case 'created':
    case 'edited': {
      const path =
        (view.result?.type === 'file-mutation' ? view.result.filePath : undefined) ??
        inputField(view, 'file_path');
      return path ? normalizePath(path) : null;
    }
    case 'read': {
      const path = inputField(view, 'file_path');
      return path ? normalizePath(path) : (inputField(view, 'image_ref_id') ?? null);
    }
    case 'fetchWeb':
      return inputField(view, 'url') ?? null;
    case 'skill':
      return inputField(view, 'name') ?? null;
    default:
      return null;
  }
}

function nativeSearchActivityId(part: ChatMessagePart): string | null {
  if (part.kind !== 'search') return null;
  try {
    const parsed = JSON.parse(part.text) as { observation?: unknown };
    const observation = nativeSearchObservationSchema.safeParse(parsed.observation);
    return observation.success && observation.data.type === 'activity' ? observation.data.id : null;
  } catch {
    return null;
  }
}

/**
 * 按类别汇总已结束的工具调用。只有成功调用进入类别；
 * 失败、取消或未知的调用单独计数，避免把没做成的事写成“已编辑”。
 */
export function summarizeProcess(parts: readonly ChatMessagePart[]): ProcessSummary {
  const identities = new Map<ProcessCategory, Set<string>>();
  const calls = new Map<ProcessCategory, number>();
  const nativeSearches = new Set<string>();
  let unsuccessful = 0;

  for (const part of parts) {
    const activity = nativeSearchActivityId(part);
    if (activity) {
      nativeSearches.add(activity);
      continue;
    }
    const view = part.kind === 'tool' ? part.tool : undefined;
    if (!view || !isTerminalTool(view)) continue;
    const category = toolCategory(view);
    if (!category) continue;
    if (isUnsuccessfulTool(view)) {
      unsuccessful += 1;
      continue;
    }
    const key = identity(view, category);
    if (key === null) calls.set(category, (calls.get(category) ?? 0) + 1);
    else {
      const set = identities.get(category) ?? new Set<string>();
      set.add(key);
      identities.set(category, set);
    }
  }

  // 本轮新建后又修改的文件只算“创建”。
  const created = identities.get('created');
  const edited = identities.get('edited');
  if (created && edited) for (const path of created) edited.delete(path);

  const counts: ProcessSummary['counts'] = {};
  for (const category of PROCESS_CATEGORIES) {
    const total =
      (identities.get(category)?.size ?? 0) +
      (calls.get(category) ?? 0) +
      (category === 'searchWeb' ? nativeSearches.size : 0);
    if (total > 0) counts[category] = total;
  }
  return { counts, unsuccessful };
}

/** 本条消息里最后一次成功的待办结果；失败的调用不覆盖上一份计划。 */
export function latestTodo(parts: readonly ChatMessagePart[]): TodoItem[] | null {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const view = parts[index]!.tool;
    if (view?.name === 'Todo' && view.status === 'succeeded' && view.result?.type === 'todo')
      return view.result.items.length > 0 ? view.result.items : null;
  }
  return null;
}

/** 取正文第一行可读文字：去掉常见 Markdown 标记，按字符上限截断。 */
export function firstLine(text: string, limit = 160): string {
  const line =
    text
      .split('\n')
      .map((value) => value.trim())
      .find((value) => value && !value.startsWith('```')) ?? '';
  const plain = line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:[-*+]|\d+\.)\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|~~|`)/g, '')
    .trim();
  return plain.length > limit ? plain.slice(0, limit - 1) + '…' : plain;
}

export type ProcessActivity =
  | { kind: 'approval'; part: ChatMessagePart }
  | { kind: 'question'; part: ChatMessagePart }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; part: ChatMessagePart; category: ProcessCategory }
  | { kind: 'thinking' };

/**
 * 运行中活动行的内容。等待用户处理优先；其次是模型最近一段过程正文，
 * 它是模型自述的当前进度；没有正文时用正在执行的工具；都没有则是思考。
 */
export function currentActivity(processParts: readonly ChatMessagePart[]): ProcessActivity {
  for (const part of processParts) {
    if (part.tool?.approvalPending) return { kind: 'approval', part };
    if (part.tool?.questionPending) return { kind: 'question', part };
  }
  for (let index = processParts.length - 1; index >= 0; index -= 1) {
    const part = processParts[index]!;
    if (part.kind !== 'text') continue;
    const text = firstLine(part.text);
    if (text) return { kind: 'text', text };
  }
  for (let index = processParts.length - 1; index >= 0; index -= 1) {
    const part = processParts[index]!;
    const view = part.tool;
    if (!view || isTerminalTool(view)) continue;
    const category = toolCategory(view);
    if (category) return { kind: 'tool', part, category };
  }
  return { kind: 'thinking' };
}

/** 正在执行的工具的简短目标：命令首行、文件名、搜索词或网址。 */
export function toolTarget(view: Pick<ChatToolView, 'name' | 'input'>): string {
  const command = inputField(view, 'command');
  if (command) return firstLine(command, 80);
  const path = inputField(view, 'file_path');
  if (path) return normalizePath(path).split('/').pop() ?? path;
  return (
    inputField(view, 'pattern') ??
    inputField(view, 'query') ??
    inputField(view, 'url') ??
    inputField(view, 'name') ??
    ''
  );
}

/**
 * 需要在时间线外常驻显示的工具：等待审批或作答、问题卡与抽查，以及未成功的调用。
 * 这些项不能被摘要或折叠盖住。
 */
export function isPinnedTool(view: ChatToolView): boolean {
  return (
    Boolean(view.approvalPending) ||
    Boolean(view.questionPending) ||
    view.name === 'Ask' ||
    view.name === 'PopQuiz' ||
    isUnsuccessfulTool(view)
  );
}
