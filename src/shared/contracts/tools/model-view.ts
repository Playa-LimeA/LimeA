import { COMMAND_MODEL_MAX_BYTES, COMMAND_PAGE_BYTES } from '../commands.ts';
import type { ReadResult } from './read.ts';
import { SEARCH_MAX_RESULT_BYTES } from './search.ts';
import type { ToolResult } from './tool.ts';
import { modelVisibleToolResult } from './tool.ts';
import { WEB_SEARCH_MAX_RESULT_BYTES } from './web-search.ts';
import { WEB_FETCH_MAX_CONTENT_BYTES } from './web-fetch.ts';

/**
 * 已持久化工具结果的每运行模型视图投影。
 *
 * 原始 ToolResult 载荷和 SQLite 记录保持不变；本模块只决定成功结果有多少内容
 * 会发送给模型：
 * - 按工具进行结构化投影，并应用固定的单结果字节上限；
 * - 对非豁免结果应用固定的每运行累计预算，轮内工具循环与历史还原都按调用顺序
 *   共用同一预算。
 *
 * 输出是确定性的、按 Unicode 码点安全切片的；未发生截断时，其结果与此前的
 * modelVisibleToolResult JSON 逐字节一致。
 */
export const TOOL_RESULT_MODEL_VIEW_VERSION = 1;
export const TOOL_RESULT_MODEL_MAX_BYTES = 64 * 1024;
export const TOOL_RESULT_MODEL_RUN_BUDGET_BYTES = 192 * 1024;
/** 达到上下文压力后，正常模型视图超过该阈值的工具结果会被压力裁剪。 */
export const TOOL_RESULT_PRESSURE_PRUNE_THRESHOLD_BYTES = 16 * 1024;
/** 压力裁剪后的单结果模型视图上限。 */
export const TOOL_RESULT_PRESSURE_PRUNE_MAX_BYTES = 8 * 1024;
export const TOOL_RESULT_PRESSURE_PRUNE_VERSION = 1;

const WEB_FETCH_MODEL_MAX_BYTES = 30_000;
const SKILL_MODEL_MAX_BYTES = 30_000;

const encoder = new TextEncoder();

export interface ToolResultModelBudget {
  /** 同一运行内更早的非豁免工具结果已经消耗的字节数。 */
  readonly usedBytes: number;
}

export const EMPTY_TOOL_RESULT_MODEL_BUDGET: ToolResultModelBudget = Object.freeze({
  usedBytes: 0,
});

export interface ToolResultModelStep {
  output: string;
  truncated: boolean;
  budget: ToolResultModelBudget;
}

interface ModelViewInfo {
  version: number;
  truncated: true;
  omittedBytes: number;
  notice: string;
  readback?: string;
}

/**
 * 豁免结果本身已受契约约束，或由处理图片、知识、归档、问答与团队回执的钩子消费。
 */
