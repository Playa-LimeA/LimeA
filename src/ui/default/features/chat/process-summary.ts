import type {
  ChatMessage,
  ChatMessagePart,
  ChatMessageStatus,
} from '../../../../shared/contracts/chat.ts';
import type { ChatToolView } from '../../../../shared/contracts/tools/tool.ts';
import type { TodoItem } from '../../../../shared/contracts/tools/todo.ts';
import { nativeSearchKey, readNativeSearchPart } from './native-search-parts.ts';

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
  'computer',
  'browser',
  'mcp',
  'plugin',
  'other',
] as const;
export type ProcessCategory = (typeof PROCESS_CATEGORIES)[number];

export type ProcessSummary = Partial<Record<ProcessCategory, number>>;

/** 只有正常渲染在精简主会话中的中断消息接管请求提示。 */
export function ownsCompactInterruption(
  message: Pick<ChatMessage, 'role' | 'status' | 'source' | 'command'> | undefined,
  compactMain: boolean,
): boolean {
  return (
    compactMain &&
    message?.role === 'assistant' &&
    message.status === 'interrupted' &&
    message.source !== 'command-notification' &&
    message.command?.modelVisible !== false
  );
}

type RunningToolActivity =
  | 'reading'
  | 'writing'
  | 'editing'
  | 'searchingFiles'
  | 'searchingWeb'
  | 'openingWeb'
  | 'runningCommand'
  | 'waitingForAgents'
  | 'callingAgent'
  | 'updatingPlan'
  | 'usingComputer'
  | 'usingBrowser'
  | 'generatingImage'
  | 'gradingQuiz'
  | 'usingTool';

type ProcessActivity =
  | { kind: 'parallel'; count: number }
  | {
      kind:
        | RunningToolActivity
        | 'generating'
        | 'thinking'
        | 'replying'
        | 'awaitingApproval'
        | 'awaitingAnswer'
        | 'awaitingQuizContinue'
        | 'waitingForCommand'
        | 'compacting'
        | 'retrying';
    };

const TOOL_ACTIVITY_BY_CATEGORY: Partial<Record<ProcessCategory, RunningToolActivity>> = {
  edited: 'editing',
  read: 'reading',
  searchFiles: 'searchingFiles',
  searchWeb: 'searchingWeb',
  fetchWeb: 'openingWeb',
  command: 'runningCommand',
  computer: 'usingComputer',
  browser: 'usingBrowser',
};

function runningToolActivity(tool: ChatToolView): RunningToolActivity {
  switch (tool.name) {
    case 'Write':
      return 'writing';
    case 'WaitAgents':
      return 'waitingForAgents';
    case 'SpawnAgent':
    case 'SendAgent':
      return 'callingAgent';
    case 'Todo':
      return 'updatingPlan';
    case 'GenerateImage':
      return 'generatingImage';
    case 'PopQuiz': {
      const { input } = tool;
      return input && 'action' in input && input.action === 'grade' ? 'gradingQuiz' : 'usingTool';
    }
    default: {
      const category = toolCategory(tool);
      return (category && TOOL_ACTIVITY_BY_CATEGORY[category]) || 'usingTool';
    }
  }
}

