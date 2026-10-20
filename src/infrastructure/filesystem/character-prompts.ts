import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CharacterPromptSections } from '../../shared/contracts/characters.ts';

async function readOptionalPrompt(filePath: string): Promise<string | undefined> {
  try {
    const content = (await readFile(filePath, 'utf8')).trim();
    return content || undefined;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  }
}

/** Loads the optional prompt files for the initial default character. */
export async function loadDefaultCharacterPrompts(
  dataDirectory: string,
): Promise<CharacterPromptSections> {
  const directory = join(dataDirectory, 'characters', 'default');
  const [soul, voiceExamples] = await Promise.all([
    readOptionalPrompt(join(directory, 'soul.md')),
    readOptionalPrompt(join(directory, 'voice-examples.md')),
  ]);
  return {
    ...(soul ? { soul } : {}),
    ...(voiceExamples ? { voiceExamples } : {}),
  };
}

export async function loadBuiltinCharacterPrompts(
  entryDirectory: string,
): Promise<Required<CharacterPromptSections>> {
  const directory = join(entryDirectory, 'character-prompts', 'default');
  const [soul, voiceExamples] = await Promise.all([
    readFile(join(directory, 'soul.md'), 'utf8'),
    readFile(join(directory, 'voice-examples.md'), 'utf8'),
  ]);
  if (!soul.trim() || !voiceExamples.trim()) throw new Error('内置角色提示词资源为空');
  return { soul: soul.trim(), voiceExamples: voiceExamples.trim() };
}