const EXEMPT_RESULT_TYPES = new Set([
  'image-reference',
  'generated-image',
  'knowledge',
  'context-archive',
  'ask-answer',
  'pop-quiz-answer',
  'pop-quiz-graded',
  'team-letter',
  'team-members',
  'team-skill-list',
  'team-skill-install',
  'team-work-task',
  'team-work-status',
  'team-work-answer',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 技能正文是执行流程所需的指令，不参与压力裁剪。 */
function isPressurePruneExempt(toolName: string, rawType: string): boolean {
  return EXEMPT_RESULT_TYPES.has(rawType) || rawType === 'skill' || toolName === 'Skill';
}

function prepareBaseResult(rawResult: unknown, executionId: string | undefined): unknown {
  if (!isRecord(rawResult)) return rawResult;
  try {
    return modelVisibleToolResult(rawResult as ToolResult, executionId);
  } catch {
    return rawResult;
  }
}

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

function formatLimit(bytes: number): string {
  return bytes % 1024 === 0 ? `${bytes / 1024} KiB` : `${bytes} bytes`;
}

function codePointByteLength(codePoint: number): number {
  return codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
}

/** 按 Unicode 码点切片，避免切坏多字节字符。 */
function sliceCodePoints(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (byteLength(value) <= maxBytes) return value;
  let used = 0;
  let end = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;
    const size = codePointByteLength(codePoint);
    if (used + size > maxBytes) break;
    used += size;
    end += character.length;
  }
  return value.slice(0, end);
}

/** 安全的 UTF-16 切片，不会留下孤立的高位代理项。 */
function sliceSafe(value: string, end: number): string {
  let safeEnd = Math.max(0, Math.min(end, value.length));
  if (safeEnd > 0 && safeEnd < value.length) {
    const code = value.charCodeAt(safeEnd - 1);
    if (code >= 0xd800 && code <= 0xdbff) safeEnd -= 1;
  }
  return value.slice(0, safeEnd);
}

/**
 * 二分查找 `value` 的最长前缀，使构造出的输出不超过 `cap` 字节。
 */
function fitStringPrefix(
  value: string,
  build: (prefix: string) => string,
  cap: number,
): { output: string; length: number } {
  let low = 0;
  let high = value.length;
  let bestOutput = build('');
  let bestLength = 0;
  if (byteLength(bestOutput) > cap) return { output: bestOutput, length: 0 };
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const prefix = sliceSafe(value, mid);
    const output = build(prefix);
    if (byteLength(output) <= cap) {
      bestOutput = output;
      bestLength = prefix.length;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  // 代理项回退或元数据位数变化可能使边界移动，向后继续探测。
  while (bestLength < value.length) {
    const next = sliceSafe(value, bestLength + 1);
    if (next.length === bestLength) break;
    const output = build(next);
    if (byteLength(output) > cap) break;
    bestOutput = output;
    bestLength = next.length;
  }
  return { output: bestOutput, length: bestLength };
}

function finalizeView(
  core: Record<string, unknown>,
  rawBytes: number,
  info: (omittedBytes: number) => { notice: string; readback?: string },
): string {
  const coreBytes = byteLength(JSON.stringify(core));
  const omittedBytes = Math.max(0, rawBytes - coreBytes);
  const extra = info(omittedBytes);
  const modelView: ModelViewInfo = {
    version: TOOL_RESULT_MODEL_VIEW_VERSION,
    truncated: true,
    omittedBytes,
    notice: extra.notice,
    ...(extra.readback ? { readback: extra.readback } : {}),
  };
  return JSON.stringify({ ...core, modelView });
}

function isAlreadyModelView(value: Record<string, unknown>): boolean {
  const view = value.modelView;
  return (
    isRecord(view) &&
    view.version === TOOL_RESULT_MODEL_VIEW_VERSION &&
    view.truncated === true &&
    typeof view.notice === 'string' &&
    typeof view.omittedBytes === 'number'
  );
}

function resultCap(type: string): number {
  switch (type) {
    case 'text':
    case 'browser':
    case 'subagents':
    case 'mcp':
    case 'plugin':
      return TOOL_RESULT_MODEL_MAX_BYTES;
    case 'command':
    case 'job':
      return COMMAND_MODEL_MAX_BYTES;
    case 'glob':
    case 'grep':
      return SEARCH_MAX_RESULT_BYTES;
    case 'web-search':
      return WEB_SEARCH_MAX_RESULT_BYTES;
    case 'web-fetch':
      return WEB_FETCH_MODEL_MAX_BYTES;
    case 'skill':
      return SKILL_MODEL_MAX_BYTES;
    default:
      return TOOL_RESULT_MODEL_MAX_BYTES;
  }
}

function fallbackEnvelope(
  toolName: string,
  rawJson: string,
  rawBytes: number,
  cap: number,
): string {
  const notice = `Result exceeds the ${formatLimit(cap)} model view limit; showing a bounded preview.`;
  const build = (preview: string) =>
    finalizeView({ type: 'tool-result', tool: toolName, preview }, rawBytes, () => ({ notice }));
  const fitted = fitStringPrefix(rawJson, build, cap);
  if (byteLength(fitted.output) <= cap) return fitted.output;
  return JSON.stringify({
    type: 'tool-result',
    tool: toolName,
    modelView: {
      version: TOOL_RESULT_MODEL_VIEW_VERSION,
      truncated: true,
      omittedBytes: rawBytes,
      notice,
    } satisfies ModelViewInfo,
  });
}

function budgetNotice(omittedBytes: number): string {
  return (
    `Per-run model budget for tool results (${formatLimit(TOOL_RESULT_MODEL_RUN_BUDGET_BYTES)}) is exhausted. ` +
    `Only compact metadata is shown; ${omittedBytes} bytes of the result were omitted from this run. ` +
    'The full result remains in the execution record. Continue in a later turn or narrow the request.'
  );
}

function trimRead(base: ReadResult, rawBytes: number, cap: number): string {
  const { filePath, startLine, content: rawContent } = base;
  const lines = rawContent === '' ? [] : rawContent.split('\n');
  const totalLines = lines.length;
  const plainFields: Record<string, unknown> = {
    type: 'text',
    filePath,
    startLine,
    sizeBytes: base.sizeBytes,
    mtimeMs: base.mtimeMs,
    ...(base.revision !== undefined ? { revision: base.revision } : {}),
  };
  const readbackFor = (nextOffset: number | null): string | undefined =>
    nextOffset === null
      ? undefined
      : `Read(file_path=${JSON.stringify(filePath)}, offset=${nextOffset})`;
  const buildWhole = (kept: number, truncated: boolean): string => {
    const endLine = kept > 0 ? startLine + kept - 1 : startLine - 1;
    const nextOffset = kept < totalLines ? endLine + 1 : (base.nextOffset ?? null);
    const readback = readbackFor(nextOffset);
    const shown = kept > 0 ? `lines ${startLine}-${endLine}` : 'no complete lines';
    const notice = truncated
      ? nextOffset !== null
        ? `Model view truncated to ${formatLimit(cap)}; showing ${shown} as whole lines. Use ${readback} to continue.`
        : `Model view truncated to ${formatLimit(cap)}; showing ${shown} and no further lines are available from this read.`
      : '';
    const core: Record<string, unknown> = {
      ...plainFields,
      content: lines.slice(0, kept).join('\n'),
      endLine,
      nextOffset,
      truncated,
      truncationReason: truncated ? 'bytes' : (base.truncationReason ?? null),
      isPartialView: truncated ? true : base.isPartialView,
    };
    if (!truncated) return JSON.stringify(core);
    return finalizeView(core, rawBytes, () => ({
      notice,
      ...(readback ? { readback } : {}),
    }));
  };

  if (totalLines > 0 && byteLength(buildWhole(1, true)) <= cap) {
    let low = 1;
    let high = totalLines;
    let best = 1;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      if (byteLength(buildWhole(mid, true)) <= cap) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    let output = buildWhole(best, true);
    while (best < totalLines) {
      const next = buildWhole(best + 1, true);
      if (byteLength(next) > cap) break;
      best += 1;
      output = next;
    }
    if (byteLength(output) <= cap) return output;
  }

  if (totalLines === 0) {
    const output = buildWhole(0, true);
    return byteLength(output) <= cap
      ? output
      : fallbackEnvelope('Read', JSON.stringify(base), rawBytes, cap);
  }

  const firstLine = lines[0]!;
  const lineNumber = startLine;
  const moreAfter = totalLines > 1;
  const longNextOffset = moreAfter ? lineNumber + 1 : (base.nextOffset ?? null);
  const buildLong = (content: string): string => {
    const hasContent = content.length > 0;
    const nextOffset = hasContent ? longNextOffset : startLine;
    const readback = readbackFor(hasContent ? nextOffset : null);
    const notice = hasContent
      ? `Model view truncated to ${formatLimit(cap)}; line ${lineNumber} is longer than the limit and was cut mid-line.` +
        (nextOffset !== null
          ? ` Use ${readback} to continue after this line.`
          : ' No later lines are available from this read.')
      : `Model view truncated to ${formatLimit(cap)}; line ${lineNumber} is too long to display even partially.`;
    const core: Record<string, unknown> = {
      ...plainFields,
      content,
      endLine: hasContent ? lineNumber : startLine - 1,
      nextOffset,
      truncated: true,
      truncationReason: 'bytes',
      isPartialView: true,
    };
    return finalizeView(core, rawBytes, () => ({
      notice,
      ...(readback && hasContent ? { readback } : {}),
    }));
  };
  const fitted = fitStringPrefix(firstLine, buildLong, cap);
  if (byteLength(fitted.output) <= cap) return fitted.output;
  return fallbackEnvelope('Read', JSON.stringify(base), rawBytes, cap);
}

function trimCommand(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  let stdout = typeof base.stdout === 'string' ? base.stdout : '';
  let stderr = typeof base.stderr === 'string' ? base.stderr : '';
  const executionId = typeof base.executionId === 'string' ? base.executionId : '';
  const stream = !stdout && stderr ? 'stderr' : 'stdout';
  const readback = executionId
    ? `job(action="output", execution_id=${JSON.stringify(executionId)}, stream=${JSON.stringify(stream)}, cursor=0, max_bytes=${COMMAND_PAGE_BYTES})`
    : undefined;
  const build = (): string => {
    const core: Record<string, unknown> = { ...base, stdout, stderr, viewTruncated: true };
    const notice =
      `Model view truncated to ${formatLimit(cap)}; stdout/stderr were shortened. Full output remains in the restricted command log.` +
      (readback ? ` Continue with ${readback}.` : '');
    return finalizeView(core, rawBytes, () => ({
      notice,
      ...(readback ? { readback } : {}),
    }));
  };
  let output = build();
  while (byteLength(output) > cap) {
    const stdoutBytes = byteLength(stdout);
    const stderrBytes = byteLength(stderr);
    const takeStdout = stdoutBytes >= stderrBytes;
    const current = takeStdout ? stdout : stderr;
    if (!current) break;
    const next = sliceCodePoints(current, Math.max(0, Math.floor(byteLength(current) / 2)));
    if (takeStdout) stdout = next;
    else stderr = next;
    output = build();
  }
  if (byteLength(output) <= cap) return output;
  return fallbackEnvelope(String(base.type), JSON.stringify(base), rawBytes, cap);
}

function countTreeEntries(nodes: readonly unknown[]): number {
  let count = 0;
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    if (node.context !== true) count += 1;
    if (Array.isArray(node.children)) count += countTreeEntries(node.children);
  }
  return count;
}

function limitTree(nodes: readonly unknown[], maxEntries: number): unknown[] {
  let remaining = maxEntries;
  const visit = (list: readonly unknown[]): unknown[] => {
    const result: unknown[] = [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      if (item.context === true) {
        if (remaining <= 0) break;
        const children = Array.isArray(item.children) ? visit(item.children) : [];
        if (children.length === 0) break;
        result.push({ ...item, children });
        continue;
      }
      if (remaining <= 0) break;
      remaining -= 1;
      if (Array.isArray(item.children)) {
        const children = remaining > 0 ? visit(item.children) : [];
        if (children.length > 0) result.push({ ...item, children });
        else {
          const { children: _children, ...rest } = item;
          result.push(rest);
        }
      } else result.push(item);
    }
    return result;
  };
  return visit(nodes);
}

function collectFrameIds(nodes: readonly unknown[], target = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    if (typeof node.frameId === 'string' && node.frameId) target.add(node.frameId);
    if (Array.isArray(node.children)) collectFrameIds(node.children, target);
  }
  return target;
}

