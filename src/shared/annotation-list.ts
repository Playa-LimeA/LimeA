import type {
  AnnotationDocument,
  ImageAnnotationInsertPlan,
} from './contracts/image-annotation.ts';

export type AnnotationLanguage = 'zh-CN' | 'en-US';

const percent = (value: number) => {
  const clamped = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return `${(clamped * 100).toFixed(1)}%`;
};

/** 备注是用户输入，换行和连续空白会破坏清单的行结构，统一压成单个空格。 */
const note = (value: string | undefined, language: AnnotationLanguage) => {
  const text = (value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text) return text;
  return language === 'zh-CN' ? '无备注' : 'no note';
};

const entry = (
  index: number,
  box: { x: number; y: number; width: number; height: number },
  text: string,
  language: AnnotationLanguage,
) => {
  const range = `[x ${percent(box.x)}–${percent(box.x + box.width)}, y ${percent(box.y)}–${percent(box.y + box.height)}]`;
  return language === 'zh-CN'
    ? `#${index} 区域 ${range} 备注：${text}`
    : `#${index} area ${range} note: ${text}`;
};

/**
 * 给模型看的标注清单。首版没有烧录图，序号与坐标是模型定位的唯一依据，
 * 因此字段顺序固定、百分比保留一位小数。
 */
export function annotationListText(
  document: AnnotationDocument,
  language: AnnotationLanguage,
): string {
  if (!document.items.length) return '';
  const items = [...document.items].sort((left, right) => left.index - right.index);
  const header =
    language === 'zh-CN'
      ? `图片标注（共 ${items.length} 处，坐标为相对图片宽高的百分比，编号可能不连续）：`
      : `Image annotations (${items.length} total; coordinates are percentages of image width and height; numbering may skip):`;
  return [
    header,
    ...items.map((item) => entry(item.index, item.box, note(item.note, language), language)),
  ].join('\n');
}

/**
 * 插入输入框的草稿文本。有路径时一并给出原图位置，模型可先用 ReadImage 读原图、
 * 再按清单的百分比坐标定位；没有路径时只给清单，调用方负责在界面上说明原因。
 */
export function annotationInsertText(
  document: AnnotationDocument,
  language: AnnotationLanguage,
  plan: ImageAnnotationInsertPlan,
): string {
  if (!document.items.length) return '';
  const items = [...document.items].sort((left, right) => left.index - right.index);
  const zh = language === 'zh-CN';
  const relativePath = 'relativePath' in plan ? plan.relativePath : null;
  const header = zh
    ? `图片标注（共 ${items.length} 处，坐标为相对图片宽高的百分比，编号可能不连续${relativePath ? '' : '，本次只插入清单'}）：`
    : `Image annotations (${items.length} total; coordinates are percentages of image width and height; numbering may skip${relativePath ? '' : '; list only'}):`;
  const path = relativePath
    ? [
        zh
          ? `原图：${relativePath}（插入时已核对，请用 ReadImage 读取）`
          : `Image: ${relativePath} (verified at insert time; read it with ReadImage)`,
      ]
    : [];
  return [
    header,
    ...path,
    ...items.map((item) => entry(item.index, item.box, note(item.note, language), language)),
  ].join('\n');
}
