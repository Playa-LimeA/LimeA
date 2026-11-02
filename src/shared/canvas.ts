import { z } from 'zod';
const coordinate = z.number().finite().min(0).max(800);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const vectorShapeSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    kind: z.enum(['line', 'ellipse', 'rectangle']),
    x: coordinate,
    y: z.number().finite().min(0).max(600),
    width: coordinate,
    height: z.number().finite().min(0).max(600),
    points: z
      .array(coordinate)
      .max(4096)
      .refine((v) => v.length % 2 === 0),
    color,
    fill: z.string().regex(/^(?:#[0-9a-fA-F]{6}|transparent)$/),
    strokeWidth: z.number().finite().min(1).max(24),
  })
  .strict();
const fillShapeSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    kind: z.literal('fill'),
    color,
    spans: z
      .array(z.number().int().min(0).max(799))
      .min(3)
      .max(60000)
      .refine((spans) => {
        if (spans.length % 3 !== 0) return false;
        let lastY = -1,
          lastX = -1;
        for (let i = 0; i < spans.length; i += 3) {
          const y = spans[i]!,
            left = spans[i + 1]!,
            right = spans[i + 2]!;
          if (y >= 600 || left > right || y < lastY || (y === lastY && left <= lastX)) return false;
          lastY = y;
          lastX = right;
        }
        return true;
      }),
  })
  .strict();
export const canvasShapeSchema = z.union([vectorShapeSchema, fillShapeSchema]);
export const canvasDocumentSchema = z
  .object({
    version: z.literal(1),
    shapes: z.array(canvasShapeSchema).max(512),
  })
  .strict()
  .refine((v) => new Set(v.shapes.map((s) => s.id)).size === v.shapes.length)
  .refine((v) => JSON.stringify(v).length <= 800_000);