function trimBrowser(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  const content = typeof base.content === 'string' ? base.content : '';
  let payload: unknown;
  try {
    payload = JSON.parse(content);
  } catch {
    return fallbackEnvelope('Browser', JSON.stringify(base), rawBytes, cap);
  }
  if (!isRecord(payload) || !Array.isArray(payload.tree) || !isRecord(payload.page))
    return fallbackEnvelope('Browser', JSON.stringify(base), rawBytes, cap);
  const originalTree = payload.tree as unknown[];
  const page = payload.page;
  const offset = typeof page.offset === 'number' ? page.offset : 0;
  const total = typeof page.total === 'number' ? page.total : 0;
  const originalReturned = typeof page.returned === 'number' ? page.returned : 0;
  const observation = isRecord(payload.observation) ? payload.observation : undefined;
  const observationValid = observation?.current === true;
  const observationId = typeof base.observationId === 'string' ? base.observationId : undefined;
  const pageId = typeof base.pageId === 'string' ? base.pageId : undefined;
  const mode = typeof payload.mode === 'string' ? payload.mode : undefined;
  const maxEntries = countTreeEntries(originalTree);
  const build = (kept: number): string => {
    const limited = limitTree(originalTree, kept);
    const frameIds = collectFrameIds(limited);
    const nextOffsetValue = kept > 0 && offset + kept < total ? offset + kept : null;
    const canContinue = observationValid && Boolean(observationId) && nextOffsetValue !== null;
    const trimmedPayload: Record<string, unknown> = {
      ...payload,
      tree: limited,
      ...(Array.isArray(payload.frames)
        ? {
            frames: payload.frames.filter(
              (frame) =>
                isRecord(frame) && typeof frame.frameId === 'string' && frameIds.has(frame.frameId),
            ),
          }
        : {}),
      page: {
        ...page,
        returned: kept,
        nextOffset: canContinue ? nextOffsetValue : null,
      },
    };
    const params = [pageId ? `pageId=${JSON.stringify(pageId)}` : null];
    if (canContinue) params.push(`observationId=${JSON.stringify(observationId)}`);
    if (mode) params.push(`mode=${JSON.stringify(mode)}`);
    if (canContinue) params.push(`offset=${nextOffsetValue}`);
    const readback = pageId ? `BrowserRead(${params.filter(Boolean).join(', ')})` : undefined;
    const notice =
      observationValid && observationId
        ? `Model view truncated browser content to ${formatLimit(cap)}; page entries were shortened (${kept} of ${originalReturned} returned).` +
          (canContinue && readback
            ? ` Use ${readback} to continue from offset ${nextOffsetValue} with the same filters.`
            : ` Request a fresh BrowserRead for the current page if more detail is needed.`)
        : `Model view truncated browser content to ${formatLimit(cap)}; page entries were shortened. The observation is no longer valid for incremental reads; use a fresh BrowserRead without observationId.`;
    const core: Record<string, unknown> = { ...base, content: JSON.stringify(trimmedPayload) };
    return finalizeView(core, rawBytes, () => ({
      notice,
      ...(readback ? { readback } : {}),
    }));
  };
  let low = 0;
  let high = maxEntries;
  let best: { output: string; kept: number } | null = null;
  const zero = build(0);
  if (byteLength(zero) <= cap) best = { output: zero, kept: 0 };
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const output = build(mid);
    if (byteLength(output) <= cap) {
      best = { output, kept: mid };
      low = mid + 1;
    } else high = mid - 1;
  }
  if (!best) return fallbackEnvelope('Browser', JSON.stringify(base), rawBytes, cap);
  while (best.kept < maxEntries) {
    const next = build(best.kept + 1);
    if (byteLength(next) > cap) break;
    best = { output: next, kept: best.kept + 1 };
  }
  return best.output;
}

