import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface SystemPromptTexts {
  zh: string;
  en: string;
  output: { zh: string; en: string };
  views: { zh: string; en: string };
}

/** 系统提示词随主进程资源一起打包到 entryDirectory/prompts，按回复语言各取一份。 */
export async function loadSystemPrompts(entryDirectory: string): Promise<SystemPromptTexts> {
  const directory = join(entryDirectory, 'prompts');
  const readPrompt = async (file: string) => {
    const text = (await readFile(join(directory, file), 'utf8')).trim();
    if (!text) throw new Error(`系统提示词文件为空：${file}`);
    return text;
  };
  const [zh, en, outputZh, outputEn, viewsZh, viewsEn] = await Promise.all([
    readPrompt('system_zh.md'),
    readPrompt('system_en.md'),
    readPrompt('output_zh.md'),
    readPrompt('output_en.md'),
    readPrompt('output_views_zh.md'),
    readPrompt('output_views_en.md'),
  ]);
  return { zh, en, output: { zh: outputZh, en: outputEn }, views: { zh: viewsZh, en: viewsEn } };
}
