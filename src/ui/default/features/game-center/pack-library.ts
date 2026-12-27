import {
  packChunkSize,
  type OptionalPack,
  type PackVersion,
} from '../../../../shared/games/optional-packs';
import type { GamePageProps } from './game-registry';
type Services = GamePageProps['services'];

export async function managePack(
  services: Services,
  pack: OptionalPack,
  action: 'status' | 'choose' | 'discard' | 'remove' | 'verify' = 'status',
) {
  const response = await services.gameCenterRequest({ op: 'game-pack-manage', pack, action });
  if (response.op !== 'game-pack-manage') throw Error('Missing game library response');
  return response;
}

// A new game reads its index first, then streams only the selected asset or subrange.
// Pulls are bounded even when an entire large movie was requested.
export function openPackRange(
  services: Services,
  pack: OptionalPack,
  version: PackVersion,
  start: number,
  length: number,
  signal?: AbortSignal,
) {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(length) ||
    start < 0 ||
    length <= 0 ||
    start + length > version.bytes
  )
    throw Error('Invalid asset range');
  let offset = start,
    closed = false;
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      signal?.throwIfAborted();
      const count = Math.min(packChunkSize, start + length - offset);
      const reply = await services.gameCenterRequest({
        op: 'game-pack-read',
        pack,
        hash: version.sha256,
        offset,
        length: count,
      });
      if (closed) return;
      signal?.throwIfAborted();
      if (reply.op !== 'game-pack-read' || reply.bytes.byteLength !== count)
        throw Error('Incomplete asset');
      controller.enqueue(new Uint8Array(reply.bytes));
      offset += count;
      if (offset === start + length) controller.close();
    },
    cancel() {
      closed = true;
    },
  });
}

// Existing Journey and World formats run their own whole-file validation and parsing.
// Never funnel GB-sized or newly introduced pack formats through this adapter.
export async function readClassicPack(
  services: Services,
  pack: 'compute-journey' | 'limea-world',
  version: PackVersion,
  signal?: AbortSignal,
) {
  if (version.bytes > 96 * 1024 * 1024) throw Error('Use openPackRange for large resources');
  return new Response(openPackRange(services, pack, version, 0, version.bytes, signal)).blob();
}

export async function importPack(
  services: Services,
  pack: OptionalPack,
  hash: string,
  data: Blob,
  signal?: AbortSignal,
) {
  for (let offset = 0; offset < data.size; offset += packChunkSize) {
    signal?.throwIfAborted();
    const bytes = await data.slice(offset, offset + packChunkSize).arrayBuffer();
    signal?.throwIfAborted();
    const reply = await services.gameCenterRequest({
      op: 'game-pack-import',
      pack,
      hash,
      offset,
      bytes,
    });
    if (reply.op !== 'game-pack-import' || reply.done !== (offset + bytes.byteLength === data.size))
      throw Error('Import failed');
  }
}
