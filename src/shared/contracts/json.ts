import { z } from 'zod';
import type { JsonValue } from '@limea/plugin-api';
export type { JsonValue } from '@limea/plugin-api';

export const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ]),
);