function trimSubagents(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  if (!Array.isArray(base.tasks))
    return fallbackEnvelope('Subagents', JSON.stringify(base), rawBytes, cap);
  const tasks = base.tasks.filter(isRecord).map((task) => ({ ...task }));
  let readback: string | undefined;
  const build = (): string => {
    const truncatedAgent = tasks.find(
      (task) => typeof task.agentId === 'string' && task.resultTruncated === true,
    );
    readback =
      truncatedAgent && typeof truncatedAgent.agentId === 'string'
        ? `SendAgent(agentId=${JSON.stringify(truncatedAgent.agentId)}, message="Give a concise summary")`
        : undefined;
    const notice =
      `Model view truncated subagent results to ${formatLimit(cap)}; long task results were shortened. ` +
      'Use SendAgent to request a narrower summary instead of repeating the full result.';
    const core: Record<string, unknown> = {
      ...base,
      tasks: tasks.map((task) => stripTempFlags(task)),
    };
    return finalizeView(core, rawBytes, () => ({
      notice,
      ...(readback ? { readback } : {}),
    }));
  };
  let output = build();
  while (byteLength(output) > cap) {
    let longest = -1;
    let longestBytes = 0;
    for (let index = 0; index < tasks.length; index++) {
      const value = tasks[index]!.result;
      if (typeof value !== 'string' || value.length === 0) continue;
      const size = byteLength(value);
      if (size > longestBytes) {
        longest = index;
        longestBytes = size;
      }
    }
    if (longest < 0) {
      // 已无结果正文可截；若仅元数据仍超限，则从尾部移除任务条目。
      if (tasks.length <= 1) break;
      tasks.pop();
      output = build();
      continue;
    }
    const current = tasks[longest]!.result as string;
    const next = sliceCodePoints(current, Math.max(0, Math.floor(longestBytes / 2)));
    tasks[longest] = { ...tasks[longest]!, result: next, resultTruncated: true };
    output = build();
  }
  if (byteLength(output) <= cap) return output;
  return fallbackEnvelope('Subagents', JSON.stringify(base), rawBytes, cap);
}

