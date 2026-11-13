import {
  mcpHostRequestSchema,
  mcpHeadersSchema,
  mcpSecretBindingSchema,
  type McpHostReply,
} from '../../shared/contracts/mcp.ts';

/** Encrypted envelope is bound to an identity, endpoint, purpose and credential version. */
export function createMcpVault(crypto: {
  available(): boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}) {
  return (raw: unknown): McpHostReply => {
    try {
      const request = mcpHostRequestSchema.parse(raw);
      if (!crypto.available()) return { ok: false, code: 'mcp-vault-unavailable' };
      if (request.action === 'seal')
        return {
          ok: true,
          value: crypto
            .encrypt(JSON.stringify({ binding: request.binding, headers: request.value }))
            .toString('base64'),
        };
      const envelope = JSON.parse(crypto.decrypt(Buffer.from(request.ciphertext, 'base64'))) as {
        binding: unknown;
        headers: unknown;
      };
      const binding = mcpSecretBindingSchema.parse(envelope.binding);
      if (JSON.stringify(binding) !== JSON.stringify(request.binding))
        return { ok: false, code: 'mcp-credential-mismatch' };
      return { ok: true, value: JSON.stringify(mcpHeadersSchema.parse(envelope.headers)) };
    } catch {
      return { ok: false, code: 'mcp-vault-unavailable' };
    }
  };
}
