import type { PluginRunContext } from '@limea/plugin-api';
import { abortable } from '../../shared/abortable.ts';
import type { TownToolActor } from '../../plugins/backend/tool-registry.ts';
import { readTownPromptState } from '../models/town-context.ts';

interface TownInstallation {
  key: string;
  residency: boolean;
  events?: boolean;
}

interface TownGrant {
  installation: string;
  actor: TownToolActor;
}

export function createTownRunAccess(options: {
  installation: () => TownInstallation | undefined;
  role: (context: PluginRunContext) => Promise<string | null>;
  read: (characterId: string) => Promise<unknown>;
  eventsEnabled?: () => Promise<boolean>;
}) {
  const grants = new Map<string, TownGrant | null>();

  async function current(context: PluginRunContext) {
    if (context.mode !== 'chat' || grants.get(context.runId) === null) return null;
    const installation = options.installation();
    let candidate: { grant: TownGrant; state: unknown } | null = null;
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
        AbortSignal.timeout(300),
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
    async prompt(context: PluginRunContext, characterId: string) {
      if (context.mode !== 'chat') return undefined;
      const installation = options.installation();
      if (!installation) return undefined;
      if (!installation.residency) {
        // Older versions predate resident enrollment and keep their existing prompt behavior.
        return {
          state: await readTownPromptState(() => options.read(characterId), {
            includeRecentEvents: false,
          }),
        };
      }
      const resident = await current(context);
      if (!resident) return undefined;
      const includeRecentEvents = Boolean(
        installation.events && (await options.eventsEnabled?.().catch(() => false)),
      );
      return {
        state: await readTownPromptState(async () => resident.state, {
          includeRecentEvents,
        }),
      };
    },
    finished(runId: string) {
      grants.delete(runId);
    },
  };
}
