import type { WebFetchInput, WebFetchResult } from '../../shared/contracts/tools/web-fetch.ts';

export interface WebFetchScope {
  signal: AbortSignal;
  fullAccess?: boolean;
  approvedWebOrigin?: string;
}

export interface WebFetcher {
  fetch(input: WebFetchInput, scope: WebFetchScope): Promise<WebFetchResult>;
}
