import type { ConversationCommandId } from '../../../../shared/contracts/conversation-commands.ts';

export const COMMAND_SLOT_KEY = 'conversation-command';
export const COMPOSER_COMMANDS: readonly ConversationCommandId[] = [
  'compact',
  'branch',
  'side-chat',
];
export interface ComposerCommandOption {
  id: ConversationCommandId;
  label: string;
  description: string;
  disabled?: string | undefined;
}
export type ComposerMenuOption =
  | (ComposerCommandOption & { kind: 'command' })
  | {
      id: string;
      kind: 'skill' | 'plugin';
      name: string;
      label: string;
      description: string;
      disabled?: string | undefined;
    };
export interface SlashQuery {
  start: number;
  end: number;
  query: string;
}

/** Only a typed, standalone slash at the caret is a candidate; parsing never grants identity. */
export function composerSlashQuery(text: string, caret: number): SlashQuery | null {
  const before = text.slice(0, caret);
  const match = /(?:^|\s)\/([^\s/\\`]*)$/.exec(before);
  if (!match) return null;
  const start = before.length - match[1]!.length - 1;
  const prefix = before.slice(0, start);
  let fence: string | undefined;
  let inlineTicks = 0;
  for (const line of prefix.split('\n')) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    const marker = match?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && !match![2]!.trim())
        fence = undefined;
      continue;
    }
    if (!inlineTicks && marker && (marker[0] !== '`' || !match![2]!.includes('`'))) {
      fence = marker;
      continue;
    }
    for (let index = 0; index < line.length;) {
      if (line[index] === '\\') {
        index += 2;
        continue;
      }
      if (line[index] !== '`') {
        index++;
        continue;
      }
      let end = index + 1;
      while (line[end] === '`') end++;
      const length = end - index;
      if (!inlineTicks) inlineTicks = length;
      else if (inlineTicks === length) inlineTicks = 0;
      index = end;
    }
  }
  if (fence || inlineTicks) return null;
  return { start, end: caret, query: match[1]! };
}

export function filterComposerCommands<
  T extends { id: string; label: string; description: string },
>(options: readonly T[], query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return options.filter((option) =>
    `${option.id} ${option.label} ${option.description}`.toLocaleLowerCase().includes(needle),
  );
}
