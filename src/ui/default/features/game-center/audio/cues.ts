import type { SfxCue } from './audio-cues';
import deal from '../../../assets/game-center/audio/sfx/deal.ogg?inline';
import stage from '../../../assets/game-center/audio/sfx/stage.ogg?inline';
import yourTurn from '../../../assets/game-center/audio/sfx/your-turn.ogg?inline';
import tick from '../../../assets/game-center/audio/sfx/tick.ogg?inline';
import tally from '../../../assets/game-center/audio/sfx/tally.ogg?inline';
import tie from '../../../assets/game-center/audio/sfx/tie.ogg?inline';
import outCivilian from '../../../assets/game-center/audio/sfx/out-civilian.ogg?inline';
import outUndercover from '../../../assets/game-center/audio/sfx/out-undercover.ogg?inline';
import win from '../../../assets/game-center/audio/sfx/win.ogg?inline';
import lose from '../../../assets/game-center/audio/sfx/lose.ogg?inline';
import roundStart from '../../../assets/game-center/audio/sfx/round-start.ogg?inline';
import correct from '../../../assets/game-center/audio/sfx/correct.ogg?inline';
import correctSelf from '../../../assets/game-center/audio/sfx/correct-self.ogg?inline';
import reveal from '../../../assets/game-center/audio/sfx/reveal.ogg?inline';
import fanfare from '../../../assets/game-center/audio/sfx/fanfare.ogg?inline';
import drumroll from '../../../assets/game-center/audio/sfx/drumroll.ogg?inline';
import revealHit from '../../../assets/game-center/audio/sfx/reveal-hit.ogg?inline';
import drawGuessMusic from '../../../assets/game-center/audio/music/draw-guess.ogg';
import undercoverMusic from '../../../assets/game-center/audio/music/undercover.ogg';

/**
 * 音效内嵌进代码（data URL），不依赖运行时去读文件；背景音乐较大，按打包后的文件地址边读边放。
 * 素材来源与许可见仓库根目录 NOTICE 的“游戏中心音频素材”一节。
 */
export const SFX: Record<SfxCue, string> = {
  deal,
  stage,
  'your-turn': yourTurn,
  tick,
  tally,
  tie,
  'out-civilian': outCivilian,
  'out-undercover': outUndercover,
  win,
  lose,
  'round-start': roundStart,
  correct,
  'correct-self': correctSelf,
  reveal,
  fanfare,
  drumroll,
  'reveal-hit': revealHit,
};

/** 素材已统一到相近的峰值；这里按听感再压低偏响、偏密的几个。 */
export const SFX_GAIN: Partial<Record<SfxCue, number>> = {
  tick: 0.45,
  stage: 0.6,
  win: 0.75,
  lose: 0.75,
  fanfare: 0.75,
  drumroll: 0.7,
};

export type MusicTrack = 'draw-guess' | 'undercover';

export const MUSIC: Record<MusicTrack, string> = {
  'draw-guess': drawGuessMusic,
  undercover: undercoverMusic,
};

/** 设置页“音乐来源”里列出的署名，曲名和作者保持原文。 */
export const MUSIC_CREDITS: { track: MusicTrack; title: string; url: string }[] = [
  {
    track: 'draw-guess',
    title: 'Monkeys Spinning Monkeys',
    url: 'https://incompetech.com/music/royalty-free/',
  },
  {
    track: 'undercover',
    title: 'Sneaky Snitch',
    url: 'https://incompetech.com/music/royalty-free/',
  },
];
