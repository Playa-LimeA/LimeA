import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type { BuiltinToolInput } from '../../shared/contracts/tools/tool.ts';
import type { BrowserInput, BrowserToolName } from '../../shared/contracts/browser.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ApproveTarget } from './tool-approval.ts';

type NetworkStore = Pick<ConversationStore, 'listRunScopes'>;
type NetworkRun = Pick<RunRecord, 'runId' | 'sessionId' | 'searchPlan'> & {
  permissionMode: PermissionMode;
};

export async function approveWebOrigin(
  store: NetworkStore,
  run: NetworkRun,
  origin: string,
  approve: ApproveTarget,
) {
  const full = run.permissionMode === 'full';
  const scopes = await store.listRunScopes(run.runId);
  if (!full && !scopes.some((s) => s.kind === 'domain' && s.path === origin))
    await approve({ path: origin, automatic: false, kind: 'domain' });
  return {
    approvedWebOrigin: origin,
    permissionMode: run.permissionMode,
    ...(full ? { fullAccess: true as const } : {}),
  };
}

export async function authorizeWebSearch(
  store: NetworkStore,
  run: NetworkRun,
  base: ToolScope,
  approve: ApproveTarget,
): Promise<ToolScope> {
  const plan = run.searchPlan;
  if (plan?.mode !== 'external') throw new FileReadError('search-source-unavailable');
  const origin = new URL(plan.publicConfig.endpoint).origin;
  const network = await approveWebOrigin(store, run, origin, approve);
  return {
    ...base,
    searchPlan: plan,
    ...(plan.language ? { searchLanguage: plan.language } : {}),
    ...network,
  };
}

export async function authorizeWebFetch(
  store: NetworkStore,
  run: NetworkRun,
  input: BuiltinToolInput,
  base: ToolScope,
  approve: ApproveTarget,
): Promise<ToolScope> {
  if (!('url' in input) || !input.url) throw new FileReadError('web-fetch-invalid-url');
  let origin: string;
  try {
    const url = new URL(input.url);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      !url.hostname ||
      url.username ||
      url.password
    )
      throw new Error('invalid-url');
    origin = url.origin;
  } catch {
    throw new FileReadError('web-fetch-invalid-url');
  }
  return { ...base, ...(await approveWebOrigin(store, run, origin, approve)) };
}

export async function authorizeBrowser({
  store,
  browserTarget,
  run,
  name,
  input,
  base,
  approve,
}: {
  store: NetworkStore;
  browserTarget: ((sessionId: string, input: BrowserInput) => Promise<string[]>) | undefined;
  run: NetworkRun;
  name: BrowserToolName;
  input: BrowserInput;
  base: ToolScope;
  approve: ApproveTarget;
}): Promise<ToolScope> {
  if (!browserTarget) throw new Error('browser-unavailable');
  const origins = await browserTarget(run.sessionId, input);
  const full = run.permissionMode === 'full';
  const scopes = await store.listRunScopes(run.runId);
  for (const origin of origins) {
    if (!full && !scopes.some((s) => s.kind === 'browser' && s.path === origin))
      await approve({ path: origin, automatic: false, kind: 'browser' });
  }
  const mutation =
    name === 'BrowserAct' ||
    (name === 'BrowserNavigate' && 'action' in input && input.action !== 'goto');
  if (mutation && !full) {
    if (!origins.length) throw new Error('browser-page-origin-required');
    for (const origin of origins) {
      const automatic =
        run.permissionMode === 'auto' &&
        scopes.some((s) => s.kind === 'browser' && s.path === origin && s.accessMode === 'write');
      await approve({ path: origin, automatic, kind: 'browser', accessMode: 'write' });
    }
  }
  const updated = await store.listRunScopes(run.runId);
  return {
    ...base,
    permissionMode: run.permissionMode,
    ...(full ? { fullAccess: true } : {}),
    browserOrigins: [
      ...new Set([...origins, ...updated.filter((s) => s.kind === 'browser').map((s) => s.path)]),
    ],
    browserInteractive: mutation,
  };
}
