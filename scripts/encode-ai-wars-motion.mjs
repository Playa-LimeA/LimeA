// Register the approved four additional skill clips to their idle poses.
// ffmpeg with libvpx and libx264 is required. The output is silent, square colour + alpha.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

const [archive, output, only] = process.argv.slice(2);
if (!output) throw Error('Expected <六人卡牌定稿> <output> [hero]');
await mkdir(output, { recursive: true });

async function* frames(file, size, webm) {
  if (file.endsWith('.webp')) {
    // Decode in batches to keep the 384-frame transparent loop out of the JS heap.
    for (let page = 0; page < 384; page += 32) {
      const batch = await sharp(file, { page, pages: 32 }).ensureAlpha().raw().toBuffer();
      const n = size * size * 4;
      if (batch.length !== 32 * n) throw Error('Incorrect canvas');
      for (let i = 0; i < 32; i++) yield batch.subarray(i * n, (i + 1) * n);
    }
    return;
  }
  const child = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      ...(webm ? ['-c:v', 'libvpx-vp9'] : []),
      '-i',
      file,
      '-vf',
      'format=rgba,pad=1280:1280:0:280:black@0',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const done = once(child, 'close');
  const buf = Buffer.alloc(size * size * 4);
  let pos = 0;
  for await (const chunk of child.stdout) {
    let start = 0;
    while (start < chunk.length) {
      const count = chunk.copy(buf, pos, start);
      pos += count;
      start += count;
      if (pos === buf.length) {
        yield buf;
        pos = 0;
      }
    }
  }
  if (pos || (await done)[0] !== 0) throw Error('Incomplete source clip');
}

for (const [dir, source, side, width, x, y, variant] of [
  ['02_GPT', 'GPT_技能原片.mp4', 1280, 706, 461, 287],
  ['02_GPT', 'GPT_左侧技能原片.mp4', 1280, 700, 0, 289, 'GPT-left'],
  ['04_Claude', 'Claude_技能原片.mp4', 1280, 700, 298, 295],
  ['05_Qwen', 'Qwen_奶茶雨_透明.webm', 1280, 670, 310, 311],
  ['06_Gemini', 'Gemini_老吴_透明循环.webp', 896, 680, 112, 114],
]) {
  const hero = variant ?? dir.slice(3);
  if (only && only !== hero) continue;
  const file = join(archive, dir, '制作素材', source);
  const idle = await sharp(join(archive, dir, '03_透明待机.webp'))
    .ensureAlpha()
    .resize(width, width)
    .extend({
      top: y,
      left: x,
      right: side - x - width,
      bottom: side - y - width,
      background: '#0000',
    })
    .raw()
    .toBuffer();
  const sink = spawn(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      2 * side + 'x' + side,
      '-framerate',
      '24',
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      'libx264',
      '-threads',
      '5',
      '-crf',
      '15',
      '-preset',
      'fast',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      join(output, hero.toLowerCase() + '.mp4'),
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] },
  );
  const done = once(sink, 'close');
  const key = source.endsWith('.mp4');
  const [red, green, blue] = hero === 'GPT-left' ? [173, 217, 182] : [170, 230, 195];
  const count = hero === 'Gemini' ? 384 : 240;
  const packed = Buffer.alloc(side * side * 6);
  let frame = 0;
  for await (const buf of frames(file, side, source.endsWith('.webm'))) {
    const mix = Math.min(1, frame / 6, (count - 1 - frame) / 6);
    for (let row = 0, k = 0; row < side; row++) {
      for (
        let i = row * side * 6, j = i + side * 3;
        i < row * side * 6 + side * 3;
        i += 3, j += 3, k += 4
      ) {
        let r = buf[k],
          g = buf[k + 1],
          b = buf[k + 2],
          a = buf[k + 3];
        if (key && a) {
          // Mint screen. Weight both colour differences so the blue dragon shadows survive.
          const d = Math.min(g - r, (g - b) * 1.6);
          const mask = Math.max(0, Math.min(1, (34 - d) / 32));
          a *= mask;
          if (mask < 1) {
            const spill = 1 - mask;
            r = Math.max(0, r - spill * red);
            g = Math.max(0, g - spill * green);
            b = Math.max(0, b - spill * blue);
          }
        }
        const t = mix * (key ? Number(a > 0) : a / 255),
          u = ((1 - mix) * idle[k + 3]) / 255;
        packed[i] = Math.min(255, r * t + idle[k] * u);
        packed[i + 1] = Math.min(255, g * t + idle[k + 1] * u);
        packed[i + 2] = Math.min(255, b * t + idle[k + 2] * u);
        packed[j] = packed[j + 1] = packed[j + 2] = Math.round(a * mix + 255 * u);
      }
    }
    await new Promise((resolve, reject) =>
      sink.stdin.write(packed, (err) => (err ? reject(err) : resolve())),
    );
    frame++;
  }
  sink.stdin.end();
  if ((await done)[0] !== 0 || frame !== count) throw Error(hero + ' frame count ' + frame);
  console.log(hero, frame);
}
