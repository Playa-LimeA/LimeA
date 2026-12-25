import { editions } from './storage';

export interface Valley {
  version: number;
  companyCards: boolean;
  match: boolean;
  route: {
    id: number;
    kind: string;
    x: number;
    z: number;
    company?: { key: string; number: number; avatar: string | null };
  }[];
  buildings: Record<string, unknown>;
  images: Record<string, string> & { home: string };
  geometries: unknown[];
  materials: unknown[];
  players: unknown[];
  network: { lanes: unknown[] };
}

const companies = new Map<number, string>([
  [5, 'NVIDIA'],
  [10, 'ByteDance'],
  [16, 'Xiaomi'],
  [20, 'AMD'],
  [26, 'Alibaba'],
  [32, 'Meta'],
  [36, 'Ascend'],
  [43, 'Zhipu'],
  [47, 'Anthropic'],
  [53, 'Google'],
  [58, 'DeepSeek'],
  [64, 'xAI'],
  [70, 'OpenAI'],
  [76, 'Moonshot'],
  [82, 'MiniMax'],
]);

function validate(pack: Valley, mediaCount: number, match: boolean) {
  const { images, route, buildings } = pack;
  if (
    pack.version !== 10 ||
    route.length !== 88 ||
    pack.players.length !== (match ? 4 : 3) ||
    pack.geometries.length !== 64 ||
    pack.materials.length !== (match ? 173 : 171) ||
    pack.network.lanes.length !== 50 ||
    Object.keys(buildings).length !== 223 ||
    Object.keys(images).length !== mediaCount ||
    !images.home.startsWith('data:image/png;base64,') ||
    !Object.values(images).every((s) => /^data:image\/(png|svg\+xml);base64,/.test(s))
  )
    throw Error('Invalid scenery');
  const avatars = new Set<string>();
  let plots = 0;
  for (const [i, t] of route.entries()) {
    const next = route[(i + 1) % 88]!;
    if (
      t.id !== i ||
      Math.abs(t.x - next.x) + Math.abs(t.z - next.z) !== 1 ||
      companies.get(i + 1) !== t.company?.key
    )
      throw Error('Invalid route');
    if (t.company) {
      const { key, number, avatar } = t.company;
      if (
        number !== i + 1 ||
        t.kind !== 'company' ||
        !images[key + '-mark'] ||
        !images[key + '-精简'] ||
        !buildings[i + '-0']
      )
        throw Error('Invalid headquarters');
      if (avatar && images[avatar]) avatars.add(avatar);
    }
    if (t.kind === 'lot') {
      plots++;
      for (let level = 0; level <= 3; level++)
        if (!buildings[i + '-' + level]) throw Error('Missing building');
    }
  }
  if (plots !== 52 || avatars.size !== 12) throw Error('Incomplete roster');
  for (let n = 1; n <= 6; n++)
    if (!images['正' + n] || !images['背' + n]) throw Error('Missing ticket');
}

interface PackedMusic {
  name: string;
  data: string;
}

function readMusic(edition: (typeof editions)[number], music?: PackedMusic) {
  if (!('music' in edition)) {
    if (music !== undefined) throw Error('Unexpected music');
    return undefined;
  }
  const { name, bytes } = edition.music;
  if (music?.name !== name || music.data.length !== Math.ceil(bytes / 3) * 4)
    throw Error('Invalid music');
  const binary = atob(music.data);
  if (binary.length !== bytes) throw Error('Incorrect music length');
  const buffer = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i++) buffer[i] = binary.charCodeAt(i);
  return new File([buffer], name, { type: 'audio/mpeg' });
}

// Only a known release reaches decompression. Never reopen the selected file.
export async function readPack(file: Blob, signal: AbortSignal) {
  const release = editions.find((item) => item.bytes === file.size);
  if (!release) throw Error('Incorrect pack size');
  const raw = await file.arrayBuffer();
  signal.throwIfAborted();
  const digest = await crypto.subtle.digest('SHA-256', raw);
  const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  if (hash !== release.sha256) throw Error('Incorrect pack hash');
  const data = new Blob([raw]);
  const reader = data.stream().pipeThrough(new DecompressionStream('gzip'), { signal }).getReader();
  const bytes = new Uint8Array(release.expanded);
  let position = 0;
  for (;;) {
    const item = await reader.read();
    if (item.done) break;
    if (item.value.length > bytes.length - position) {
      await reader.cancel();
      throw Error('Oversized data');
    }
    bytes.set(item.value, position);
    position += item.value.length;
  }
  if (position !== bytes.length) throw Error('Incorrect data length');
  signal.throwIfAborted();
  const { music, ...content }: Valley & { music?: PackedMusic } = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  );
  content.match = release.mode === 'match';
  validate(content, release.media, content.match);
  content.companyCards = content.match || release.mode === 'cards';
  const game = { content, edition: release, music: readMusic(release, music) };
  return { data, game, hash, icon: content.images.home };
}
