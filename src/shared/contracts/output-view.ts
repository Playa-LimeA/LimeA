import { z } from 'zod';
import { isLocalImageSource } from './local-images.ts';

export const OUTPUT_VIEW_TYPES = ['image-list', 'timeline', 'distribution'] as const;
export type OutputViewType = (typeof OUTPUT_VIEW_TYPES)[number];
export const OUTPUT_VIEW_MAX_BYTES = 65_536;

const title = z.string().trim().min(1).max(120);
const description = z.string().trim().min(1).max(800);
function webUrl(image: boolean) {
  return z
    .string()
    .max(2048)
    .refine((value) => {
      if (/[\s<>\\]/u.test(value)) return false;
      try {
        const url = new URL(value);
        return (
          !url.username &&
          !url.password &&
          (url.protocol === 'https:' || (!image && url.protocol === 'http:'))
        );
      } catch {
        return false;
      }
    });
}
const source = z.strictObject({ label: title, url: webUrl(false) });
const image = z.union([
  z.strictObject({ url: webUrl(true), alt: title }),
  z.strictObject({ path: z.string().refine(isLocalImageSource), alt: title }),
]);
const common = { v: z.literal(1), title, caption: description.optional() };
export const outputViewSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...common,
    type: z.literal('image-list'),
    items: z
      .array(
        z.strictObject({
          title,
          description,
          image: image.optional(),
          source: source.optional(),
        }),
      )
      .min(1)
      .max(24),
  }),
  z.strictObject({
    ...common,
    type: z.literal('timeline'),
    items: z
      .array(z.strictObject({ label: title, title, description, source: source.optional() }))
      .min(1)
      .max(24),
  }),
  z
    .strictObject({
      ...common,
      type: z.literal('distribution'),
      unit: z.string().trim().min(1).max(24),
      items: z
        .array(z.strictObject({ label: title, value: z.number().finite().nonnegative() }))
        .min(1)
        .max(12),
    })
    .refine((view) => Number.isFinite(view.items.reduce((sum, item) => sum + item.value, 0))),
]);
export type OutputView = z.infer<typeof outputViewSchema>;

export function parseOutputView(code: string): OutputView | null {
  if (
    code.length > OUTPUT_VIEW_MAX_BYTES ||
    new TextEncoder().encode(code).byteLength > OUTPUT_VIEW_MAX_BYTES
  )
    return null;
  try {
    const parsed = outputViewSchema.safeParse(JSON.parse(code));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
