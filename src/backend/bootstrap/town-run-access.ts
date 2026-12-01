import type { PluginRunContext } from '@limea/plugin-api';
import { abortable } from '../../shared/abortable.ts';
import type { TownToolActor } from '../../plugins/backend/tool-registry.ts';
import {
  parseTownPromptState,
  parseTownRecentEvents,
  readTownPromptClock,
  readTownPromptState,
  type TownPromptContext,
} from '../models/town-context.ts';

interface TownInstallation {
  key: string;
  instance?: object;
  residency: boolean;
  events?: boolean;
}

interface TownGrant {
  installation: string;
  actor: TownToolActor;
}

function sameInstallation(expected: TownInstallation, actual: TownInstallation | undefined) {
  return expected.key === actual?.key && expected.instance === actual.instance;
}

export function createTownRunAccess(options: {
  installation: () => TownInstallation | undefined;
  role: (context: PluginRunContext) => Promise<string | null>;
  read: (characterId: string) => Promise<unknown>;
  readClock?: () => Promise<unknown>;
  eventsEnabled?: () => Promise<boolean>;
}) {
  const grants = new Map<string, TownGrant | null>();

  async function current(context: PluginRunContext, signal = AbortSignal.timeout(300)) {
    if (context.mode !== 'chat' || grants.get(context.runId) === null) return null;
    const installation = options.installation();
    let candidate: { grant: TownGrant; state: Record<string, unknown> } | null = null;
    if (installation?.residency) {
      candidate = await abortable(
        (async () => {
          const characterId = await options.role(context);
          if (!characterId) return null;
          const result = await options.read(characterId);
          if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
          const { residentGeneration, ...state } = result as Record<string, unknown>;
          if (
            typeof residentGeneration !== 'number' ||
            !Number.isSafeInteger(residentGeneration) ||
            residentGeneration < 1 ||
            options.installation()?.key !== installation.key
          ) {
            return null;
          }
          return {
            grant: { installation: installation.key, actor: { characterId, residentGeneration } },
            state,
          };
        })(),
        signal,
      ).catch(() => null);
    }
    if (!grants.has(context.runId)) grants.set(context.runId, candidate?.grant ?? null);
    const original = grants.get(context.runId);
    if (
      !candidate ||
      !original ||
      original.installation !== candidate.grant.installation ||
      original.actor.characterId !== candidate.grant.actor.characterId ||
      original.actor.residentGeneration !== candidate.grant.actor.residentGeneration
    ) {
      return null;
    }
    return candidate;
  }

  return {
    actor: async (context: PluginRunContext) => (await current(context))?.grant.actor ?? null,
    async prompt(
      context: PluginRunContext,
      characterId: string,
    ): Promise<TownPromptContext | undefined> {
      if (context.mode !== 'chat') return undefined;
      const installation = options.installation();
      if (!installation) return undefined;
      if (!installation.residency) {
        // Older versions predate resident enrollment and keep their existing prompt behavior.
        const state = await readTownPromptState(() => options.read(characterId));
        return sameInstallation(installation, options.installation()) ? { state } : undefined;
      }
      const signal = AbortSignal.timeout(300);
      const resident = await current(context, signal);
      if (
        !resident ||
        resident.grant.actor.characterId !== characterId ||
        !sameInstallation(installation, options.installation())
      ) {
        return undefined;
      }
      const [clock, includeRecentEvents] = await Promise.all([
        options.readClock ? readTownPromptClock(options.readClock, signal) : null,
        installation.events && options.eventsEnabled && !signal.aborted
          ? abortable(Promise.resolve().then(options.eventsEnabled), signal).catch(() => false)
          : false,
      ]);
      if (!grants.has(context.runId) || !sameInstallation(installation, options.installation())) {
        return undefined;
      }
      const recentEvents = includeRecentEvents
        ? parseTownRecentEvents(resident.state.recentEvents)
        : undefined;
      return {
        state: parseTownPromptState(resident.state),
        ...(clock ? { clock } : {}),
        ...(recentEvents ? { recentEvents } : {}),
      };
    },
    finished(runId: string) {
      grants.delete(runId);
    },
  };
}
