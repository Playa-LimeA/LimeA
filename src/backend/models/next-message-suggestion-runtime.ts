import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ChatModelConnection } from '../../application/conversations/chat-service.ts';
import type {
  NextMessageSuggestionAttempt,
  NextMessageSuggestionModel,
} from '../../application/conversations/next-message-suggestions.ts';
import {
  loopbackModelFetch,
  resolveEffectiveModelInfo,
} from '../../integrations/models/effective-model.ts';
import { outputCeiling } from './output-budget.ts';

export async function createNextMessageSuggestionModel(
  connection: ChatModelConnection,
  fetch: typeof globalThis.fetch,
): Promise<NextMessageSuggestionModel> {
  const [{ createModelBinding }, { streamModelText }] = await Promise.all([
    import('../../integrations/models/model-factory.ts'),
    import('../../integrations/models/text-stream.ts'),
  ]);
  const { contextWindow, reasoningOverride: _reasoningOverride, ...modelConnection } = connection;
  const effective = resolveEffectiveModelInfo(connection);
  const window = contextWindow ?? effective.contextWindow ?? 8192;
  const maxOutputTokens =
    outputCeiling(
      96,
      connection.settings?.maxOutputTokens,
      effective.maxOutputTokens ?? undefined,
    ) ?? 96;
  const binding = createModelBinding(
    {
      ...modelConnection,
      nativeWebSearch: false,
      settings: { ...connection.settings, maxOutputTokens },
    },
    { fetch: effective.isDynamic ? loopbackModelFetch : fetch },
  );
  return {
    promptBytes: Math.min(16 * 1024, Math.floor(window * 0.8) - maxOutputTokens),
    async generate({ instructions, data, signal }) {
      let text = '';
      for await (const event of streamModelText({
        binding,
        instructions,
        messages: [{ role: 'user', content: data }],
        signal,
      })) {
        if (event.type === 'finish') return event.finishReason === 'stop' ? text : null;
        if (event.type === 'text-delta') {
          text += event.delta;
          if (Buffer.byteLength(text) > 512) return null;
        }
        if (
          event.type === 'error' ||
          event.type === 'aborted' ||
          event.type === 'tool-call' ||
          event.type === 'native-search'
        )
          return null;
      }
      return null;
    },
  };
}

const requesting = z.strictObject({
  runId: z.string(),
  modelId: z.string(),
  startedAt: z.number(),
  finishedAt: z.null(),
  status: z.literal('requesting'),
});

export function createNextMessageSuggestionAttemptStore(directory: string) {
  const current = join(directory, 'next-message-suggestion-attempt.json');
  const interrupted = join(directory, 'next-message-suggestion-unknown.json');
  async function replace(path: string, value: NextMessageSuggestionAttempt) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }
  return async (attempt: NextMessageSuggestionAttempt) => {
    if (attempt.status === 'requesting') {
      const previous = await readFile(current, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      const unfinished = requesting.safeParse(previous === null ? null : JSON.parse(previous));
      if (unfinished.success)
        await replace(interrupted, {
          ...unfinished.data,
          status: 'unknown',
          finishedAt: Date.now(),
        });
    }
    await replace(current, attempt);
  };
}
