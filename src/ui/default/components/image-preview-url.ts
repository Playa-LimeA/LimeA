/** 附件与生成图共用页面内容安全策略允许的内嵌图片地址。 */
export function imagePreviewUrl(data: Uint8Array, mediaType: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('image-preview-failed'));
    reader.readAsDataURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: mediaType }));
  });
}
