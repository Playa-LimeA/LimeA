import { createHash } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import type { GameCenterRequest, GameCenterResponse } from '../../shared/contracts/game-center.ts';
import { PLUGIN_MARKET_ROOTS } from '../../shared/contracts/plugin-market.ts';
import { optionalPacks, type OptionalPack } from '../../shared/games/optional-packs.ts';

type Request = Extract<
  GameCenterRequest,
  { op: 'game-pack-source' | 'game-pack-read' | 'game-pack-cancel' }
>;
type Owner = Pick<EventEmitter, 'once' | 'removeListener'>;
const blockSize = 512 * 1024;

// Keep the last block until EOF, so a truncated or oversized response cannot be installed.
// Each block owns its buffer: the IPC reply never exposes a pooled network buffer.
async function* readPack(
  pack: OptionalPack,
  signal: AbortSignal,
  readSource: () => Promise<CharacterMarketSource>,
  fetcher: typeof fetch,
) {
  const source = await readSource();
  signal.throwIfAborted();
  const target = optionalPacks[pack];
  const response = await fetcher(
    PLUGIN_MARKET_ROOTS[source] + 'game-packs/' + pack + '/' + target.file,
    {
      signal,
      redirect: 'error',
      credentials: 'omit',
    },
  );
  const length = response.headers.get('content-length');
  if (
    response.status !== 200 ||
    !response.body ||
    (length !== null &&
      !response.headers.has('content-encoding') &&
      Number(length) !== target.bytes)
  ) {
    await response.body?.cancel();
    throw Error('Unexpected pack response');
  }
  const hash = createHash('sha256');
  let block = new Uint8Array(Math.min(blockSize, target.bytes));
  let filled = 0;
  let received = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (received + value.length > target.bytes) throw Error('Oversized pack');
      hash.update(value);
      for (let pos = 0; pos < value.length;) {
        const size = Math.min(block.length - filled, value.length - pos);
        block.set(value.subarray(pos, pos + size), filled);
        received += size;
        filled += size;
        pos += size;
        if (filled === block.length && received < target.bytes) {
          yield { source, bytes: block.buffer, done: false };
          signal.throwIfAborted();
          block = new Uint8Array(Math.min(blockSize, target.bytes - received));
          filled = 0;
        }
      }
    }
    if (received !== target.bytes || hash.digest('hex') !== target.sha256)
      throw Error('Incorrect pack content');
    yield { source, bytes: block.buffer, done: true };
  } finally {
    await reader.cancel().catch(() => {});
  }
}

interface Transfer {
  owner: Owner;
  id: string;
  pack: OptionalPack;
  offset: number;
  reading: boolean;
  stream: ReturnType<typeof readPack>;
  stop(): void;
}

export function createGamePackDownloads(
  readSource: () => Promise<CharacterMarketSource>,
  fetcher: typeof fetch = fetch,
) {
  let current: Transfer | undefined;

  function start(owner: Owner, pack: OptionalPack, id: string): Transfer {
    const controller = new AbortController();
    const stream = readPack(pack, controller.signal, readSource, fetcher);
    const timeout = setTimeout(stop, 5 * 60_000);
    function stop() {
      if (current !== transfer) return;
      current = undefined;
      clearTimeout(timeout);
      owner.removeListener('destroyed', stop);
      owner.removeListener('render-process-gone', stop);
      owner.removeListener('did-start-loading', stop);
      controller.abort();
      void stream.return(undefined).catch(() => {});
    }
    const transfer = { owner, pack, id, offset: 0, reading: false, stream, stop };
    owner.once('destroyed', stop);
    owner.once('render-process-gone', stop);
    owner.once('did-start-loading', stop);
    current = transfer;
    return transfer;
  }

  async function request(owner: Owner, input: Request): Promise<GameCenterResponse> {
    if (input.op === 'game-pack-source') return { op: input.op, source: await readSource() };
    if (input.op === 'game-pack-cancel') {
      if (current?.id === input.requestId && current.owner === owner) current.stop();
      return { op: input.op };
    }
    const task = current ?? (input.offset === 0 && start(owner, input.pack, input.requestId));
    if (
      !task ||
      task.owner !== owner ||
      task.id !== input.requestId ||
      task.pack !== input.pack ||
      task.offset !== input.offset ||
      task.reading
    )
      throw Error('Unexpected pack request');
    task.reading = true;
    try {
      const next = await task.stream.next();
      if (current !== task || next.done === true) throw Error('Pack download interrupted');
      task.offset += next.value.bytes.byteLength;
      if (next.value.done) task.stop();
      return { op: input.op, ...next.value };
    } catch (error) {
      task.stop();
      throw error;
    } finally {
      task.reading = false;
    }
  }
  return { request, dispose: () => current?.stop() };
}
