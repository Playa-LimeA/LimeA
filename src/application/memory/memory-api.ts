import type { MemoryApi } from '../../shared/contracts/memory.ts';
import { memoryUiRequestSchema, type MemoryUiRequest } from '../../shared/contracts/memory-api.ts';
export function requestMemory(api: MemoryApi, raw: MemoryUiRequest): Promise<unknown> {
  const request = memoryUiRequestSchema.parse(raw);
  switch (request.op) {
    case 'overview':
      return api.getOverview(request.input);
    case 'settings':
      return api.saveSettings(request.input);
    case 'ensure':
      return api.ensureBucket(request.input);
    case 'mutate':
      return api.mutate(request.input);
    case 'retry':
      return api.retry(request.input);
    case 'dismiss':
      return api.dismiss(request.input);
    case 'provenance':
      return api.provenance(request.input);
    case 'export':
      return api.exportPage(request.input);
    case 'purge':
      return api.purge(request.input);
  }
}
