import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface SystemPromptTexts {
  zh: string;
  en: string;
}

/** 系统提示词随主进程资源一起打包到 entryDirectory/prompts，按回复语言各取一份。 */
export async function loadSystemPrompts(entryDirectory: string): Promise<SystemPromptTexts> {
  const directory = join(entryDirectory, 'prompts');
  const [zh, en] = await Promise.all([
    readFile(join(directory, 'system_zh.md'), 'utf8'),
    readFile(join(directory, 'system_en.md'), 'utf8'),
  ]);
  if (!zh.trim() || !en.trim()) throw new Error('系统提示词文件为空');
  return { zh: zh.trim(), en: en.trim() };
}
