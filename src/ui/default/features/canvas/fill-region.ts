import FloodFill from 'q-floodfill';

/** Convert the library's changed pixels into compact immutable scanline spans.
 * Persisting the mask means erasing a boundary later cannot spread an old fill. */
export function fillRegion(image: ImageData, x: number, y: number, color: string): number[] {
  if (image.width !== 800 || image.height !== 600) throw new Error('invalid-canvas-size');
  x = Math.max(0, Math.min(799, Math.floor(x)));
  y = Math.max(0, Math.min(599, Math.floor(y)));
  const offset = (y * image.width + x) * 4;
  if (
    [1, 3, 5].every(
      (start, channel) =>
        image.data[offset + channel] === parseInt(color.slice(start, start + 2), 16),
    )
  )
    return [];
  const fill = new FloodFill(image);
  const changed = new Uint8Array(image.width * image.height);
  const writePixel = fill.setColorAtPixel;
  fill.setColorAtPixel = (data, rgba, px, py) => {
    changed[py * image.width + px] = 1;
    writePixel(data, rgba, px, py);
  };
  // Small colour tolerance softens antialiased edges without bridging visible gaps.
  // The exported surface is opaque. A transparent sentinel keeps visited pixels
  // distinct even when the chosen colour is close to the original colour.
  fill.fill('rgba(0,0,0,0)', x, y, 24);
  const spans: number[] = [];
  for (let row = 0; row < image.height; row++) {
    for (let column = 0; column < image.width; column++) {
      if (!changed[row * image.width + column]) continue;
      const start = column;
      while (column + 1 < image.width && changed[row * image.width + column + 1]) column++;
      spans.push(row, start, column);
    }
  }
  return spans;
}
