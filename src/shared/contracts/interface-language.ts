import { z } from 'zod';

export const supportedLanguages = ['zh-CN', 'en-US'] as const;
export const interfaceLanguageSchema = z.enum(supportedLanguages);
export type InterfaceLanguage = z.infer<typeof interfaceLanguageSchema>;
