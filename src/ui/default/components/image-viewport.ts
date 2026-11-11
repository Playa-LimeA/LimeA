export const IMAGE_ZOOM_STOPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8] as const;
export const IMAGE_PADDING = 16;

export interface ImageViewportFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  scrollLeft: number;
  scrollTop: number;
  scale: number;
}

export function fitImage(image: { width: number; height: number }, width: number, height: number) {
  return Math.max(0.0001, Math.min(1, (width - 32) / image.width, (height - 32) / image.height));
}

/** 档位按索引等距；适应值只用于定位滑块，不改变实际比例。 */
export function nearestZoomStop(scale: number) {
  return IMAGE_ZOOM_STOPS.reduce(
    (best, stop, index) =>
      Math.abs(Math.log(stop / scale)) < Math.abs(Math.log(IMAGE_ZOOM_STOPS[best]! / scale))
        ? index
        : best,
    0,
  );
}

export function stepImageZoom(scale: number, direction: -1 | 1) {
  return direction === 1
    ? (IMAGE_ZOOM_STOPS.find((stop) => stop > scale + 0.00001) ?? scale)
    : (IMAGE_ZOOM_STOPS.findLast((stop) => stop < scale - 0.00001) ?? scale);
}

export function imageFrame(
  image: { width: number; height: number },
  viewport: { width: number; height: number },
  scale: number,
  scroll = { left: 0, top: 0 },
): ImageViewportFrame {
  const width = image.width * scale,
    height = image.height * scale;
  return {
    x: Math.max(IMAGE_PADDING, (viewport.width - width) / 2) - scroll.left,
    y: Math.max(IMAGE_PADDING, (viewport.height - height) / 2) - scroll.top,
    width,
    height,
    scale,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    scrollLeft: scroll.left,
    scrollTop: scroll.top,
  };
}

/** 在可滚动边界允许的范围内保持视口中心对应的原图像素不变。 */
export function centeredImageScroll(previous: ImageViewportFrame, next: ImageViewportFrame) {
  const x = (previous.viewportWidth / 2 - previous.x) / previous.scale;
  const y = (previous.viewportHeight / 2 - previous.y) / previous.scale;
  return {
    left: Math.max(
      0,
      Math.min(
        next.width + 32 - next.viewportWidth,
        x * next.scale + next.x + next.scrollLeft - next.viewportWidth / 2,
      ),
    ),
    top: Math.max(
      0,
      Math.min(
        next.height + 32 - next.viewportHeight,
        y * next.scale + next.y + next.scrollTop - next.viewportHeight / 2,
      ),
    ),
  };
}