function stripTempFlags(task: Record<string, unknown>): Record<string, unknown> {
  const { resultTruncated: _resultTruncated, ...rest } = task;
  return rest;
}

function summarizeStructured(value: unknown, budgetBytes = 2048): unknown {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    serialized = undefined;
  }
  if (serialized === undefined) return null;
  const bytes = byteLength(serialized);
  if (bytes <= budgetBytes) return value;
  if (typeof value === 'string') return sliceCodePoints(value, budgetBytes);
  if (Array.isArray(value)) return { omitted: true, kind: 'array', length: value.length, bytes };
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .slice(0, 12)
      .map((key) => sliceCodePoints(key, 64));
    return { omitted: true, kind: 'object', keys, bytes };
  }
  return { omitted: true, kind: typeof value, bytes };
}

function trimMcp(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  if (!Array.isArray(base.text))
    return fallbackEnvelope('MCP', JSON.stringify(base), rawBytes, cap);
  const text = [...base.text];
  let structuredContent = base.structuredContent;
  let structuredSummarized = false;
  const build = (): string => {
    const core: Record<string, unknown> = {
      ...base,
      text,
      truncated: true,
      ...(structuredContent !== undefined ? { structuredContent } : {}),
    };
    const notice =
      `Model view truncated MCP result to ${formatLimit(cap)}; text items` +
      `${base.structuredContent !== undefined ? ' and structuredContent' : ''} were shortened.`;
    return finalizeView(core, rawBytes, () => ({ notice }));
  };
  let output = build();
  if (byteLength(output) > cap && structuredContent !== undefined && !structuredSummarized) {
    const structuredBytes = byteLength(JSON.stringify(structuredContent) ?? '');
    if (structuredBytes > 2048) {
      structuredContent = summarizeStructured(structuredContent);
      structuredSummarized = true;
      output = build();
    }
  }
  while (byteLength(output) > cap) {
    let longest = -1;
    let longestBytes = 0;
    for (let index = 0; index < text.length; index++) {
      const size = byteLength(text[index]!);
      if (size > longestBytes) {
        longest = index;
        longestBytes = size;
      }
    }
    if (longest < 0 || longestBytes === 0) {
      if (text.length === 0) break;
      text.pop();
      output = build();
      continue;
    }
    text[longest] = sliceCodePoints(text[longest]!, Math.max(0, Math.floor(longestBytes / 2)));
    output = build();
  }
  if (byteLength(output) > cap && structuredContent !== undefined && !structuredSummarized) {
    structuredContent = summarizeStructured(structuredContent, 512);
    output = build();
  }
  if (byteLength(output) <= cap) return output;
  return fallbackEnvelope('MCP', JSON.stringify(base), rawBytes, cap);
}

function trimPlugin(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  let data: unknown = base.data;
  const build = (): string => {
    const notice = `Model view truncated plugin result to ${formatLimit(cap)}; data was shortened.`;
    const core: Record<string, unknown> = { ...base, data };
    return finalizeView(core, rawBytes, () => ({ notice }));
  };
  let output = build();
  if (byteLength(output) > cap && typeof data === 'string') {
    let text = data;
    while (byteLength(output) > cap && text.length > 0) {
      text = sliceCodePoints(text, Math.max(0, Math.floor(byteLength(text) / 2)));
      data = text;
      output = build();
    }
  }
  if (byteLength(output) > cap && data !== null && typeof data === 'object') {
    data = summarizeStructured(data);
    output = build();
  }
  if (byteLength(output) <= cap) return output;
  return fallbackEnvelope('Plugin', JSON.stringify(base), rawBytes, cap);
}

function trimGlob(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  const files = Array.isArray(base.files) ? [...base.files] : [];
  const build = (kept: number): string => {
    const core: Record<string, unknown> = {
      ...base,
      files: files.slice(0, kept),
      truncated: true,
      truncationReason:
        typeof base.truncationReason === 'string' ? base.truncationReason : 'byte-limit',
    };
    return finalizeView(core, rawBytes, () => ({
      notice: `Model view truncated Glob result to ${formatLimit(cap)}; the file list was shortened. Use a narrower pattern or path to list the rest.`,
    }));
  };
  let low = 0;
  let high = files.length;
  let best: { output: string; kept: number } | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const output = build(mid);
    if (byteLength(output) <= cap) {
      best = { output, kept: mid };
      low = mid + 1;
    } else high = mid - 1;
  }
  if (best) return best.output;
  return fallbackEnvelope('Glob', JSON.stringify(base), rawBytes, cap);
}

function trimGrep(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  const files = Array.isArray(base.files) ? [...base.files] : [];
  const entries = Array.isArray(base.entries) ? [...base.entries] : [];
  const build = (): string => {
    const core: Record<string, unknown> = {
      ...base,
      files,
      entries,
      truncated: true,
      truncationReason:
        typeof base.truncationReason === 'string' ? base.truncationReason : 'byte-limit',
    };
    return finalizeView(core, rawBytes, () => ({
      notice: `Model view truncated Grep result to ${formatLimit(cap)}; results were shortened. Narrow the pattern, path, or offset to see more.`,
    }));
  };
  let output = build();
  while (byteLength(output) > cap) {
    if (files.length > 0) files.pop();
    else if (entries.length > 0) entries.pop();
    else break;
    output = build();
  }
  if (byteLength(output) <= cap) return output;
  return fallbackEnvelope('Grep', JSON.stringify(base), rawBytes, cap);
}

