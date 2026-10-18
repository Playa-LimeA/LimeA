import type { SearchState } from '../../shared/contracts/web-search.ts';
export interface SearchStore {
  getSearchState(): Promise<SearchState>;
  saveSearchState(input: { expectedRevision: number; state: SearchState }): Promise<SearchState>;
}
