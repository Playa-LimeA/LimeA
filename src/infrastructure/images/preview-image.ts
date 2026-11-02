import { detectImage } from './dsh/image.ts';
import { normalizeImage } from './dsh/normalization.ts';
import { CompressionLimiter } from './dsh/compression-limiter.ts';
import type { PreviewImage } from '../../shared/contracts/local-images.ts';

const limiter = new CompressionLimiter(2);
export async function preparePreviewImage(
  data: Uint8Array,
  signal: AbortSignal,
): Promise<PreviewImage> {
  return limiter.run(async () => {
    signal.throwIfAborted();
    const detected = await detectImage(data, { maxPixels: 64 * 1024 * 1024, maxDimension: 32768 });
    const result = await normalizeImage(data, detected, {
      maxPixels: 16 * 1024 * 1024,
      maxDimension: 8192,
      maxBytes: 4 * 1024 * 1024,
    });
    signal.throwIfAborted();
    if (result.data.byteLength > 4 * 1024 * 1024) throw new Error('image-too-large');
    return {
      dataUrl: `data:${result.mediaType};base64,${Buffer.from(result.data).toString('base64')}`,
      width: result.width,
      height: result.height,
    };
  });
}
