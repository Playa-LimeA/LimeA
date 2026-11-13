import { z } from 'zod';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';
import { canonicalNotionWrite } from './notion-write.ts';

export const notionWriteIds = [
  'request_write',
  'create_page',
  'append_blocks',
  'update_page',
  'create_comment',
] as const;
const names = new Map(notionWriteIds.map((id) => [pluginToolName('connectors.notion', id), id]));
export const isNotionWriteTool = (name: string) => names.has(name as `plugin_${string}`);
export const notionOperations = {
  create_page: ['POST', '/v1/pages'],
  update_page: ['PATCH', '/v1/pages/{id}'],
  move_page: ['POST', '/v1/pages/{id}/move'],
  update_markdown: ['PATCH', '/v1/pages/{id}/markdown'],
  append_blocks: ['PATCH', '/v1/blocks/{id}/children'],
  update_block: ['PATCH', '/v1/blocks/{id}'],
  trash_block: ['DELETE', '/v1/blocks/{id}'],
  create_database: ['POST', '/v1/databases'],
  update_database: ['PATCH', '/v1/databases/{id}'],
  create_data_source: ['POST', '/v1/data_sources'],
  update_data_source: ['PATCH', '/v1/data_sources/{id}'],
  create_view: ['POST', '/v1/views'],
  update_view: ['PATCH', '/v1/views/{id}'],
  delete_view: ['DELETE', '/v1/views/{id}'],
  create_comment: ['POST', '/v1/comments'],
  update_comment: ['PATCH', '/v1/comments/{id}'],
  delete_comment: ['DELETE', '/v1/comments/{id}'],
} as const;
const bodySchema = z.record(z.string(), z.unknown());
const idSchema = z
  .string()
  .regex(/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i);

/** Resolve operation names before approval; callers never control method/path in semantic tools. */
export function resolveNotionToolWrite(toolName: string, raw: unknown) {
  const tool = names.get(toolName as `plugin_${string}`);
  if (!tool) throw new Error('connection-write-denied');
  if (tool === 'request_write' && raw && typeof raw === 'object' && 'method' in raw)
    return canonicalNotionWrite(raw); // Existing installed 2.0 plugins remain compatible.
  let operation: keyof typeof notionOperations;
  let targetId: string | undefined;
  let body: Record<string, unknown> | undefined;
  if (tool === 'append_blocks') {
    const value = z
      .object({ blockId: idSchema, children: z.array(bodySchema).min(1).max(100) })
      .strict()
      .parse(raw);
    operation = tool;
    targetId = value.blockId;
    body = { children: value.children };
  } else if (tool === 'update_page') {
    const value = z.object({ pageId: idSchema, body: bodySchema }).strict().parse(raw);
    operation = tool;
    targetId = value.pageId;
    body = value.body;
  } else if (tool !== 'request_write') {
    const value = z.object({ body: bodySchema }).strict().parse(raw);
    operation = tool;
    body = value.body;
  } else {
    const value = z
      .object({
        operation: z.enum(
          Object.keys(notionOperations) as [
            keyof typeof notionOperations,
            ...(keyof typeof notionOperations)[],
          ],
        ),
        targetId: idSchema.optional(),
        body: bodySchema.optional(),
      })
      .strict()
      .parse(raw);
    operation = value.operation;
    targetId = value.targetId;
    body = value.body;
  }
  const [method, template] = notionOperations[operation];
  if (template.includes('{id}') !== Boolean(targetId)) throw new Error('connection-invalid-target');
  return canonicalNotionWrite({
    method,
    path: template.replace('{id}', targetId ?? ''),
    ...(body === undefined ? {} : { body }),
  });
}
