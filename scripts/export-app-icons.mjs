// node scripts/export-app-icons.mjs <AI 娘 Q 版头像定稿目录>
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { APP_ICONS, DEFAULT_APP_ICON } from '../src/shared/contracts/appearance.ts';

const input = process.argv[2];
if (!input) throw new Error('请提供各角色 SVG 所在目录');
const output = 'resources/app-icons';
await mkdir(output, { recursive: true });

// Windows ICO 目录中每项指向一张独立的透明 PNG，宽高为 0 表示 256。
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
for (const name of APP_ICONS) {
  const svg = join(input, name + '.svg');
  if (name === DEFAULT_APP_ICON) {
    // 直接从矢量稿导出高分辨率打包图标，供 macOS、Linux 和运行时回退使用。
    await sharp(svg, { density: 1152 }).resize(1024, 1024).png().toFile('resources/icon.png');
  }
  const source = sharp(svg, { density: 576 });
  const images = await Promise.all(
    sizes.map((size) => source.clone().resize(size, size).png().toBuffer()),
  );
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (const [index, image] of images.entries()) {
    const entry = 6 + 16 * index;
    header[entry] = header[entry + 1] = sizes[index] % 256;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  }
  await writeFile(join(output, name + '.ico'), Buffer.concat([header, ...images]));
  await writeFile(join(output, name + '.png'), images.at(-1));
}
