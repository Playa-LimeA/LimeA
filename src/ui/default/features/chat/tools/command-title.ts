const COMMAND_TITLE_MAX_CHARS = 80;

export function commandTitle(command: string): string {
  const characters = Array.from(command.replace(/\s+/gu, ' ').trim());
  return characters.length > COMMAND_TITLE_MAX_CHARS
    ? characters.slice(0, COMMAND_TITLE_MAX_CHARS - 1).join('') + '…'
    : characters.join('');
}
