import { parseScript, type ScriptData } from '../../../shared/games/mystery-script/format.ts';

/**
 * 测试用小剧本：4 个人物、2 幕，覆盖读本、旁白、发线索、公聊、分组、戏码、抉择和结局变体。
 * 每个片段里有唯一标记（MARK-…），视角隔离测试据此断言。
 */
export const TEST_SCRIPT_RAW = {
  format: 1,
  id: 'org.limea.scripts.test',
  version: '1.0.0',
  title: '测试本',
  author: 'LimeA',
  summary: '三人两幕测试剧本',
  rating: 'general',
  durationMinutes: [20, 40],
  host: { name: '老周' },
  roles: [
    {
      id: 'amy',
      name: '阿梅',
      summary: '店主',
      book: [
        {
          id: 'amy.act1',
          unlock: { act: 'act1' },
          title: '第一幕',
          text: '你是店主阿梅。MARK-AMY-1',
          guide: {
            advice: '先稳住',
            hold: [
              { id: 'amy.secret', text: '你藏了钥匙', keywords: ['钥匙'], until: { act: 'act2' } },
            ],
          },
        },
        { id: 'amy.act2', unlock: { act: 'act2' }, title: '第二幕', text: '你承认了。MARK-AMY-2' },
      ],
    },
    {
      id: 'bo',
      name: '阿波',
      summary: '伙计',
      book: [
        { id: 'bo.act1', unlock: { act: 'act1' }, title: '第一幕', text: '你是伙计。MARK-BO-1' },
        {
          id: 'bo.after',
          unlock: { after: 'act2.show' },
          title: '听完朗读后',
          text: '你明白了。MARK-BO-AFTER',
        },
      ],
    },
    {
      id: 'cy',
      name: '小翠',
      summary: '客人',
      book: [
        { id: 'cy.act1', unlock: { act: 'act1' }, title: '第一幕', text: '你是客人。MARK-CY-1' },
      ],
    },
    {
      id: 'dan',
      name: '老丹',
      summary: '邻居',
      book: [
        { id: 'dan.act1', unlock: { act: 'act1' }, title: '第一幕', text: '你是邻居。MARK-DAN-1' },
      ],
    },
  ],
  clues: [
    { id: 'A-01', title: '门锁', text: '门锁完好。' },
    { id: 'B-01', title: '账本', text: '账本少了一页。', brief: '少一页' },
  ],
  texts: {
    open: '开场了。',
    close1: '第一幕结束。',
    diary: '日记内容。',
    endA: '结局 A。',
    endAB: '结局 A 且阿波选 B。',
    endB: '结局 B。',
    poem: '定场诗。',
  },
  flow: [
    {
      id: 'act1',
      title: '第一幕',
      steps: [
        { type: 'read', id: 'act1.read' },
        { type: 'narrate', id: 'act1.open', text: 'open' },
        { type: 'clues', id: 'act1.clues', clues: ['A-01'] },
        { type: 'discuss', id: 'act1.talk', maxLines: 6, nudges: ['n1'] },
        { type: 'groups', id: 'act1.groups', groups: 2, maxLines: 4, report: true },
        { type: 'narrate', id: 'act1.close', text: 'close1' },
      ],
    },
    {
      id: 'act2',
      title: '第二幕',
      steps: [
        { type: 'read', id: 'act2.read' },
        { type: 'clues', id: 'act2.clues', clues: ['B-01'] },
        {
          type: 'perform',
          id: 'act2.show',
          actions: [{ recite: { role: 'cy', text: 'diary' } }, { show: ['A-01'] }, { pause: 3 }],
        },
        { type: 'discuss', id: 'act2.talk', maxLines: 4 },
        { type: 'choice', id: 'act2.choice' },
        { type: 'ending', id: 'act2.end' },
      ],
    },
  ],
  nudges: [{ id: 'n1', when: { silentLines: 2 }, text: '阿波，你怎么不说话？', address: 'bo' }],
  choices: [
    {
      role: 'amy',
      prompt: '选吧',
      options: [
        { id: 'A', text: '坦白' },
        { id: 'B', text: '隐瞒' },
      ],
    },
    {
      role: 'bo',
      prompt: '选吧',
      options: [
        { id: 'A', text: '作证' },
        { id: 'B', text: '沉默' },
      ],
    },
    {
      role: 'cy',
      prompt: '选吧',
      options: [
        { id: 'A', text: '离开' },
        { id: 'B', text: '留下' },
      ],
    },
    {
      role: 'dan',
      prompt: '选吧',
      options: [
        { id: 'A', text: '报警' },
        { id: 'B', text: '回家' },
      ],
    },
  ],
  endings: [
    {
      id: 'm1',
      variants: [
        { when: { choice: { amy: 'A', bo: 'B' } }, text: 'endAB' },
        { when: { choice: { amy: 'A' } }, text: 'endA' },
        { text: 'endB' },
      ],
    },
  ],
  epilogue: 'poem',
};

export function testScript(): ScriptData {
  const raw = structuredClone(TEST_SCRIPT_RAW) as Record<string, unknown>;
  return parseScript(raw, new Set());
}
