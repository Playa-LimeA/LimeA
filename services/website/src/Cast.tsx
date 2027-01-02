export const cast = [
  { id: 'DeepSeek', color: '#7999ed', line: '今天也请多多指教！' },
  { id: 'GPT', color: '#9b86d7', line: '有个好点子，先记下来！' },
  { id: 'Claude', color: '#ec916c', line: '留了一页，给你的故事。' },
  { id: 'Gemini', color: '#9380ed', line: '猜猜我藏了几颗星星？' },
  { id: 'Grok', color: '#e69959', line: '最后一页有我的涂鸦！' },
  { id: 'GLM', color: '#8a8ba9', line: '嘘，耳朵听见翻页声了。' },
  { id: 'Kimi', color: '#988acc', line: '月亮书签借你用啦！' },
  { id: 'Qwen', color: '#728cde', line: '这页的星星是我画的！' },
  { id: 'MiniMax', color: '#ec8179', line: '把今天的声音也收进来吧。' },
  { id: 'Muse', color: '#d3999c', line: '灵感刚刚蹦出来啦！' },
  { id: 'MiMo', color: '#ec9956', line: '耳朵竖好，准备出发！' },
  { id: 'Doubao', color: '#a286ed', line: '嘿嘿，终于翻到我了！' },
] as const;

export type Character = (typeof cast)[number];

export function portraitUrl(character: Character) {
  return '/cast/' + character.id + '.svg';
}
