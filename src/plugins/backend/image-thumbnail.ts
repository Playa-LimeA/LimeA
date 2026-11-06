import { requireSharp } from '../../infrastructure/images/dsh/sharp.ts';

export const PLUGIN_IMAGE_MAX_BYTES = 32 * 1024 * 1024;

/** Reuse the host codec; plugins provide bytes, never an arbitrary host file path. */
export async function createPluginImageThumbnail(source: Uint8Array): Promise<string | null> {
  if (
    !(source instanceof Uint8Array) ||
    !source.byteLength ||
    source.byteLength > PLUGIN_IMAGE_MAX_BYTES
  )
    return null;
  try {
    const bytes = Buffer.from(source);
    const options = {
      failOn: 'error' as const,
      limitInputPixels: 64 * 1024 * 1024,
      animated: false,
    };
    let image = requireSharp()(bytes, options).timeout({ seconds: 5 });
    const metadata = await image.metadata();
    if (!['png', 'jpeg', 'webp', 'gif', 'heif', 'avif'].includes(metadata.format)) return null;
    if ((metadata.pages ?? 1) > 1) {
      // Animated covers often begin with a black fade-in. Sample a later frame
      // without decoding an unbounded animation or playing every gallery tile.
      image = requireSharp()(bytes, {
        ...options,
        page: Math.min(30, Math.floor(metadata.pages! / 2)),
        pages: 1,
      }).timeout({ seconds: 5 });
    }
    const thumbnail = await image
      .rotate()
      .toColourspace('srgb')
      .resize({ width: 320, height: 180, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer();
    if (!thumbnail.length || thumbnail.length > 128 * 1024) return null;
    return `data:image/webp;base64,${thumbnail.toString('base64')}`;
  } catch {
    return null;
  }
}
