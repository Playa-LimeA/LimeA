// Adapted from Cyrene-Agent McpSettingsPanel.tsx, Copyright (c) 2026 Playa (MIT).
// See NOTICE and LICENSES/Cyrene-Agent-MIT.txt. Unsupported entries fail explicitly.
import { mcpHeadersSchema, mcpUrlSchema, McpError } from './contracts/mcp.ts';
import { z } from 'zod';

const importFieldsSchema = z.object({ url: mcpUrlSchema, headers: mcpHeadersSchema });

export function parseMcpImport(text: string) {
  if (new TextEncoder().encode(text).length > 65536) throw new McpError('mcp-import-too-large');
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new McpError('mcp-invalid-input');
  const root = parsed as Record<string, unknown>;
  if ('mcpServers' in root && Object.keys(root).some((key) => key !== 'mcpServers'))
    throw new McpError('mcp-invalid-input');
  const source = root['mcpServers'] ?? root;
  if (!source || typeof source !== 'object' || Array.isArray(source))
    throw new McpError('mcp-invalid-input');
  const entries = Object.entries(source);
  if (!entries.length || entries.length > 16) throw new McpError('mcp-import-too-large');
  return entries.map(([name, value]) => {
    if (
      !name.trim() ||
      name.length > 128 ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    )
      throw new McpError('mcp-invalid-input');
    const entry = value as Record<string, unknown>;
    if (['command', 'args', 'env'].some((key) => key in entry))
      throw new McpError('mcp-transport-unsupported');
    if (
      Object.keys(entry).some((key) => !['url', 'headers', 'type'].includes(key)) ||
      ('type' in entry && typeof entry['type'] !== 'string')
    )
      throw new McpError('mcp-invalid-input');
    const declared =
      typeof entry['type'] === 'string' ? entry['type'].toLowerCase().replace(/-/g, '') : '';
    if (!['', 'http', 'streamablehttp'].includes(declared))
      throw new McpError('mcp-transport-unsupported');
    return {
      name: name.trim(),
      ...importFieldsSchema.parse({ url: entry['url'], headers: entry['headers'] ?? {} }),
    };
  });
}
