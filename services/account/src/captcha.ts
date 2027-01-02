import { randomInt } from './crypto.ts';

// 字形是本项目自绘的折线骨架，坐标在 10 × 14 的格子里，空格分隔笔画。
// 不含易混的 0 O 1 I L，以及和数字或彼此相像的 B G Q S V Z。
const GLYPHS: Record<string, string> = {
  '2': '0,3,3,0,7,0,10,3,10,5,0,14,10,14',
  '3': '0,0,10,0,4,6,8,6,10,9,10,12,7,14,3,14,0,12',
  '4': '8,14,8,0,0,10,10,10',
  '5': '10,0,1,0,0,6,7,6,10,9,10,11,7,14,0,13',
  '6': '9,0,3,3,0,8,0,12,3,14,7,14,10,11,7,8,0,9',
  '7': '0,0,10,0,4,14',
  '8': '3,0,7,0,9,3,7,6,3,6,1,3,3,0 3,6,0,10,3,14,7,14,10,10,7,6',
  '9': '10,5,7,7,2,7,0,4,3,0,8,0,10,3,10,8,6,14',
  A: '0,14,5,0,10,14 2,9,8,9',
  C: '10,2,7,0,3,0,0,4,0,10,3,14,7,14,10,12',
  D: '0,0,0,14,6,14,10,10,10,4,6,0,0,0',
  E: '10,0,0,0,0,14,10,14 0,7,7,7',
  F: '10,0,0,0,0,14 0,7,7,7',
  H: '0,0,0,14 10,0,10,14 0,7,10,7',
  J: '4,0,10,0,8,0,8,11,5,14,2,14,0,11',
  K: '0,0,0,14 10,0,0,8 3,6,10,14',
  M: '0,14,0,0,5,8,10,0,10,14',
  N: '0,14,0,0,10,14,10,0',
  P: '0,14,0,0,7,0,10,3,10,5,7,8,0,8',
  R: '0,14,0,0,7,0,10,3,10,5,7,7,0,7 5,7,10,14',
  T: '0,0,10,0 5,0,5,14',
  U: '0,0,0,10,3,14,7,14,10,10,10,0',
  W: '0,0,2,14,5,6,8,14,10,0',
  X: '0,0,10,14 10,0,0,14',
  Y: '0,0,5,7,10,0 5,7,5,14',
};

export const CAPTCHA_ALPHABET = Object.keys(GLYPHS).join('');
export const CAPTCHA_LENGTH = 5;

const jitter = (range: number) => (randomInt(2001) / 1000 - 1) * range;
type Point = [number, number];

// 每段插入中点再抖动，让字形笔画和干扰线的点密度一致。
function stroke(points: Point[]): string {
  const dense: Point[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    dense.push([(ax + bx) / 2, (ay + by) / 2], [bx, by]);
  }
  return dense
    .map(
      ([x, y], i) =>
        `${i ? 'L' : 'M'}${(x + jitter(0.45)).toFixed(1)} ${(y + jitter(0.45)).toFixed(1)}`,
    )
    .join('');
}

export function drawCaptcha(): { answer: string; svg: string } {
  const answer = Array.from(
    { length: CAPTCHA_LENGTH },
    () => CAPTCHA_ALPHABET[randomInt(CAPTCHA_ALPHABET.length)],
  ).join('');
  const strokes: string[] = [];
  [...answer].forEach((char, index) => {
    const angle = jitter(0.14);
    const scale = 2.2 + jitter(0.1);
    const cx = 20 + index * 30 + jitter(1.5);
    const cy = 30 + jitter(3);
    for (const line of GLYPHS[char].split(' ')) {
      const n = line.split(',').map(Number);
      const points: Point[] = [];
      for (let i = 0; i < n.length; i += 2) {
        const x = (n[i] - 5) * scale;
        const y = (n[i + 1] - 7) * scale;
        points.push([
          cx + x * Math.cos(angle) - y * Math.sin(angle),
          cy + x * Math.sin(angle) + y * Math.cos(angle),
        ]);
      }
      strokes.push(stroke(points));
    }
  });
  // 一条横贯的缓波浪线，给自动切分字符添点麻烦，人眼仍能顺着它分辨。
  const base = 30 + jitter(8);
  const phase = jitter(Math.PI);
  strokes.push(
    stroke(Array.from({ length: 9 }, (_, i) => [4 + i * 19, base + 7 * Math.sin(phase + i * 0.9)])),
  );
  // 打乱子路径顺序，避免按顺序区分字符和干扰线。
  for (let i = strokes.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [strokes[i], strokes[j]] = [strokes[j], strokes[i]];
  }
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="60" viewBox="0 0 160 60">' +
    '<rect width="160" height="60" fill="#fffcf6"/>' +
    `<path d="${strokes.join('')}" fill="none" stroke="#302d4e" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return { answer, svg };
}