/** 只从当前轮已确认的事件推导活动，完成计数单独计算。 */
export function getProcessActivity(
  {
    parts,
    modelRequest,
    contextCompaction,
  }: Pick<ChatMessage, 'parts' | 'modelRequest' | 'contextCompaction'>,
  {
    waitingForQuizContinue,
    waitingForCommand,
  }: {
    waitingForQuizContinue?: boolean;
    waitingForCommand?: boolean;
  } = {},
): ProcessActivity {
  if (parts.some((part) => part.tool?.approvalPending)) return { kind: 'awaitingApproval' };
  if (parts.some((part) => part.tool?.questionPending)) return { kind: 'awaitingAnswer' };
  if (waitingForQuizContinue) return { kind: 'awaitingQuizContinue' };
  if (contextCompaction?.status === 'running') return { kind: 'compacting' };
  if (modelRequest?.state === 'waiting') return { kind: 'retrying' };

  const running = new Set<RunningToolActivity>();
  const nativeSearches = new Set<string>();
  let runningToolCount = 0;
  for (const part of parts) {
    if (part.tool?.status === 'running') {
      running.add(runningToolActivity(part.tool));
      runningToolCount += 1;
    }
    const search = readNativeSearchPart(part);
    if (search?.observation.type !== 'activity') continue;
    if (
      modelRequest &&
      (modelRequest.state !== 'requesting' ||
        search.stepId !== modelRequest.stepId ||
        search.attemptId !== modelRequest.attemptId)
    )
      continue;
    const key = nativeSearchKey(search);
    if (search.observation.state === 'started') nativeSearches.add(key);
    else nativeSearches.delete(key);
  }
  if (nativeSearches.size) running.add('searchingWeb');
  const [first] = running;
  if (first) {
    return running.size === 1
      ? { kind: first }
      : { kind: 'parallel', count: runningToolCount + nativeSearches.size };
  }

  const stream = parts.findLast(
    (part) =>
      (part.kind === 'text' || part.kind === 'reasoning') &&
      part.state === 'streaming' &&
      Boolean(part.text.trim()) &&
      (!part.attemptId || !modelRequest || part.attemptId === modelRequest.attemptId),
  );
  if (stream) return { kind: stream.kind === 'text' ? 'replying' : 'thinking' };
  if (waitingForCommand && modelRequest?.state !== 'requesting') {
    return { kind: 'waitingForCommand' };
  }
  return { kind: 'generating' };
}

/** 计划卡片、交互卡片与图库各自展示，不进入计数。 */
const EXCLUDED_TOOLS = new Set(['Todo', 'Ask', 'PopQuiz', 'GenerateImage']);
const AGENT_TOOLS = new Set(['SpawnAgent', 'GetAgent', 'SendAgent', 'WaitAgents', 'StopAgent']);

function toolCategory(view: ChatToolView): ProcessCategory | null {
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
  if (name.startsWith('Computer')) return 'computer';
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
      const result = view.result;
      if (result?.type === 'image-reference' && result.filePath.startsWith('browser-screenshot:'))
        return result.imageRefId;
      const path =
        result?.type === 'text' || result?.type === 'image-reference'
          ? result.filePath
          : inputField(view, 'file_path');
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

/** 按类别汇总成功的工具调用与已完成的原生搜索。 */
export function summarizeProcess(parts: readonly ChatMessagePart[]): ProcessSummary {
  const identities = new Map<ProcessCategory, Set<string>>();
  const calls = new Map<ProcessCategory, number>();
  const nativeSearches = new Set<string>();

  for (const part of parts) {
    const search = readNativeSearchPart(part);
    if (search?.observation.type === 'activity' && search.observation.state === 'completed') {
      nativeSearches.add(nativeSearchKey(search));
      continue;
    }
    const view = part.kind === 'tool' ? part.tool : undefined;
    if (view?.status !== 'succeeded') continue;
    const category = toolCategory(view);
    if (!category) continue;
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

  const counts: ProcessSummary = {};
  for (const category of PROCESS_CATEGORIES) {
    const total =
      (identities.get(category)?.size ?? 0) +
      (calls.get(category) ?? 0) +
      (category === 'searchWeb' ? nativeSearches.size : 0);
    if (total > 0) counts[category] = total;
  }
  return counts;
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

/** 待处理请求保持可见，整轮完成后将问题工具的历史行收进时间线。 */
export function isPinnedTool(view: ChatToolView, messageStatus: ChatMessageStatus): boolean {
  return (
    Boolean(view.approvalPending) ||
    Boolean(view.questionPending) ||
    (messageStatus !== 'complete' && (view.name === 'Ask' || view.name === 'PopQuiz'))
  );
}
