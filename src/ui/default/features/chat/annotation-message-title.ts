export interface AnnotationMessageTitle {
  start: number;
  end: number;
  contentStart: number;
  count: number;
  listOnly: boolean;
  entries: AnnotationMessageEntry[];
}

export interface AnnotationMessageEntry {
  start: number;
  end: number;
  index: string;
  note: string;
}

const chineseTitle =
  /^图片标注（共 (\d+) 处，坐标为相对图片宽高的百分比，编号可能不连续(，本次只插入清单)?）：$/;
const englishTitle =
  /^Image annotations \((\d+) total; coordinates are percentages of image width and height; numbering may skip(; list only)?\):$/;
const range = String.raw`\[x \d{1,3}\.\d%–\d{1,3}\.\d%, y \d{1,3}\.\d%–\d{1,3}\.\d%\]`;
const chineseEntry = new RegExp(String.raw`^#(\d+) 区域 ${range} 备注：(.+)$`);
const englishEntry = new RegExp(String.raw`^#(\d+) area ${range} note: (.+)$`);
const chinesePath = /^原图：.+（插入时已核对，请用 ReadImage 读取）$/;
const englishPath = /^Image: .+ \(verified at insert time; read it with ReadImage\)$/;

/** 只识别完整生成清单，标题和条目范围均指向未经改写的消息原文。 */
export function annotationMessageTitles(content: string): AnnotationMessageTitle[] {
  let offset = 0;
  const lines = content.split(/\r\n|[\r\n]/).map((text) => {
    const start = offset;
    offset += text.length;
    if (content[offset] === '\r') offset++;
    if (content[offset] === '\n') offset++;
    return { text, start, next: offset };
  });
  const titles: AnnotationMessageTitle[] = [];
  let fence: { marker: string; length: number } | undefined;
  for (let index = 0; index < lines.length; index++) {
    const { text: line, start, next } = lines[index]!;
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (
        marker &&
        marker[1]![0] === fence.marker &&
        marker[1]!.length >= fence.length &&
        !marker[2]!.trim()
      )
        fence = undefined;
      continue;
    }
    if (marker) {
      fence = { marker: marker[1]![0]!, length: marker[1]!.length };
      continue;
    }
    const chinese = chineseTitle.exec(line);
    const match = chinese ?? englishTitle.exec(line);
    if (!match) continue;
    const count = Number(match[1]);
    if (count < 1 || count > 64) continue;
    const listOnly = Boolean(match[2]);
    const entry = chinese ? chineseEntry : englishEntry;
    const path = chinese ? chinesePath : englishPath;
    let first = index + 1;
    if (!listOnly && path.test(lines[first]?.text ?? '')) first++;
    const entries = lines.slice(first, first + count);
    const matches = entries.map(({ text }) => entry.exec(text));
    if (
      entries.length !== count ||
      matches.some((match) => !match) ||
      entry.test(lines[first + count]?.text ?? '')
    )
      continue;
    titles.push({
      start,
      end: start + line.length,
      contentStart: next,
      count,
      listOnly,
      entries: entries.map(({ start, text }, entryIndex) => ({
        start,
        end: start + text.length,
        index: matches[entryIndex]![1]!,
        note: matches[entryIndex]![2]!,
      })),
    });
  }
  return titles;
}
