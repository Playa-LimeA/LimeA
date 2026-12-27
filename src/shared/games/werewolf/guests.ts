/** 本局可邀请的镇民，与角色库中的卡片分开，不修改用户的角色库。 */
export const guests = [
  { characterId: 'werewolf:vale', name: '薇拉', icon: 'book' },
  { characterId: 'werewolf:reed', name: '芦苇', icon: 'feather' },
  { characterId: 'werewolf:flint', name: '弗林', icon: 'hammer' },
  { characterId: 'werewolf:aster', name: '星野', icon: 'scope' },
  { characterId: 'werewolf:mocha', name: '摩卡', icon: 'coffee' },
  { characterId: 'werewolf:sail', name: '阿渡', icon: 'anchor' },
  { characterId: 'werewolf:lyre', name: '里拉', icon: 'music' },
] as const;

export function guestFor(id: string | undefined) {
  return guests.find((guest) => guest.characterId === id);
}
