/** Version 10. The host supplies credentials; the plugin supplies its SDK and data projection. */
export interface ConnectionHttpRequest {
  provider: string;
  url: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
}
export interface ConnectionHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}
/** Bound to one admitted tool call. Redirects and undeclared endpoints are rejected; writes require host approval. */
export interface PluginConnections {
  request(input: ConnectionHttpRequest): Promise<ConnectionHttpResponse>;
}
export type ConnectionPageAction = {
  action:
    'view' | 'authorize' | 'resume' | 'cancel' | 'refresh' | 'disconnect' | 'manage' | 'install';
};
export interface PluginConnectionView {
  revision: number;
  connection: null | {
    id: string;
    generation: number;
    status: 'connected' | 'reauthorization_required' | 'disconnected';
    workspaceName: string;
    userKnown: boolean;
    expiresAt: number | null;
    expiryKnowledge: 'known' | 'unknown';
    remoteRevocation: 'not_requested' | 'pending' | 'confirmed' | 'unknown' | 'failed';
    error: string | null;
  };
  authorization: null | {
    status:
      | 'preparing'
      | 'authorizing'
      | 'persisted'
      | 'completed'
      | 'cancelled'
      | 'failed'
      | 'expired'
      | 'unknown';
    pending: boolean;
    userCode?: string | undefined;
    expiresAt: number;
    error: string | null;
  };
  operation: null | { kind: 'refresh' | 'revoke'; status: string };
  plugin: { installed: boolean; active: boolean; allowed: boolean; name: string };
}
export interface PageConnections {
  request(input: ConnectionPageAction): Promise<PluginConnectionView>;
  subscribe(listener: (view: PluginConnectionView) => void): () => void;
}
