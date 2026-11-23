/** Center-crop a local image for a profile surface before storing it. */
export async function prepareImagePreview(file: File, targetWidth: number, targetHeight: number) {
  if (
    file.size > 8 * 1024 * 1024 ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)
  ) {
    throw new Error('invalid');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const aspect = targetWidth / targetHeight;
    const width = Math.min(bitmap.width, bitmap.height * aspect);
    const height = width / aspect;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(targetWidth, Math.max(1, Math.round(width)));
    canvas.height = Math.max(1, Math.round(canvas.width / aspect));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(
      bitmap,
      (bitmap.width - width) / 2,
      (bitmap.height - height) / 2,
      width,
      height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    return canvas.toDataURL('image/webp', 0.85);
  } finally {
    bitmap.close();
  }
}