function trimWebSearch(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  const sources = Array.isArray(base.sources) ? [...base.sources] : [];
  const build = (kept: number): string => {
    const core: Record<string, unknown> = {
      ...base,
      sources: sources.slice(0, kept),
      truncated: true,
    };
    return finalizeView(core, rawBytes, () => ({
      notice: `Model view truncated WebSearch result to ${formatLimit(cap)}; sources were shortened. Run a narrower query to see the rest.`,
    }));
  };
  let low = 0;
  let high = sources.length;
  let best: { output: string } | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const output = build(mid);
    if (byteLength(output) <= cap) {
      best = { output };
      low = mid + 1;
    } else high = mid - 1;
  }
  if (best) return best.output;
  return fallbackEnvelope('WebSearch', JSON.stringify(base), rawBytes, cap);
}

function trimWebFetch(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  const original = typeof base.content === 'string' ? base.content : '';
  const content = sliceCodePoints(original, WEB_FETCH_MAX_CONTENT_BYTES);
  const build = (prefix: string): string => {
    const core: Record<string, unknown> = {
      ...base,
      content: prefix,
      contentBytes: byteLength(prefix),
    };
    return finalizeView(core, rawBytes, () => ({
      notice: `Model view truncated WebFetch content to ${formatLimit(cap)}; content was shortened. Fetch a more specific page or section for more.`,
    }));
  };
  const fitted = fitStringPrefix(content, build, cap);
  if (byteLength(fitted.output) <= cap) return fitted.output;
  return fallbackEnvelope('WebFetch', JSON.stringify(base), rawBytes, cap);
}

function trimSkill(base: Record<string, unknown>, rawBytes: number, cap: number): string {
  const references = Array.isArray(base.references) ? [...base.references] : [];
  const scripts = Array.isArray(base.scripts) ? [...base.scripts] : [];
  const assets = Array.isArray(base.assets) ? [...base.assets] : [];
  let content = typeof base.content === 'string' ? base.content : '';
  const build = (): string => {
    const core: Record<string, unknown> = {
      ...base,
      content,
      references,
      scripts,
      assets,
      truncated: true,
    };
    return finalizeView(core, rawBytes, () => ({
      notice: `Model view truncated Skill result to ${formatLimit(cap)}; skill content and resource lists were shortened.`,
    }));
  };
  let output = build();
  while (byteLength(output) > cap) {
    if (assets.length > 0) assets.pop();
    else if (scripts.length > 0) scripts.pop();
    else if (references.length > 0) references.pop();
    else if (content.length > 0) {
      content = sliceCodePoints(content, Math.max(0, Math.floor(byteLength(content) / 2)));
    } else break;
    output = build();
  }
  if (byteLength(output) <= cap) return output;
  return fallbackEnvelope('Skill', JSON.stringify(base), rawBytes, cap);
}

function genericMetadata(base: Record<string, unknown>): Record<string, unknown> {
  const core: Record<string, unknown> = {};
  let keys = 0;
  for (const [key, value] of Object.entries(base)) {
    if (key === 'type') {
      if (typeof value === 'string') core[key] = sliceCodePoints(value, 128);
      continue;
    }
    if (keys >= 16) break;
    if (typeof value === 'string') {
      core[key] = sliceCodePoints(value, 256);
      keys += 1;
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      core[key] = value;
      keys += 1;
    }
  }
  return core;
}

function receipt(
  toolName: string,
  rawType: string,
  core: Record<string, unknown>,
  rawBytes: number,
  cap: number,
): string {
  const info = (omittedBytes: number) => ({ notice: budgetNotice(omittedBytes) });
  const output = finalizeView(core, rawBytes, info);
  if (byteLength(output) <= cap) return output;
  return finalizeView({ type: rawType || 'tool-result', tool: toolName }, rawBytes, info);
}

