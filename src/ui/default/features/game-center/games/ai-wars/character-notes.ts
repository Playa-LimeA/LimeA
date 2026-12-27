import data from '@/shared/games/ai-wars/base-cards';
import { roster } from '@/shared/games/ai-wars/roster';

type Character = keyof typeof roster;
type Notes = {
  passive: string;
  power: string;
  skill: string;
  title: string;
  start: string;
  plays: string[];
  stop: string;
};

// The battle catalogue supplies the Chinese rules and worked examples.
const english: Record<Character, Notes> = {
  deepseek: {
    passive: 'Gain 1 rice ticket per HP actually restored, up to 6. Healing at full HP gives none.',
    power: 'Rice, Please!',
    skill: 'Restore 3 HP. Draw a card if you had 4 HP or less before using the skill.',
    title: 'Turn 3 tickets into 10 damage',
    start: 'You have 5 energy, 12 HP and 3 tickets. Your opponent has no response.',
    plays: ['Rice, Please!', 'While It’s Hot', 'Clean Plate'],
    stop: 'Save Firewall for the final hit. A heal at full HP won’t generate any tickets.',
  },
  gpt: {
    passive:
      'Each turn, the first attack card you aim at a hero with Embers deals +1 damage on its first hit.',
    power: 'Just a Puff!',
    skill:
      'Deal 2 damage and add 2 Embers, up to 3. At the end of their turn the target takes 1 damage and loses 1 Ember.',
    title: 'Ignite, then breathe fire',
    start: 'You have 4 energy. No Embers, responses or devices are in play.',
    plays: ['Just a Puff!', 'Dragon Barrage'],
    stop: 'A partner with Guard keeps Dragon Barrage from targeting your hero.',
  },
  glm: {
    passive:
      'Bank unused regular energy as Thoughts at turn end. Both players see the total, capped at 6.',
    power: 'Overthinking!',
    skill: 'Trade 6 Thoughts for 6 energy this turn. Spend it first. It cannot be banked.',
    title: 'From 20 HP to zero in a single turn',
    start: 'Round 8, 6 Thoughts, no interference.',
    plays: [
      'Overthinking!',
      'Outline',
      'Known Facts',
      'Send Request',
      'Double Check',
      'In Conclusion',
      'In Conclusion',
    ],
    stop: 'Firewall blocks 2. If Timeout cancels Double Check, the combo deals 14.',
  },
  claude: {
    passive: 'Draw 1 card after your opponent plays their first response each round.',
    power: 'Dear You',
    skill: 'Deal 2 damage. The first card your opponent actively plays next turn costs 2 more.',
    title: 'Tax the first and third cards',
    start: 'Start with 4 energy and an empty runtime area.',
    plays: ['We noticed your account…', 'Dear You'],
    stop: 'Basic attacks and skills cost no extra. Play a cheap card first to absorb the surcharge.',
  },
  qwen: {
    passive:
      'You have 4 slots. Matching partners can coexist and trigger separately. Once per match, if you start a turn with no partners in hand or in play, take the first one in your deck.',
    power: 'Tea’s on Me!',
    skill:
      'Requires an online partner. Each online partner repairs 1 and hits the enemy hero for 2.',
    title: 'Bring in Qwen3.8-27B',
    start: 'You have 5 energy. Your only partner is Qwen4-35B with 1 durability.',
    plays: ['Qwen3.8-27B', 'Tea’s on Me!'],
    stop: 'Power down a partner or remove it before Qwen can rally the team.',
  },
  gemini: {
    passive: 'Draw 1 card after the third card you actively play each turn resolves.',
    power: 'Lao Wu!',
    skill:
      'Use after playing exactly 1 active card this turn. Counts as your second play and triggers Watch 2.',
    title: 'A three-play combo with two cards',
    start: 'You have 3 energy and Lao Wu! is ready. Your opponent has no Guard, Watch or response.',
    plays: ['Neon', 'Lao Wu!', 'Hydrogen'],
    stop: 'Use Watch 2 to raise the cost of the next card, or save Firewall for Hydrogen.',
  },
};

export function characterNotes(hero: Character, zh: boolean) {
  const meta = data.heroes.find((entry) => entry.id === roster[hero])!;
  const notes: Notes = zh
    ? {
        passive: meta.passive,
        power: meta.power,
        skill: meta.skill,
        title: meta.combo.title,
        start: meta.combo.start,
        plays: meta.combo.play.map(([name]) => name!),
        stop: meta.combo.stop,
      }
    : english[hero];
  return { ...notes, fee: meta.fee, cooldown: meta.cooldown, color: meta.color, tint: meta.tint };
}
