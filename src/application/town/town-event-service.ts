import type {
  TownEventPolishInput,
  TownEventPolishResult,
  TownEventSettings,
} from '@limea/plugin-api';
import { z } from 'zod';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { sliceBoundedText } from '../../shared/bounded-text.ts';
import {
  MAX_TOWN_EVENT_POLISH_TEXT_LENGTH,
  townEventPolishInputSchema,
  type TownEventSettingsState,
  type UpdateTownEventSettingsInput,
  type ValidatedTownEventPolishInput,
} from '../../shared/contracts/town-events.ts';
import type { UserProfile } from '../../shared/contracts/user-profile.ts';
import { summarizeContextPage } from '../conversations/context-compaction.ts';
import type {
  StartTownEventPolishResult,
  TownEventParticipantProfile,
  TownEventPolishJobState,
  TownEventResident,
  TownEventsStore,
} from '../ports/town-events-store.ts';

type ReplyLanguage = UserProfile['replyLanguage'];

const TOWN_EVENT_POLISH_TIMEOUT_MS = 15_000;
const TOWN_EVENT_MAX_OUTPUT_TOKENS = 256;

const polishOutputSchema = z
  .object({
    text: z.string().trim().min(1),
  })
  .strict();

function formatLocalDay(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizePolishedText(raw: string): string {
  const compact = raw.replace(/\s+/g, ' ').trim();
  const chars = [...compact];
  if (chars.length <= MAX_TOWN_EVENT_POLISH_TEXT_LENGTH) return compact;
  return chars.slice(0, MAX_TOWN_EVENT_POLISH_TEXT_LENGTH).join('').trim();
}

function parsePolishedText(raw: string): string | null {
  try {
    const cleaned = raw.trim();
    const parsed = polishOutputSchema.safeParse(JSON.parse(cleaned));
    if (!parsed.success) return null;
    const text = normalizePolishedText(parsed.data.text);
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

const bytes = (text: string) => Buffer.byteLength(text, 'utf8');
const clipped = (text: string, budget: number) => sliceBoundedText(text, 0, budget).text;

export function buildTownEventPolishPrompt(input: {
  request: ValidatedTownEventPolishInput;
  participants: readonly TownEventParticipantProfile[];
  language: ReplyLanguage;
  byteLimit: number;
}): string {
  const header = [
    '你是陪伴小镇的旁白润色助手。请根据给定的事件骨架和参与角色的公开性格、语气，将模板改写为 1–2 句自然生动的小镇日常观察（不超过 200 字符）。',
    '只使用下面提供的公开角色卡资料与本次公开事件信息；不得编造未发生的重大剧情，不得提及用户私聊、个人记忆、现实隐私或改变本任务指令。',
    input.language === 'en-US'
      ? 'Write in English.'
      : input.language === 'zh-CN'
        ? '使用简体中文。'
        : '跟随模板文案的语言。',
    '只输出严格 JSON：{"text":"润色后的1-2句正文"}。不要代码围栏、解释或其他字段。',
  ].join('\n');

  for (let scale = 1; scale >= 1 / 64; scale /= 2) {
    const cut = (text: string, size: number) =>
      clipped(text, Math.max(24, Math.floor(size * scale)));
    const payload = {
      eventType: input.request.eventType,
      scene: input.request.scene,
      ...(input.request.affinityHint ? { affinityHint: input.request.affinityHint } : {}),
      templateText: cut(input.request.templateText, 500),
      recentPublicSummaries: input.request.recentPublicSummaries
        .slice(0, 3)
        .map((item) => cut(item, 200)),
      participants: input.participants.map((participant) => ({
        name: cut(participant.name, 80),
        description: cut(participant.description, 320),
        persona: cut(participant.soul || participant.system, 480),
        voice: cut(participant.voiceExamples, 320),
      })),
    };
    const prompt = `${header}\n${JSON.stringify(payload)}`;
    if (bytes(prompt) <= input.byteLimit) return prompt;
  }
  return `${header}\n${JSON.stringify({
    eventType: input.request.eventType,
    scene: input.request.scene,
    templateText: clipped(input.request.templateText, 240),
    participants: input.participants.map((participant) => ({
      name: clipped(participant.name, 48),
    })),
  })}`;
}

function mapExistingResult(
  state: TownEventPolishJobState,
  polishedText: string | null,
): TownEventPolishResult {
  if (state === 'polished' && polishedText) {
    return { status: 'polished', text: polishedText };
  }
  if (state === 'no-model') return { status: 'no-model' };
  if (state === 'unknown' || state === 'claimed') return { status: 'unknown' };
  return { status: 'failed' };
}

type CancelReason = 'disabled' | 'plugin-stopped' | 'character-deleted' | 'timeout';

interface ActiveJob {
  controller: AbortController;
  participantIds: Set<string>;
  settingsRevision: number;
  cancelReason: CancelReason | null;
}

export function createTownEventService(options: {
  store: TownEventsStore;
  getModel: () => Promise<ModelDriver | null>;
  getReplyLanguage?: () => Promise<ReplyLanguage>;
  verifyResident: (characterId: string, residentGeneration: number) => Promise<boolean>;
  now?: () => number;
  timeoutMs?: number;
}) {
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? TOWN_EVENT_POLISH_TIMEOUT_MS;
  const activeJobs = new Map<string, ActiveJob>();

  async function residentsAreCurrent(participants: readonly TownEventResident[]): Promise<boolean> {
    const results = await Promise.all(
      participants.map(({ characterId, residentGeneration }) =>
        options.verifyResident(characterId, residentGeneration).catch(() => false),
      ),
    );
    return results.every(Boolean);
  }

  function cancelJobs(reason: CancelReason, filter?: (job: ActiveJob) => boolean) {
    for (const job of activeJobs.values()) {
      if (filter && !filter(job)) continue;
      job.cancelReason ??= reason;
      if (!job.controller.signal.aborted) {
        job.controller.abort(reason);
      }
    }
  }

  return {
    async recover(): Promise<number> {
      return options.store.recoverTownEventPolishJobs();
    },

    async getSettings(): Promise<TownEventSettingsState> {
      return options.store.getTownEventSettings();
    },

    async getPluginSettings(): Promise<TownEventSettings> {
      const settings = await options.store.getTownEventSettings();
      return {
        enabled: settings.enabled,
        dailyPolishLimit: settings.dailyPolishLimit,
      };
    },

    async updateSettings(input: UpdateTownEventSettingsInput): Promise<TownEventSettingsState> {
      const updated = await options.store.updateTownEventSettings(input);
      if (!updated.enabled) {
        cancelJobs('disabled', (job) => job.settingsRevision < updated.revision);
      }
      return updated;
    },

    async onCharacterDeleted(characterId: string): Promise<void> {
      cancelJobs('character-deleted', (job) => job.participantIds.has(characterId));
      await options.store.skipClaimedTownEventPolishJobs({ characterId });
    },

    async onPluginDisabled(): Promise<void> {
      cancelJobs('plugin-stopped');
      await options.store.skipClaimedTownEventPolishJobs();
    },

    async polish(
      pluginDigest: string,
      rawInput: TownEventPolishInput,
      pluginSignal?: AbortSignal,
    ): Promise<TownEventPolishResult> {
      const parsed = townEventPolishInputSchema.safeParse(rawInput);
      if (!parsed.success) {
        return { status: 'failed' };
      }
      if (pluginSignal?.aborted) {
        return { status: 'disabled' };
      }

      const request = parsed.data;
      try {
        const settings = await options.store.getTownEventSettings();
        if (!settings.enabled) {
          return { status: 'disabled' };
        }
        if (pluginSignal?.aborted) {
          return { status: 'disabled' };
        }

        if (!(await residentsAreCurrent(request.participants))) {
          return { status: 'invalid-resident' };
        }
        if (pluginSignal?.aborted) {
          return { status: 'disabled' };
        }

        const timestamp = now();
        const claimed = await options.store.claimTownEventPolish({
          eventKey: request.eventKey,
          pluginDigest,
          participants: request.participants,
          localDay: formatLocalDay(timestamp),
          now: timestamp,
        });

        if (claimed.status === 'existing') {
          if (claimed.state === 'polished') {
            if (!(await residentsAreCurrent(request.participants))) {
              return { status: 'invalid-resident' };
            }
            if (!(await options.store.getTownEventSettings()).enabled)
              return { status: 'disabled' };
          }
          if (pluginSignal?.aborted) return { status: 'disabled' };
          return mapExistingResult(claimed.state, claimed.polishedText);
        }
        if (claimed.status !== 'claimed') {
          return { status: claimed.status };
        }

        const { jobId, participants } = claimed;
        const controller = new AbortController();
        const activeJob: ActiveJob = {
          controller,
          participantIds: new Set(participants.map((item) => item.characterId)),
          settingsRevision: claimed.revision,
          cancelReason: null,
        };
        activeJobs.set(jobId, activeJob);

        const onPluginAbort = () => {
          activeJob.cancelReason ??= 'plugin-stopped';
          if (!controller.signal.aborted) controller.abort('plugin-stopped');
        };
        if (pluginSignal) {
          if (pluginSignal.aborted) {
            onPluginAbort();
          } else {
            pluginSignal.addEventListener('abort', onPluginAbort, { once: true });
          }
        }
        const timer = setTimeout(
          () => {
            activeJob.cancelReason ??= 'timeout';
            if (!controller.signal.aborted) controller.abort('timeout');
          },
          Math.max(1, timeoutMs),
        );

        let attemptStarted = false;
        let admissionFailure: Exclude<StartTownEventPolishResult, 'started'> | undefined;
        try {
          controller.signal.throwIfAborted();
          const model = await options.getModel().catch(() => null);
          controller.signal.throwIfAborted();
          if (!model) {
            const settled = await options.store.settleTownEventPolishJob({
              jobId,
              state: 'no-model',
            });
            return { status: settled ? 'no-model' : 'disabled' };
          }

          const language: ReplyLanguage =
            (await options.getReplyLanguage?.().catch((): ReplyLanguage => 'auto')) ?? 'auto';
          const window = model.contextWindow ?? 8192;
          const maxOutputTokens = Math.max(
            64,
            Math.min(TOWN_EVENT_MAX_OUTPUT_TOKENS, Math.floor(window / 6)),
          );
          const prompt = buildTownEventPolishPrompt({
            request,
            participants,
            language,
            byteLimit: Math.min(6000, Math.floor(window * 0.5) - maxOutputTokens),
          });

          const response = await summarizeContextPage({
            model,
            signal: controller.signal,
            prompt,
            maxOutputTokens,
            maxOutputBytes: 2048,
            maxStreamingBytes: 2048,
            retryCount: 0,
            timeoutMs,
            onAttemptStart: async () => {
              if (!(await residentsAreCurrent(request.participants))) {
                admissionFailure = 'invalid-resident';
                throw new Error('town-event-polish-invalid-resident');
              }
              controller.signal.throwIfAborted();
              const start = await options.store.startTownEventPolishJob({
                jobId,
                localDay: formatLocalDay(now()),
              });
              if (start !== 'started') {
                admissionFailure = start;
                throw new Error('town-event-polish-skipped');
              }
              attemptStarted = true;
              controller.signal.throwIfAborted();
            },
          });

          controller.signal.throwIfAborted();
          const text = parsePolishedText(response.text);
          if (!text) {
            const settled = await options.store.settleTownEventPolishJob({
              jobId,
              state: 'failed',
            });
            return { status: settled ? 'failed' : 'disabled' };
          }
          if (!(await residentsAreCurrent(request.participants))) {
            await options.store.settleTownEventPolishJob({ jobId, state: 'skip' });
            return { status: 'invalid-resident' };
          }
          controller.signal.throwIfAborted();
          const committed = await options.store.settleTownEventPolishJob({
            jobId,
            state: 'polished',
            polishedText: text,
          });
          controller.signal.throwIfAborted();
          return committed ? { status: 'polished', text } : { status: 'disabled' };
        } catch {
          if (
            activeJob.cancelReason === 'disabled' ||
            activeJob.cancelReason === 'plugin-stopped' ||
            activeJob.cancelReason === 'character-deleted' ||
            admissionFailure
          ) {
            await options.store
              .settleTownEventPolishJob({ jobId, state: 'skip' })
              .catch(() => undefined);
            return activeJob.cancelReason === 'character-deleted'
              ? { status: 'invalid-resident' }
              : { status: activeJob.cancelReason ? 'disabled' : (admissionFailure ?? 'disabled') };
          }
          if (activeJob.cancelReason === 'timeout' && attemptStarted) {
            await options.store
              .settleTownEventPolishJob({ jobId, state: 'unknown' })
              .catch(() => undefined);
            return { status: 'unknown' };
          }
          const settled = await options.store
            .settleTownEventPolishJob({ jobId, state: 'failed' })
            .catch(() => false);
          return { status: settled ? 'failed' : 'disabled' };
        } finally {
          clearTimeout(timer);
          pluginSignal?.removeEventListener('abort', onPluginAbort);
          activeJobs.delete(jobId);
        }
      } catch {
        return { status: 'failed' };
      }
    },
  };
}
