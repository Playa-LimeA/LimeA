import { z } from 'zod';
import { duelists } from './roster.ts';

// No artwork, runtime card state or executable effects cross the storage boundary.
const fields = {
  hero: z.enum(duelists),
  name: z
    .string()
    .trim()
    .min(1)
    .max(24)
    .regex(/^[^\p{Cc}]+$/u),
  cards: z.array(z.string().regex(/^[A-Za-z]{1,16}-\d{2}$/)).max(30),
};
const version = { id: z.string().uuid(), revision: z.number().int().positive() };
export const deckSchema = z.strictObject({
  ...fields,
  ...version,
  updatedAt: z.number().int().nonnegative(),
});
export type SavedDeck = z.infer<typeof deckSchema>;
export type DeckContent = Pick<SavedDeck, 'hero' | 'name' | 'cards'>;
export const deckRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({
    action: z.literal('save'),
    ...fields,
    previous: z.strictObject(version).optional(),
  }),
  z.strictObject({ action: z.literal('delete'), ...version }),
]);
export type DeckRequest = z.infer<typeof deckRequest>;
