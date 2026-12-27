import type { Card, Device, Fighter, Hero } from './engine.ts';

export const isPartnerCard = (card: { kind: string }) =>
  card.kind === '小模型' || card.kind === '产品';
export const isPartner = (d: Device) => isPartnerCard(d.card);
export const onlinePartners = (p: Pick<Fighter, 'zone'>) =>
  p.zone.filter((d) => isPartner(d) && !d.offline && d.hp > 0);

export const zoneCapacity = (hero: Hero) => (hero === 'Qwen' ? 4 : 3);

// A partner may share its name, but all units still share one deployment per turn.
export function deployment(p: Pick<Fighter, 'id' | 'zone'>, card: Card) {
  const same =
    p.id === 'Qwen' && isPartnerCard(card) ? undefined : p.zone.find((d) => d.card.id === card.id);
  return { same, full: p.zone.length >= zoneCapacity(p.id) };
}
