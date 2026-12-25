import type { Valley } from './pack';
export function mount(
  host: HTMLElement,
  data: Valley,
  signal: AbortSignal,
  manage: () => void,
  failed: () => void,
  trip: import('./journey-save.js').JourneyRecord | undefined,
  home: (setup?: boolean) => void,
  sound: (cue: import('./journey-cues').JourneyCue) => void,
  soundEnabled: (toggle?: boolean) => boolean,
  request: import('../../game-registry').GamePageProps['services']['gameCenterRequest'],
): Promise<void>;
