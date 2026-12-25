// Durations in ms. Use the animation clock for the map, wall time only to
// debounce rapid input and to audition the same effects from the notebook.
export const cueGain = {
  page: 0.46,
  fan: 0.52,
  flip: 0.62,
  stamp: 0.95,
  close: 0.44,
  pawnA: 0.36,
  pawnB: 0.34,
  key: 0.43,
  base: 0.67,
  snap: 0.45,
  lock: 0.58,
  slide: 0.27,
  tap: 0.23,
  pick: 0.27,
  tokens: 0.49,
  bonus: 0.39,
  turn: 0.38,
  power: 0.48,
  loss: 0.44,
  wave: 0.34,
  ready: 0.41,
};
export type Sample = keyof typeof cueGain;
export type JourneyCue = Sample | 'step' | 'message' | 'opponent';

export function createCuePlayer(play: (key: Sample) => void, now = () => performance.now()) {
  const last = new Map<JourneyCue, number>();
  let foot = false;
  return (cue: JourneyCue) => {
    const time = now();
    const gap = cue === 'message' ? 1300 : cue === 'pick' ? 160 : 75;
    if (time - (last.get(cue) ?? -Infinity) < gap) return;
    last.set(cue, time);
    if (cue === 'step') {
      foot = !foot;
      play(foot ? 'pawnA' : 'pawnB');
    } else if (cue === 'message') play('tap');
    else if (cue === 'opponent') play('key');
    else play(cue);
  };
}

export function assemblySound(
  cue: { t: number; assembly: number; landed: number; imprint: boolean; hit: number } | number,
  cpu: boolean,
  speed: number,
): JourneyCue | undefined {
  if (typeof cue === 'number') {
    if (cpu) return speed === 1 && cue === 3 ? 'opponent' : undefined;
    return (['slide', undefined, 'slide', 'lock', 'power'] as const)[cue];
  }
  if (cpu) return speed === 1 && cue.landed === 1 ? 'opponent' : undefined;
  if (cue.imprint) return cue.hit < 0 ? undefined : cue.t < 0.28 ? 'stamp' : 'wave';
  if (cue.assembly >= 0.8) return 'ready';
  return ([undefined, 'base', 'snap', 'key', 'lock'] as const)[cue.landed];
}

export const auditions: { title: string; icon: string; events: [number, JourneyCue][] }[] = [
  {
    title: '抽 Token',
    icon: 'card-library',
    events: [
      [0, 'fan'],
      [890, 'flip'],
      [1110, 'turn'],
    ],
  },
  {
    title: '棋子走格',
    icon: 'car',
    events: [
      [0, 'step'],
      [352, 'step'],
      [704, 'step'],
      [1056, 'base'],
    ],
  },
  {
    title: '公司抽卡',
    icon: 'stars',
    events: [
      [0, 'fan'],
      [610, 'flip'],
      [1070, 'bonus'],
    ],
  },
  {
    title: '调用费',
    icon: 'card-thunder',
    events: [
      [0, 'tokens'],
      [590, 'loss'],
    ],
  },
  {
    title: '买地建站',
    icon: 'card-tools',
    events: [
      [0, 'stamp'],
      [180, 'wave'],
      [1484, 'base'],
      [1781, 'snap'],
      [2079, 'key'],
      [2376, 'lock'],
      [2625, 'ready'],
    ],
  },
  {
    title: '插卡通电',
    icon: 'chip',
    events: [
      [0, 'pick'],
      [370, 'slide'],
      [650, 'lock'],
      [825, 'power'],
    ],
  },
];
