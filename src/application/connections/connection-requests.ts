import {
  ConnectionError,
  GMAIL_PLUGIN_ID,
  GITHUB_AUTHORIZATIONS_URL,
  GITHUB_INSTALL_URL,
  GITHUB_PLUGIN_ID,
  NOTION_PLUGIN_ID,
  TODOIST_PLUGIN_ID,
  DIDA365_PLUGIN_ID,
  BAIDU_NETDISK_PLUGIN_ID,
  connectionActionSchema,
  connectionRequestSchema,
  connectionViewSchema,
  type ConnectionAction,
  type ConnectionRequest,
  type Registration,
} from '../../shared/contracts/connections.ts';
import type { ConnectionState, ConnectionStore } from '../ports/connection-store.ts';
import { isActiveCredentialOperation } from './credential-lifecycle.ts';

export interface ConnectorPlugin {
  installationId: string;
  digest: string;
  active: boolean;
  name: string;
  permissionSet?:
    | 'notion-read'
    | 'notion-read-write'
    | 'gmail-modify'
    | 'github-repository'
    | 'todoist-read-write'
    | 'dida365-read-write'
    | 'baidu-netdisk-read-write';
}

export function createConnectionRequests(options: {
  registration: Registration;
  store: Pick<ConnectionStore, 'listUnresolvedConnectionWrites' | 'resolveConnectionWrite'>;
  now(): number;
  getViewState(): Readonly<
    Pick<ConnectionState, 'revision' | 'current' | 'authorization' | 'operations'>
  >;
  plugin(): ConnectorPlugin | null;
  isPluginAllowed(): boolean;
  actions: {
    authorize(assertOwner: () => void): Promise<void>;
    resume(assertOwner: () => void): Promise<void>;
    browse(url: string): Promise<unknown>;
    cancel(assertOwner: () => void): Promise<void>;
    disconnect(assertOwner: () => void): Promise<void>;
    refresh(): Promise<void>;
    updateGrant(
      input: Extract<ConnectionAction, { action: 'grant' }>,
      assertOwner: () => void,
    ): Promise<void>;
    advance(): Promise<void>;
  };
}) {
  const { registration } = options;
  const github = registration === 'github';
  const google = registration === 'google';
  const todoist = registration === 'todoist';
  const dida365 = registration === 'dida365';
  const baiduNetdisk = registration === 'baidu-netdisk';
  const pluginId = github
    ? GITHUB_PLUGIN_ID
    : google
      ? GMAIL_PLUGIN_ID
      : todoist
        ? TODOIST_PLUGIN_ID
        : dida365
          ? DIDA365_PLUGIN_ID
          : baiduNetdisk
            ? BAIDU_NETDISK_PLUGIN_ID
            : NOTION_PLUGIN_ID;
  const providerName = github
    ? 'GitHub'
    : google
      ? 'Gmail'
      : todoist
        ? 'Todoist'
        : dida365
          ? '滴答清单'
          : baiduNetdisk
            ? '百度网盘'
            : 'Notion';
  const defaultPluginName = registration === 'notion' ? 'Notion 只读' : providerName;

  function view() {
    const state = options.getViewState();
    const { current: c, authorization: f } = state;
    const p = options.plugin();
    const op = state.operations.find(isActiveCredentialOperation);
    return connectionViewSchema.parse({
      revision: state.revision,
      connection: c
        ? {
            id: c.id,
            generation: c.generation,
            status: c.status,
            workspaceName: c.identity.emailAddress ?? c.identity.workspaceName ?? providerName,
            userKnown: Boolean(c.identity.userId || c.identity.emailAddress),
            expiresAt: c.expiresAt,
            expiryKnowledge: c.expiryKnowledge,
            remoteRevocation: c.remoteRevocation,
            error: c.error,
          }
        : null,
      authorization: f
        ? {
            status: f.status,
            pending: Boolean(f.secret),
            ...(f.userCode ? { userCode: f.userCode } : {}),
            expiresAt: f.expiresAt,
            error: f.error,
          }
        : null,
      operation: op ? { kind: op.kind, status: op.status } : null,
      plugin: {
        installed: Boolean(p),
        active: p?.active ?? false,
        allowed: options.isPluginAllowed(),
        name: p?.name ?? defaultPluginName,
      },
    });
  }

  async function viewUnknownWrites(assertOwner = () => {}) {
    const unknownWrites = await options.store.listUnresolvedConnectionWrites(registration);
    assertOwner();
    return connectionViewSchema.parse({ ...view(), unknownWrites });
  }

  async function request(raw: ConnectionAction, assertOwner = () => {}) {
    const input = connectionActionSchema.parse(raw);
    switch (input.action) {
      case 'review-unknown':
        return viewUnknownWrites(assertOwner);
      case 'resolve-unknown':
        assertOwner();
        await options.store.resolveConnectionWrite({
          registration,
          executionId: input.executionId,
          resolvedAt: options.now(),
        });
        assertOwner();
        return viewUnknownWrites();
      case 'view':
        return view();
      case 'manage':
      case 'install':
        assertOwner();
        if (!github) throw new ConnectionError('connection-access-denied');
        await options.actions.browse(
          input.action === 'manage' ? GITHUB_AUTHORIZATIONS_URL : GITHUB_INSTALL_URL,
        );
        return view();
      case 'refresh':
        await options.actions.refresh();
        return view();
      case 'resume':
        await options.actions.resume(assertOwner);
        return view();
      case 'authorize':
        await options.actions.authorize(assertOwner);
        return view();
      case 'cancel':
        await options.actions.cancel(assertOwner);
        break;
      case 'disconnect':
        await options.actions.disconnect(assertOwner);
        break;
      case 'grant':
        await options.actions.updateGrant(input, assertOwner);
        break;
    }

    // Advance remote work only after the local intent has been committed.
    await options.actions.advance();
    return view();
  }

  async function requestForPlugin(raw: ConnectionRequest) {
    const input = connectionRequestSchema.parse(raw);
    const assertOwner = () => {
      const p = options.plugin();
      if (
        input.pluginId !== pluginId ||
        !p?.active ||
        p.digest !== input.digest ||
        p.installationId !== input.installationId
      )
        throw new ConnectionError('connection-access-denied');
    };
    assertOwner();
    if (
      input.request.action === 'grant' &&
      input.request.allowed &&
      (!input.request.expectedConnectionId || input.request.expectedGeneration === undefined)
    )
      throw new ConnectionError('connection-grant-unavailable');
    return request(input.request, assertOwner);
  }

  return { view, requestForPlugin, request };
}
