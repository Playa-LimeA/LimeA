import type { ChatMessagePart } from '../../../../shared/contracts/chat.ts';
import {
  nativeSearchObservationSchema,
  type NativeSearchObservation,
} from '../../../../shared/contracts/tools/web-search.ts';

interface NativeSearchPart {
  observation: NativeSearchObservation;
  stepId: string | null;
  attemptId: string | null;
}

/** 旧观测可能缺少请求归属。保留可读记录，单条坏数据不影响整轮展示。 */
export function readNativeSearchPart(part: ChatMessagePart): NativeSearchPart | null {
  if (part.kind !== 'search') return null;
  try {
    const parsed = JSON.parse(part.text) as {
      observation?: unknown;
      stepId?: unknown;
      attemptId?: unknown;
    };
    const observation = nativeSearchObservationSchema.safeParse(parsed.observation);
    if (!observation.success) return null;
    return {
      observation: observation.data,
      stepId: typeof parsed.stepId === 'string' ? parsed.stepId : null,
      attemptId: typeof parsed.attemptId === 'string' ? parsed.attemptId : null,
    };
  } catch {
    return null;
  }
}

/** 厂商调用标识的作用域是单次模型请求。 */
export function nativeSearchKey({ observation, stepId, attemptId }: NativeSearchPart): string {
  return JSON.stringify([stepId, attemptId, observation.id]);
}
