// 已发布迁移专用，无业务依赖；源文件由迁移冻结检查保护，不得修改语义。
export function migrationUtf16LengthV1(value: unknown): number {
  if (typeof value !== 'string') throw new TypeError('知识块文本必须为字符串');
  return value.length;
}
