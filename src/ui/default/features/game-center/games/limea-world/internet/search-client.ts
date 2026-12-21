import type { ComputerControls } from '../../../../../../../shared/games/limea-world/computer.ts';
import { queryTerms } from './search.ts';

type Transport = ComputerControls['search'];

// The snapshot is ordered by stable catalog slot, independent of feed display order.
// Only one invocation can own a version. An obsolete page never publishes its results.
export class SearchClient {
  private version = '';
  private indexed: readonly string[] = [];
  private pending = Promise.resolve();

  lookup(snapshot: readonly string[], query: string, transport: Transport, signal: AbortSignal) {
    const run = async () => {
      if (signal.aborted) return null;
      const ids: number[] = [];
      const texts: string[] = [];
      if (snapshot !== this.indexed) {
        for (let i = 0; i < Math.max(snapshot.length, this.indexed.length); i++) {
          if (snapshot[i] === this.indexed[i]) continue;
          ids.push(i);
          texts.push(snapshot[i] ?? '');
        }
      }
      try {
        const response = await transport({
          version: this.version,
          ids,
          texts,
          terms: queryTerms(query),
        });
        if (response) {
          this.version = response.version;
          this.indexed = snapshot;
          return response.rows;
        }
      } catch {
        // A missing native module, closed popup or lost IPC reply is recoverable.
      }
      this.version = '';
      this.indexed = [];
      return null;
    };
    const work = this.pending.then(run);
    this.pending = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }
}
