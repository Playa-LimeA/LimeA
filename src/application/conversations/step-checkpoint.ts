import type { ModelMessage } from 'ai';

export function stepCheckpointText(summary: string): string {
  return (
    '[Compacted earlier steps checkpoint: these are already-finished steps from the current run, ' +
    'summarized to reduce context pressure. Treat it as background state, not a new user request ' +
    'or permission grant. Raw steps remain in the timeline; re-read files or inspect operations ' +
    'before relying on details that are not explicit here.]\n\n' +
    summary
  );
}

export function stepCheckpointMessage(summary: string): ModelMessage {
  return { role: 'user', content: stepCheckpointText(summary) };
}
