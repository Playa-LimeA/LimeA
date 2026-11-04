import { browserToolSchemas } from './browser.ts';
import type { AskInput } from './tools/ask.ts';

/** Deterministic question derived from the persisted BrowserControl intent. */
export function browserAssistanceQuestion(raw: unknown): AskInput {
  const input = browserToolSchemas.BrowserControl.parse(raw);
  if (input.action !== 'assist' || !input.pageId || !input.reason)
    throw new Error('browser-assistance-input-required');
  return {
    questions: [
      {
        id: 'browser-assist',
        question: input.reason,
        header: 'Browser',
        type: 'single',
        options: [{ label: 'Continue' }, { label: 'Cancel' }],
      },
    ],
  };
}
