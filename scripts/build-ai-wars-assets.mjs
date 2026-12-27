// Run from LimeA with the art archive, registered skill-video directory and output directory.
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

const [art, videos, output, extraClips = join(output ?? '.', '制作')] = process.argv.slice(2);
if (!output) throw Error('Expected <art archive> <原位衔接实验/public> <output>');
const desk = join(art, '对局美术/03_场景试装/手账对战_v46_三格立体运行槽/工程');
const small = 'src/ui/default/assets/game-center/ai-wars/duel';
await mkdir(small, { recursive: true });
await mkdir(output, { recursive: true });
const { cards } = JSON.parse(
  (await readFile(join(art, '资料/制卡交接/制卡索引.json'), 'utf8')).replace(/^\uFEFF/, ''),
);
const roster = ['DeepSeek', 'GPT', 'GLM', 'Claude', 'Qwen', 'Gemini'];
if (cards.length !== 234 || new Set(cards.map((c) => c.id)).size !== 234)
  throw Error('Unexpected card count');
for (const { id, art: path, hp } of cards) {
  if (!/^(Neutral|DeepSeek|GLM|GPT|Claude|Qwen|Gemini)-\d\d$/.test(id)) throw Error(id);
  await sharp(join(art, path.replace('卡牌插画/', '制卡输出/卡牌/')))
    .resize(360, 504, { fit: 'contain', background: '#0000' })
    .webp({ quality: 85 })
    .toFile(join(small, id + '.webp'));
  if (hp)
    await sharp(join(art, path))
      .resize(184, 148, { fit: 'inside' })
      .webp({ quality: 82 })
      .toFile(join(small, id + '-unit.webp'));
}
// The second player's bonus is granted after the mulligan, outside the deck catalog.
await sharp(join(art, '制卡输出/衍生牌/Bonus-01_临时算力.png'))
  .resize(360, 504, { fit: 'contain', background: '#0000' })
  .webp({ quality: 85 })
  .toFile(join(small, 'Bonus-01.webp'));
await sharp(join(desk, '单页手账_静态回退.png'))
  .webp({ quality: 92 })
  .toFile(join(small, 'desk.webp'));
for (const name of roster.map((hero) => hero.toLowerCase()))
  await copyFile(
    join(
      ['deepseek', 'glm'].includes(name)
        ? join(desk, '角色图标')
        : join(art, '制卡工程/卡牌美术/02_手账样卡/工程/手账组件'),
      'logo-' + name + '.svg',
    ),
    join(small, 'logo-' + name + '.svg'),
  );
// Take the notebook's string, portraits and hand-drawn glyphs from the approved desk.
const line = await readFile(join(desk, 'snapline.html'), 'utf8');
const cord = line.match(/<svg class="snapshotCord"[\s\S]*?<\/svg>/)?.[0];
if (!cord) throw Error('Missing photo line');
await writeFile(
  join(small, 'cord.svg'),
  cord.replace('class="snapshotCord"', 'xmlns="http://www.w3.org/2000/svg"'),
);
for (const hero of ['MiniMax', 'Kimi', 'Grok', 'Doubao', 'MiMo', 'Muse']) {
  await copyFile(join(desk, '点阵头像', hero + '.svg'), join(small, hero.toLowerCase() + '.svg'));
}
const symbols = await readFile(join(desk, 'symbols.svg'), 'utf8');
const scene = await readFile(join(desk, 'scene.html'), 'utf8');
const drawings = [
  ...symbols.matchAll(/<symbol id="(\w+)" viewBox="([^"]+)">([\s\S]*?)<\/symbol>/g),
];
const gradients = symbols.match(/<linearGradient [\s\S]*?<\/linearGradient>/g) ?? [];
for (const key of ['rice', 'bulb', 'sword', 'handFan', 'moon', 'whale', 'shiny']) {
  const drawing =
    key === 'whale'
      ? scene.match(/<svg class="(whale) sticker" viewBox="([^"]+)">([\s\S]*?)<\/svg>/)
      : drawings.find((m) => m[1] === key);
  if (!drawing) throw Error('Missing drawing ' + key);
  const [, , box, body] = drawing;
  const defs = gradients
    .filter((g) => body.includes('#' + g.match(/id="([^"]+)"/)[1] + ')'))
    .join('');
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' +
    box +
    '" stroke="#332e54" stroke-linejoin="round" stroke-linecap="round" stroke-width="' +
    (key === 'whale' ? 4 : 2.8) +
    '"><defs>' +
    defs +
    '</defs>' +
    body +
    '</svg>';
  await writeFile(join(small, key + '.svg'), svg);
}
const clock = await readFile(join(desk, '结束回合.svg'), 'utf8');
await writeFile(join(small, 'clock.svg'), clock.replace('>结束回合</text>', '></text>'));

// The typed directory ships with the engine. Only inert, byte-identical media go on disk.
const file = 'AI-Wars-Duel-V2.limeaaw';
const chunks = [];
let offset = 0;
async function append(path) {
  const bytes = await readFile(path);
  const range = { offset, length: bytes.length };
  chunks.push(bytes);
  offset += bytes.length;
  return range;
}
const clips = {};
for (const [index, hero] of roster.entries()) {
  const dir = '0' + (index + 1) + '_' + hero;
  clips[hero] = {
    idle: await append(join(art, '六人卡牌定稿', dir, '03_透明待机.webp')),
    skill: await append(
      join(
        hero === 'DeepSeek' || hero === 'GLM' ? videos : extraClips,
        hero.toLowerCase() + '.mp4',
      ),
    ),
    ...(hero === 'GPT' && { leftSkill: await append(join(extraClips, 'gpt-left.mp4')) }),
  };
}
const data = Buffer.concat(chunks);
const sha256 = createHash('sha256').update(data).digest('hex');
await writeFile(join(output, file), data);
const release = { file, label: 'V2', bytes: offset, sha256 };
await writeFile(
  'src/shared/games/ai-wars/motion-release.ts',
  '// Generated by scripts/build-ai-wars-assets.mjs\nexport const duelRelease = ' +
    JSON.stringify(release) +
    ' as const;\nexport const motionRanges = ' +
    JSON.stringify(clips) +
    ' as const;\n',
);
console.log(release);
