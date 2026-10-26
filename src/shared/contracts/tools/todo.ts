import { z } from 'zod';
import type { ToolPromptLanguage } from './tool-prompt-language.ts';

/**
 * 会话待办（Todo 工具）。
 *
 * 语义是「整表替换」：模型每次传入完整列表，工具把该会话的待办整体换成这一份。
 * 这样模型不需要理解增删改三个动作，也不会出现「删了一条但列表没同步」的中间态。
 *
 * 模型侧的 status 用 in_progress / completed 这套惯用词（各大模型对 TodoWrite 类
 * 工具最熟悉），存储与界面用 active / done，映射只发生在工具边界一处。
 */

export const TODO_MAX_ITEMS = 100;
export const TODO_CONTENT_MAX_CHARS = 500;

/** 模型传入的状态词。 */
export const todoInputStatusSchema = z.enum(['pending', 'in_progress', 'completed']);
export type TodoInputStatus = z.infer<typeof todoInputStatusSchema>;

/** 存储与界面用的状态词。 */
export const todoStateSchema = z.enum(['pending', 'active', 'done']);
export type TodoState = z.infer<typeof todoStateSchema>;

export function todoStateFromInput(status: TodoInputStatus): TodoState {
  if (status === 'in_progress') return 'active';
  if (status === 'completed') return 'done';
  return 'pending';
}

export const todoItemSchema = z
  .object({
    /** 列表内稳定标识，按位置生成；整表替换时一起换。 */
    id: z.string().min(1).max(32),
    content: z.string().min(1).max(TODO_CONTENT_MAX_CHARS),
    state: todoStateSchema,
  })
  .strict();
export type TodoItem = z.infer<typeof todoItemSchema>;

export const todoSummarySchema = z
  .object({
    total: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
  })
  .strict();
export type TodoSummary = z.infer<typeof todoSummarySchema>;

export function summarizeTodos(items: readonly TodoItem[]): TodoSummary {
  const summary: TodoSummary = { total: items.length, pending: 0, active: 0, done: 0 };
  for (const item of items) summary[item.state] += 1;
  return summary;
}

/** 一份参数结构同时供 SDK 转换与执行前校验。 */
export function todoInputSchemaForLanguage(language: ToolPromptLanguage) {
  const descriptions =
    language === 'zh-CN'
      ? {
          items: `完整的新待办列表，会整体替换当前列表；传空数组表示清空。最多 ${TODO_MAX_ITEMS} 条，每条不超过 ${TODO_CONTENT_MAX_CHARS} 字。`,
          content: '这一条待办的简短描述',
          status: 'pending（未开始）、in_progress（进行中）、completed（已完成）',
        }
      : {
          items: `The complete todo list; it replaces the current one. An empty array clears it. Up to ${TODO_MAX_ITEMS} items, ${TODO_CONTENT_MAX_CHARS} characters each.`,
          content: 'Short description of the task',
          status: 'pending, in_progress, or completed',
        };

  return z
    .object({
      items: z
        .array(
          z
            .object({
              content: z.string().min(1).max(TODO_CONTENT_MAX_CHARS).describe(descriptions.content),
              status: todoInputStatusSchema.describe(descriptions.status),
            })
            .strict(),
        )
        .max(TODO_MAX_ITEMS)
        .describe(descriptions.items),
    })
    .strict();
}

export const todoInputSchema = todoInputSchemaForLanguage('en-US');
export type TodoInput = z.infer<typeof todoInputSchema>;

export const todoResultSchema = z
  .object({
    type: z.literal('todo'),
    /** 写入后的完整列表，顺序与传入一致。 */
    items: z.array(todoItemSchema).max(TODO_MAX_ITEMS),
    summary: todoSummarySchema,
  })
  .strict();
export type TodoResult = z.infer<typeof todoResultSchema>;

/** 列表本身就不大，摘要即全量，面板和回放都直接读它。 */
export type TodoResultSummary = TodoResult;

/** 按位置生成条目 id：整表替换语义下，位置就是这一份列表里的身份。 */
export function todoIdForOrdinal(ordinal: number): string {
  return `t${ordinal + 1}`;
}

export function todoItemsFrom(input: TodoInput): TodoItem[] {
  return input.items.map((item, index) => ({
    id: todoIdForOrdinal(index),
    content: item.content,
    state: todoStateFromInput(item.status),
  }));
}
