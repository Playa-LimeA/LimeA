import type { EventEmitter } from 'node:events';
import type { CharacterMarketSource } from '../../shared/contracts/character-market.ts';
import type {
  GameCenterRequest,
  GameCenterResponse,
  GameCenterEvent,
} from '../../shared/contracts/game-center.ts';
import { PLUGIN_MARKET_ROOTS } from '../../shared/contracts/plugin-market.ts';
import { optionalPacks, type OptionalPack } from '../../shared/games/optional-packs.ts';
import { PackLibrary, writeChunk } from './game-pack-library.ts';

type Request = Extract<GameCenterRequest, { op: `game-pack-${string}` }>;
type Progress = Extract<GameCenterEvent, { type: 'game-pack-progress' }>;
type Owner = Pick<EventEmitter, 'once' | 'removeListener'>;
type Result = Extract<GameCenterResponse, { op: 'game-pack-download' }>['result'];
interface Options {
  userData: string;
  choose: () => Promise<string | undefined>;
  fetcher?: typeof fetch;
  idleMs?: number;
}
type Job = {
  owner: Owner;
  id: string;
  controller: AbortController;
  finished: Promise<Result>;
  stop?: 'paused' | 'cancelled';
};

// Fetch a single immutable release. No renderer-controlled URL, filename, offset or directory.
// If a mirror ignores Range, truncate only the partial file and consume its full 200 response.
async function receive(
  library: PackLibrary,
  key: OptionalPack,
  source: CharacterMarketSource,
  job: Job,
  opts: Options,
  notify: (event: Progress) => void,
) {
  const target = optionalPacks[key];
  const { signal } = job.controller;
  const { file, offset } = await library.staging(key, target.sha256);
  let pos = offset,
    last = -Infinity;
  function report(checking = false) {
    const now = Date.now();
    if (!checking && now - last < 100) return;
    last = now;
    notify({ type: 'game-pack-progress', requestId: job.id, source, received: pos, checking });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  function idle() {
    clearTimeout(timer);
    timer = setTimeout(() => job.controller.abort(), opts.idleMs ?? 60000);
  }
  try {
    signal.throwIfAborted();
    report();
    // Always publish the first successful write, even if the connection then stalls.
    last = -Infinity;
    if (pos < target.bytes) {
      const headers: Record<string, string> = { 'Accept-Encoding': 'identity' };
      if (pos) headers.Range = 'bytes=' + pos + '-';
      idle();
      const response = await (opts.fetcher ?? fetch)(
        PLUGIN_MARKET_ROOTS[source] + 'game-packs/' + key + '/' + target.file,
        { signal, redirect: 'error', credentials: 'omit', headers },
      );
      if (!response.body) throw Error('No resource stream');
      const reader = response.body.getReader();
      const cancel = () => {
        void reader.cancel().catch(() => {});
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        signal.throwIfAborted();
        const range = response.status === 206;
        const encoding = response.headers.get('content-encoding');
        const encoded = encoding && encoding !== 'identity';
        const length = response.headers.get('content-length');
        if (range) {
          if (
            !pos ||
            encoded ||
            response.headers.get('content-range') !==
              `bytes ${pos}-${target.bytes - 1}/${target.bytes}`
          )
            throw Error('Bad resume response');
        } else if (response.status !== 200) throw Error('Invalid download response');
        if (!encoded && length !== null && Number(length) !== target.bytes - (range ? pos : 0))
          throw Error('Wrong download size');
        if (!range && pos) {
          await file.truncate(0);
          pos = 0;
        }
        for (;;) {
          idle();
          const item = await reader.read();
          clearTimeout(timer);
          signal.throwIfAborted();
          if (item.done) break;
          const { value } = item;
          if (pos + value.byteLength > target.bytes) throw Error('Oversized download');
          await writeChunk(file, value, pos);
          pos += value.byteLength;
          report();
        }
      } finally {
        signal.removeEventListener('abort', cancel);
        await reader.cancel().catch(() => {});
      }
    }
    signal.throwIfAborted();
    if (pos !== target.bytes) throw Error('Short download');
    await file.sync();
  } finally {
    clearTimeout(timer);
    await file.close();
  }
  signal.throwIfAborted();
  report(true);
  await library.commit(key, target.sha256, false, signal);
}

export function createGamePackDownloads(
  readSource: () => Promise<CharacterMarketSource>,
  options: Options,
) {
  const library = new PackLibrary(options.userData);
  let current: Job | undefined,
    writing = false;
  function stop(job: Job, keep = true) {
    job.stop ??= keep ? 'paused' : 'cancelled';
    job.controller.abort();
    return job.finished;
  }
  async function download(
    job: Job,
    pack: OptionalPack,
    notify: (event: Progress) => void,
  ): Promise<Result> {
    const leave = () => {
      void stop(job);
    };
    const events = ['destroyed', 'render-process-gone', 'did-start-loading'];
    for (const event of events) job.owner.once(event, leave);
    try {
      const source = await readSource();
      job.controller.signal.throwIfAborted();
      await receive(library, pack, source, job, options, notify);
      return 'installed';
    } catch (e) {
      if (job.stop === 'cancelled') {
        try {
          await library.discard(pack);
        } catch {
          return 'failed';
        }
      }
      return job.stop ?? ((e as NodeJS.ErrnoException).code === 'ENOSPC' ? 'space' : 'failed');
    } finally {
      for (const event of events) job.owner.removeListener(event, leave);
      current = undefined;
    }
  }
  async function request(
    owner: Owner,
    input: Request,
    notify: (event: Progress) => void = () => {},
  ): Promise<GameCenterResponse> {
    const { op } = input;
    if (op === 'game-pack-source') return { op, source: await readSource() };
    if (op === 'game-pack-cancel') {
      if (current?.id === input.requestId && current.owner === owner)
        await stop(current, input.keep);
      return { op };
    }
    const { pack } = input;
    if (op === 'game-pack-read')
      return { op, bytes: await library.read(pack, input.hash, input.offset, input.length) };
    if (op === 'game-pack-manage' && input.action === 'status') {
      if (current) await current.finished;
      return { op, status: await library.status(pack) };
    }
    if (current || writing) throw Error('Another game resource operation is active');
    if (op === 'game-pack-download') {
      // The first AI Wars motion pack is a local import only.
      if (pack === 'ai-wars') return { op, result: 'failed' };
      const job: Job = {
        owner,
        id: input.requestId,
        controller: new AbortController(),
        finished: Promise.resolve('failed'),
      };
      current = job;
      job.finished = download(job, pack, notify);
      return { op, result: await job.finished };
    }
    writing = true;
    try {
      if (op === 'game-pack-import')
        return { op, done: await library.upload(pack, input.hash, input.offset, input.bytes) };
      if (input.action === 'choose') await library.choose(pack, options.choose);
      if (input.action === 'discard') await library.discard(pack);
      if (input.action === 'remove') await library.remove(pack);
      const status = await library.status(pack);
      if (input.action === 'verify') return { op, status, valid: await library.verify(pack) };
      return { op, status };
    } finally {
      writing = false;
    }
  }
  return {
    request,
    dispose: async () => {
      if (current) await stop(current);
    },
  };
}