function degradedReceipt(
  toolName: string,
  rawType: string,
  base: Record<string, unknown>,
  rawBytes: number,
  cap: number,
): string {
  switch (rawType) {
    case 'text': {
      const read = base as Partial<ReadResult>;
      const startLine = typeof read.startLine === 'number' ? read.startLine : 1;
      return receipt(
        toolName,
        rawType,
        {
          type: 'text',
          filePath: typeof read.filePath === 'string' ? read.filePath : '',
          content: '',
          startLine,
          endLine: Math.max(0, startLine - 1),
          nextOffset: startLine,
          truncated: true,
          truncationReason: 'bytes',
          isPartialView: true,
          sizeBytes: read.sizeBytes ?? 0,
          mtimeMs: read.mtimeMs ?? 0,
          ...(read.revision !== undefined ? { revision: read.revision } : {}),
        },
        rawBytes,
        cap,
      );
    }
    case 'command':
    case 'job': {
      return receipt(
        toolName,
        rawType,
        {
          ...base,
          stdout: '',
          stderr: '',
          viewTruncated: true,
        },
        rawBytes,
        cap,
      );
    }
    case 'browser': {
      const content = (() => {
        if (typeof base.content !== 'string' || !base.content) return '';
        try {
          const payload = JSON.parse(base.content);
          if (!isRecord(payload)) return '';
          return JSON.stringify({
            mode: payload.mode,
            observation: payload.observation,
            page: payload.page,
            matchedNodes: payload.matchedNodes,
            omittedNodes: payload.omittedNodes,
          });
        } catch {
          return '';
        }
      })();
      return receipt(
        toolName,
        rawType,
        {
          type: 'browser',
          ...(typeof base.action === 'string' ? { action: base.action } : {}),
          ...(typeof base.pageId === 'string' ? { pageId: base.pageId } : {}),
          ...(typeof base.observationId === 'string' ? { observationId: base.observationId } : {}),
          ...(typeof base.outcome === 'string' ? { outcome: base.outcome } : {}),
          content,
        },
        rawBytes,
        cap,
      );
    }
    case 'subagents': {
      const tasks = Array.isArray(base.tasks)
        ? base.tasks.filter(isRecord).map((task) => ({ ...task, result: null }))
        : [];
      return receipt(toolName, rawType, { ...base, tasks }, rawBytes, cap);
    }
    case 'mcp': {
      return receipt(
        toolName,
        rawType,
        {
          type: 'mcp',
          ...(typeof base.version === 'number' ? { version: base.version } : {}),
          ...(typeof base.serverId === 'string' ? { serverId: base.serverId } : {}),
          ...(typeof base.serverName === 'string' ? { serverName: base.serverName } : {}),
          ...(typeof base.toolName === 'string' ? { toolName: base.toolName } : {}),
          ...(typeof base.definitionHash === 'string'
            ? { definitionHash: base.definitionHash }
            : {}),
          text: [],
          omitted: [
            ...(Array.isArray(base.omitted)
              ? base.omitted.filter((value): value is string => typeof value === 'string')
              : []),
            'model-budget',
          ],
          truncated: true,
        },
        rawBytes,
        cap,
      );
    }
    case 'plugin': {
      return receipt(
        toolName,
        rawType,
        {
          type: 'plugin',
          ...(typeof base.pluginId === 'string' ? { pluginId: base.pluginId } : {}),
          ...(typeof base.toolId === 'string' ? { toolId: base.toolId } : {}),
          ...(typeof base.title === 'string' ? { title: base.title } : {}),
          data: null,
        },
        rawBytes,
        cap,
      );
    }
    case 'glob': {
      return receipt(
        toolName,
        rawType,
        {
          ...base,
          files: [],
          truncated: true,
          truncationReason:
            typeof base.truncationReason === 'string' ? base.truncationReason : 'byte-limit',
        },
        rawBytes,
        cap,
      );
    }
    case 'grep': {
      return receipt(
        toolName,
        rawType,
        {
          ...base,
          files: [],
          entries: [],
          truncated: true,
          truncationReason:
            typeof base.truncationReason === 'string' ? base.truncationReason : 'byte-limit',
        },
        rawBytes,
        cap,
      );
    }
    case 'web-search': {
      return receipt(toolName, rawType, { ...base, sources: [], truncated: true }, rawBytes, cap);
    }
    case 'web-fetch': {
      return receipt(
        toolName,
        rawType,
        { ...base, content: '', contentBytes: 0, bodyTruncated: true },
        rawBytes,
        cap,
      );
    }
    case 'skill': {
      return receipt(
        toolName,
        rawType,
        {
          ...base,
          content: '',
          references: [],
          scripts: [],
          assets: [],
          truncated: true,
        },
        rawBytes,
        cap,
      );
    }
    default: {
      const metadata = genericMetadata(base);
      if (Object.keys(metadata).length === 0) {
        metadata.type = sliceCodePoints(rawType || 'tool-result', 128);
        metadata.tool = sliceCodePoints(toolName, 128);
      }
      return receipt(toolName, rawType, metadata, rawBytes, cap);
    }
  }
}

function compactBudgetEnvelope(toolName: string, rawBytes: number): string {
  return finalizeView(
    { type: 'tool-result', tool: sliceCodePoints(toolName, 128) },
    rawBytes,
    (omittedBytes) => ({
      notice: budgetNotice(omittedBytes),
    }),
  );
}

function trimResult(
  toolName: string,
  rawType: string,
  base: Record<string, unknown>,
  rawBytes: number,
  cap: number,
): string {
  switch (rawType) {
    case 'text':
      return trimRead(base as unknown as ReadResult, rawBytes, cap);
    case 'command':
    case 'job':
      return trimCommand(base, rawBytes, cap);
    case 'browser':
      return trimBrowser(base, rawBytes, cap);
    case 'subagents':
      return trimSubagents(base, rawBytes, cap);
    case 'mcp':
      return trimMcp(base, rawBytes, cap);
    case 'plugin':
      return trimPlugin(base, rawBytes, cap);
    case 'glob':
      return trimGlob(base, rawBytes, cap);
    case 'grep':
      return trimGrep(base, rawBytes, cap);
    case 'web-search':
      return trimWebSearch(base, rawBytes, cap);
    case 'web-fetch':
      return trimWebFetch(base, rawBytes, cap);
    case 'skill':
      return trimSkill(base, rawBytes, cap);
    default:
      return fallbackEnvelope(toolName, JSON.stringify(base), rawBytes, cap);
  }
}

/**
 * 按调用顺序处理工具结果的纯 reducer。
 * `budget` 是同一运行内更早的非豁免结果已经消耗的字节数；返回的预算包含本次结果
 * 实际输出的字节数。
 */
