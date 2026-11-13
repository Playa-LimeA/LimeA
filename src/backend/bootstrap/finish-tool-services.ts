/** Preserve teardown order while ensuring one failed service cannot skip another owner. */
export async function finishToolServices(cleanups: (() => void | Promise<void>)[]) {
  const errors: unknown[] = [];
  for (const cleanup of cleanups) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Tool service cleanup failed');
}
