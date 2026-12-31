import { randomBytes } from 'node:crypto';
import {
  createGameSpeech,
  type GameSpeechPort,
} from '../../application/games/kernel/game-speech.ts';

// 与游戏中心窗口分别认领语音事件，客户端只能领取本桥刚刚生成的句子。
export function createCompanionVoice(port: GameSpeechPort) {
  const tickets = new Map<string, { characterId: string; text: string; until: number }>();
  let pending: { id: string; signal: AbortSignal; complete: (ok: boolean) => void } | undefined;
  const speech = createGameSpeech({
    port: {
      ...port,
      start(input) {
        if (!pending || pending.signal.aborted) throw Error('cancelled');
        pending.id = input.requestId;
        return port.start(input);
      },
    },
    emit(event) {
      if (pending?.id === event.requestId) pending.complete(event.type === 'complete');
    },
  });
  function issue(characterId: string, text: string) {
    for (const [id, item] of tickets) if (item.until < Date.now()) tickets.delete(id);
    if (tickets.size >= 12) tickets.delete(tickets.keys().next().value!);
    const key = randomBytes(20).toString('hex');
    tickets.set(key, { characterId, text, until: Date.now() + 20000 });
    return key;
  }
  async function audio(key: string, signal: AbortSignal) {
    const ticket = tickets.get(key);
    tickets.delete(key);
    if (!ticket || ticket.until < Date.now()) return null;
    return synthesize(ticket, signal);
  }
  async function synthesize(ticket: { characterId: string; text: string }, signal: AbortSignal) {
    if (pending || signal.aborted) return null;
    const result = Promise.withResolvers<boolean>();
    const state = { id: '', signal, complete: result.resolve };
    pending = state;
    function abort() {
      result.resolve(false);
      if (state.id) void speech.stop(state.id);
    }
    signal.addEventListener('abort', abort, { once: true });
    try {
      const requestId = await speech.speak({ characterId: ticket.characterId, text: ticket.text });
      if (!(await result.promise) || signal.aborted) return null;
      const clip = await speech.audio(requestId);
      if (signal.aborted || clip.base64.length > 4 * 1024 * 1024) return null;
      return clip;
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (
        code === 'game-speech-busy' ||
        code === 'game-speech-no-voice' ||
        code === 'game-speech-unavailable'
      )
        throw err;
      return null;
    } finally {
      signal.removeEventListener('abort', abort);
      pending = undefined;
    }
  }
  return {
    issue,
    audio,
    preview: (characterId: string, signal: AbortSignal) =>
      synthesize({ characterId, text: '你好呀，能听到我的声音吗？一起玩一局吧！' }, signal),
    voices: speech.voices,
    route: speech.route,
    close() {
      tickets.clear();
      void speech.stopAll();
    },
  };
}