export function toolResultPressurePrunable(input: {
  toolName: string;
  rawResult: unknown;
  executionId?: string;
}): boolean {
  const base = prepareBaseResult(input.rawResult, input.executionId);
  if (!isRecord(base) || isAlreadyModelView(base)) return false;
  const rawType =
    isRecord(input.rawResult) && typeof input.rawResult.type === 'string'
      ? input.rawResult.type
      : typeof base.type === 'string'
        ? base.type
        : '';
  if (isPressurePruneExempt(input.toolName, rawType)) return false;
  const rawJson = JSON.stringify(base);
  const rawBytes = byteLength(rawJson);
  const cap = resultCap(rawType);
  const normal =
    rawBytes <= cap ? rawJson : trimResult(input.toolName, rawType, base, rawBytes, cap);
  return byteLength(normal) > TOOL_RESULT_PRESSURE_PRUNE_THRESHOLD_BYTES;
}

export function reduceToolResultModelView(input: {
  toolName: string;
  rawResult: unknown;
  executionId?: string;
  budget?: ToolResultModelBudget;
  /** 已达上下文压力，按固定的 8 KiB 压力视图投影该结果。 */
  pruned?: boolean;
}): ToolResultModelStep {
  const budget = input.budget ?? EMPTY_TOOL_RESULT_MODEL_BUDGET;
  const { toolName, rawResult, executionId } = input;
  const base = prepareBaseResult(rawResult, executionId);
  if (!isRecord(base)) {
    const rawJson = JSON.stringify(base) ?? String(base);
    const rawBytes = byteLength(rawJson);
    const cap = TOOL_RESULT_MODEL_MAX_BYTES;
    if (rawBytes <= cap) {
      if (budget.usedBytes + rawBytes <= TOOL_RESULT_MODEL_RUN_BUDGET_BYTES) {
        return {
          output: rawJson,
          truncated: false,
          budget: { usedBytes: budget.usedBytes + rawBytes },
        };
      }
      const output = compactBudgetEnvelope(toolName, rawBytes);
      return {
        output,
        truncated: true,
        budget: { usedBytes: budget.usedBytes + byteLength(output) },
      };
    }
    const preview = fallbackEnvelope(toolName, rawJson, rawBytes, cap);
    const output =
      budget.usedBytes + byteLength(preview) > TOOL_RESULT_MODEL_RUN_BUDGET_BYTES
        ? compactBudgetEnvelope(toolName, rawBytes)
        : preview;
    return {
      output,
      truncated: true,
      budget: { usedBytes: budget.usedBytes + byteLength(output) },
    };
  }
  const baseRecord = base as Record<string, unknown>;
  const rawType =
    isRecord(rawResult) && typeof rawResult.type === 'string'
      ? rawResult.type
      : typeof baseRecord.type === 'string'
        ? baseRecord.type
        : '';
  const rawJson = JSON.stringify(baseRecord);
  const rawBytes = byteLength(rawJson);
  if (isAlreadyModelView(baseRecord)) {
    return {
      output: rawJson,
      truncated: true,
      budget: { usedBytes: budget.usedBytes + rawBytes },
    };
  }
  if (EXEMPT_RESULT_TYPES.has(rawType)) {
    return { output: rawJson, truncated: false, budget };
  }
  if (
    input.pruned &&
    !isPressurePruneExempt(toolName, rawType) &&
    rawBytes > TOOL_RESULT_PRESSURE_PRUNE_MAX_BYTES
  ) {
    const pressure = trimResult(
      toolName,
      rawType,
      baseRecord,
      rawBytes,
      TOOL_RESULT_PRESSURE_PRUNE_MAX_BYTES,
    );
    const pressureBytes = byteLength(pressure);
    if (budget.usedBytes + pressureBytes > TOOL_RESULT_MODEL_RUN_BUDGET_BYTES) {
      const degraded = degradedReceipt(
        toolName,
        rawType,
        baseRecord,
        rawBytes,
        TOOL_RESULT_PRESSURE_PRUNE_MAX_BYTES,
      );
      const receiptBytes = byteLength(degraded);
      return {
        output: degraded,
        truncated: true,
        budget: { usedBytes: budget.usedBytes + receiptBytes },
      };
    }
    return {
      output: pressure,
      truncated: true,
      budget: { usedBytes: budget.usedBytes + pressureBytes },
    };
  }
  const cap = resultCap(rawType);
  const full = rawBytes <= cap ? rawJson : trimResult(toolName, rawType, baseRecord, rawBytes, cap);
  const truncated = rawBytes > cap;
  const fullBytes = byteLength(full);
  if (budget.usedBytes + fullBytes > TOOL_RESULT_MODEL_RUN_BUDGET_BYTES) {
    const degraded = degradedReceipt(toolName, rawType, baseRecord, rawBytes, cap);
    const receiptBytes = byteLength(degraded);
    return {
      output: degraded,
      truncated: true,
      budget: { usedBytes: budget.usedBytes + receiptBytes },
    };
  }
  return {
    output: full,
    truncated,
    budget: { usedBytes: budget.usedBytes + fullBytes },
  };
}

/** 返回单个工具结果最终发送给模型的 JSON 字符串。 */
export function modelToolResultOutput(input: {
  toolName: string;
  rawResult: unknown;
  executionId?: string;
  budget?: ToolResultModelBudget;
  pruned?: boolean;
}): string {
  return reduceToolResultModelView(input).output;
}
