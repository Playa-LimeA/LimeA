import type { SpeechConfig, SpeechCloneInput } from '../../shared/contracts/speech.ts';
import type { SpeechVoice } from '../../shared/contracts/speech-voices.ts';
/** 内置 MiniMax 和后续语音插件共用的供应商端口；不拥有播放或会话状态。 */
export interface SpeechProvider {
  id: string;
  listVoices(input: { apiKey: string; signal: AbortSignal }): Promise<SpeechVoice[]>;
  synthesize(input: {
    config: SpeechConfig;
    text: string;
    apiKey: string;
    signal: AbortSignal;
    onChunk: (audio: Uint8Array) => void;
  }): Promise<Uint8Array>;
  upload(input: {
    audio: Uint8Array;
    name: string;
    apiKey: string;
    signal: AbortSignal;
  }): Promise<string>;
  clone(
    input: SpeechCloneInput & { apiKey: string; signal: AbortSignal; model: string },
  ): Promise<{ voiceId: string }>;
}
