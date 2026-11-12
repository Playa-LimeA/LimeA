import type { ToolDefinition } from '../../harness/ports/tool.ts';
import { isConnectionWriteTool } from '../../application/connections/providers/connection-operations.ts';

/** Project trusted host policy without mutating plugin registry definitions. */
export function applyConnectionToolPolicy(
  definitions: readonly ToolDefinition[],
): ToolDefinition[] {
  return definitions.map((definition) => ({
    ...definition,
    requiresWriteOutcomeConfirmation: isConnectionWriteTool(definition.name),
  }));
}
