import { z } from 'zod';

export const supportedLanguages = ['zh-CN', 'en-US'] as const;
export const interfaceLanguageSchema = z.enum(supportedLanguages);
export type InterfaceLanguage = z.infer<typeof interfaceLanguageSchema>;

export function resolveLanguage(language: string): InterfaceLanguage {
  return language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}
