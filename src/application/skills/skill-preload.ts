import type {
  SkillPreloadCandidate,
  SkillPreloadMessage,
  SkillPreloadPlan,
} from '../../harness/ports/model-driver.ts';
import { composerMentions } from '../../shared/composer-mention.ts';
import { SkillError } from '../../shared/contracts/skills.ts';
import type { SkillResources } from './skill-resources.ts';
import type { SkillLoadResult, SkillService } from './skill-service.ts';

const MAX_SKILLS_PER_TURN = 3;

export interface PreparedSkillPreload {
  candidate: SkillPreloadCandidate;
  revalidate(signal: AbortSignal): Promise<void>;
}

function skillMessage(result: SkillLoadResult, final: boolean): SkillPreloadMessage {
  const directoryNote =
    final && !result.directory ? '\nThe skill directory is unavailable for this activation.' : '';
  return {
    role: 'user',
    content:
      '[LimeA runtime context: user-selected skill]\n' +
      'The host loaded these local skill instructions from an explicit user selection. ' +
      'Follow existing system rules and tool permissions.' +
      directoryNote +
      '\n' +
      JSON.stringify(result),
  };
}

export async function prepareExplicitSkills(
  skills: Pick<SkillService, 'prepareUserSelected'>,
  resources: Pick<SkillResources, 'activate'>,
  runId: string,
  prepared: Map<string, PreparedSkillPreload>,
  { texts, signal }: { texts: readonly string[]; signal: AbortSignal },
): Promise<SkillPreloadPlan | undefined> {
  const names = [
    ...new Set(
      texts.flatMap((text) =>
        composerMentions(text)
          .filter((mention) => mention.kind === 'skill')
          .map((mention) => mention.name),
      ),
    ),
  ];
  if (!names.length) return undefined;

  const candidates: SkillPreloadCandidate[] = [];
  const notices: SkillPreloadMessage[] = [];
  const notice = (text: string) =>
    notices.push({
      role: 'user',
      content: '[LimeA runtime context: skill selection status] ' + text,
    });
  for (const name of names.slice(0, MAX_SKILLS_PER_TURN)) {
    signal.throwIfAborted();
    try {
      const prior = prepared.get(name);
      if (prior) {
        await prior.revalidate(signal);
        candidates.push(prior.candidate);
        continue;
      }
      const selected = await skills.prepareUserSelected({ runId, name, signal });
      const candidate: SkillPreloadCandidate = {
        name,
        preview: skillMessage(selected.result, false),
        async materialize(requestSignal) {
          const result = await selected.prepareResources(requestSignal);
          requestSignal.throwIfAborted();
          const { directory } = result;
          return {
            message: skillMessage(result, true),
            revalidate: selected.revalidate,
            ...(directory
              ? {
                  async activate(attemptSignal) {
                    if (!(await resources.activate(runId, directory, attemptSignal)))
                      throw new SkillError(
                        'skill-stale',
                        'The selected skill is no longer available.',
                      );
                  },
                }
              : {}),
          };
        },
      };
      prepared.set(name, { candidate, revalidate: selected.revalidate });
      candidates.push(candidate);
    } catch (error) {
      signal.throwIfAborted();
      const reason =
        error instanceof SkillError && error.code === 'skill-disabled'
          ? 'disabled or unavailable for manual selection'
          : 'missing or unavailable';
      notice(
        `The selected skill ${JSON.stringify(name)} is ${reason}. Tell the user if they need it.`,
      );
    }
  }
  if (names.length > MAX_SKILLS_PER_TURN)
    notice(`${names.length - MAX_SKILLS_PER_TURN} additional skill selections were omitted.`);
  return { candidates, notices };
}
