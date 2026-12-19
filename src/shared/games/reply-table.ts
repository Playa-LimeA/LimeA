import { z } from 'zod';

export const replyTableName = 'plugin_0000000000000000_render_table';

// 只允许简短的纯文本单元格。表格不承载指令、公式或额外的渲染类型。
const label = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]+$/);
export const replyTableSchema = z
  .strictObject({
    title: label(36),
    columns: z.array(label(18)).min(2).max(6),
    rows: z
      .array(z.array(label(48)).min(2).max(6))
      .min(1)
      .max(10),
  })
  .refine(({ rows, columns }) => rows.every((row) => row.length === columns.length));

export type ReplyTable = z.infer<typeof replyTableSchema>;
