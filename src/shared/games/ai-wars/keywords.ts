// The printed effect is shared by hand previews, played cards and decisions.
// Read only bracketed terms, including those granted in the middle of a sentence.
const glossary: Record<string, (n: string) => string> = {
  护主: () => '设备在线时，对手的普攻和攻击牌只能指定设备。技能不受影响。',
  监听: (n) =>
    `对手本回合第 ${n} 张主动牌结算后，若设备仍在线就触发。「老吴！」算第 2 张，其他技能、普攻和应对不计数。`,
  上线: () => '从手牌部署成功时触发一次。恢复供电不会再次触发。',
  报废: () => '仅在设备在线且耐久降至 0 时触发。替换或用完次数不会触发。',
  断电: () => '暂停设备效果，直到其主人下个回合结束。仍占用槽位，也能被攻击。',
  限次: (n) => `这个效果一共可触发 ${n} 次。次数用完后，设备离场。`,
  闲时: (n) => `己方回合结束时，若至少剩 ${n} 点普通算力，触发一次。临时算力不计入。`,
  倒计时: (n) => `从 ${n} 开始，每到己方回合开始时减 1。归零时完成任务，断电时暂停。`,
  首发: () => '作为本回合第一张主动牌打出时生效。普攻和技能不占首发。',
  追问: () => '结算这张牌时，若对手本轮已经打过应对牌，触发额外效果。',
  两难: () => '由对手选择其中一项，不消耗应对机会。',
  分支: () => '由打出这张牌的人选择其中一项。',
  拆机: () => '这次攻击将目标设备的耐久打到 0 后获得奖励。拆掉断电设备也算。',
  独占: () => '结算时，己方运行区恰好占用一个槽位。断电设备也占位。',
  连发: (n) => `对同一目标连续攻击 ${n} 段，每段单独计算减伤。目标离场就停止。`,
  复算: () => '对原目标再结算一次整张攻击牌，不额外付费。目标离场就停止。',
};

export function keywordNotes(effect: string) {
  const notes = new Map<string, string>();
  for (const [, name, count] of effect.matchAll(/【([^】\s]+)(?:\s+(\d+))?】/gu)) {
    if (!name || !Object.hasOwn(glossary, name)) continue;
    const label = count ? name + ' ' + count : name;
    notes.set(label, glossary[name]!(count ?? ''));
  }
  return Array.from(notes, ([label, text]) => ({ label, text }));
}
