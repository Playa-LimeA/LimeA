/** 供应商可能在错误正文中回显图片；不把 data URI 或 Base64 源数据写入诊断。 */
export function redactImageData(value: string): string {
  return value
    .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\r\n]+/gi, '[image omitted]')
    .replace(
      /("(?:data|image_data|b64_json)"\s*:\s*")[a-z0-9+/=\r\n]+(")/gi,
      '$1[image omitted]$2',
    );
}
