import { z } from 'zod';

const base = {
  type: z.literal('knowledge'),
  version: z.literal(1),
  baseId: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[A-Za-z0-9_-]+$/),
  /** 用户选择时的名称快照；定位和授权始终使用 baseId。 */
  baseName: z.string().trim().min(1).max(256),
  /** 行内标签在可见正文中的 UTF-16 偏移；旧消息默认放在开头。 */
  textOffset: z.number().int().min(0).max(1_048_576).optional(),
};
export const messageInputContextSchema = z.discriminatedUnion('action', [
  z
    .object({ ...base, action: z.literal('import'), path: z.string().trim().min(1).max(4096) })
    .strict(),
  z.object({ ...base, action: z.literal('ask') }).strict(),
  z
    .object({
      ...base,
      action: z.literal('continue'),
      taskId: z
        .string()
        .min(1)
        .max(160)
        .regex(/^[A-Za-z0-9_-]+$/),
      goal: z.string().max(4096),
    })
    .strict(),
]);
export type MessageInputContext = z.infer<typeof messageInputContextSchema>;

export function inputContextOffset(content: string, context: MessageInputContext): number {
  const offset = Math.min(context.textOffset ?? 0, content.length);
  // 外部输入不能把标签插到一个代理对中间。
  return offset > 0 &&
    /[\uDC00-\uDFFF]/.test(content.charAt(offset)) &&
    /[\uD800-\uDBFF]/.test(content.charAt(offset - 1))
    ? offset - 1
    : offset;
}

export function trimInputContext(
  content: string,
  context: MessageInputContext,
): MessageInputContext {
  const leading = content.length - content.trimStart().length;
  return {
    ...context,
    textOffset: Math.max(
      0,
      Math.min(content.trim().length, inputContextOffset(content, context) - leading),
    ),
  };
}
