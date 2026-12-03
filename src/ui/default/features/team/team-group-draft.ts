import {
  teamGroupDefaultMemberIds,
  type TeamGroupAudience,
  type TeamGroupGuidanceTarget,
  type TeamGroupRoom,
} from '../../../../shared/contracts/team-group.ts';

export type GroupTarget = { kind: 'member'; id: string } | { kind: 'everyone' };

type MentionSpan = { start: number; end: number; target: GroupTarget };

export interface GroupQuote {
  id: string;
  text: string;
  member?: { id: string; name: string };
  scheduled?: true;
}

export type TeamGroupReplyDefaults = Pick<TeamGroupRoom, 'replyMode' | 'replyModeRevision'>;

export interface TeamGroupDraft {
  guidanceTarget?: TeamGroupGuidanceTarget;
  revision: number;
  inputVersion: number;
  text: string;
  mentions: readonly MentionSpan[];
  quote: GroupQuote | null;
  quoteDelivery: 'default' | 'member' | 'silent';
}

/** Editing guidance binds its target batch until the draft is sent or cleared. */
export function retainGroupGuidanceTarget(
  draft: TeamGroupDraft,
  target: TeamGroupGuidanceTarget | null,
): TeamGroupDraft {
  const { guidanceTarget, ...rest } = draft;
  const retained = draft.text.trim() ? (guidanceTarget ?? target) : null;
  return retained ? { ...rest, guidanceTarget: retained } : rest;
}

export const emptyTeamGroupDraft: TeamGroupDraft = {
  revision: 0,
  inputVersion: 0,
  text: '',
  mentions: [],
  quote: null,
  quoteDelivery: 'default',
};

export function replaceGroupDraftText(
  draft: TeamGroupDraft,
  start: number,
  end: number,
  replacement: string,
  target?: GroupTarget,
  mentionLength = replacement.length,
): TeamGroupDraft {
  const change = replacement.length - (end - start);
  const mentions = draft.mentions.flatMap((span) => {
    if (span.end <= start) return [span];
    if (span.start < end) return [];
    return [{ ...span, start: span.start + change, end: span.end + change }];
  });
  if (target) mentions.push({ start, end: start + mentionLength, target });
  mentions.sort((a, b) => a.start - b.start);
  return {
    ...draft,
    text: draft.text.slice(0, start) + replacement + draft.text.slice(end),
    mentions,
    revision: draft.revision + 1,
  };
}

/** The caret disambiguates edits to consecutive identical mentions with different identities. */
export function editGroupDraftText(
  draft: TeamGroupDraft,
  text: string,
  caret = text.length,
): TeamGroupDraft {
  if (text === draft.text) return draft;
  let suffix = 0;
  const maxSuffix = Math.min(draft.text.length, text.length - caret);
  while (
    suffix < maxSuffix &&
    draft.text[draft.text.length - suffix - 1] === text[text.length - suffix - 1]
  )
    suffix++;
  const oldEnd = draft.text.length - suffix;
  const nextEnd = text.length - suffix;
  let start = 0;
  while (start < oldEnd && start < nextEnd && draft.text[start] === text[start]) start++;
  return replaceGroupDraftText(draft, start, oldEnd, text.slice(start, nextEnd));
}

export function groupDraftAudience(
  draft: TeamGroupDraft,
  eligibleMemberIds: string[],
  defaults: TeamGroupReplyDefaults,
): TeamGroupAudience {
  const memberIds = new Set<string>();
  for (const { target } of draft.mentions) {
    if (target.kind === 'everyone')
      return { kind: 'everyone', expectedMemberIds: eligibleMemberIds };
    memberIds.add(target.id);
  }
  if (memberIds.size) return { kind: 'members', memberIds: [...memberIds] };
  if (draft.quote && draft.quoteDelivery === 'silent') return { kind: 'none' };
  if (draft.quoteDelivery === 'member' && draft.quote?.member)
    return { kind: 'members', memberIds: [draft.quote.member.id] };
  return {
    kind: 'default',
    expectedRevision: defaults.replyModeRevision,
    expectedMemberIds: teamGroupDefaultMemberIds(defaults.replyMode, eligibleMemberIds),
  };
}
