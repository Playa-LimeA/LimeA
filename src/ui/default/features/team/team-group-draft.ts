import type { TeamGroupAudience } from '../../../../shared/contracts/team-group.ts';

export type GroupTarget = { kind: 'member'; id: string } | { kind: 'everyone' };

type MentionSpan = { start: number; end: number; target: GroupTarget };

export interface GroupQuote {
  id: string;
  text: string;
  member?: { id: string; name: string };
}

export interface TeamGroupDraft {
  revision: number;
  inputVersion: number;
  text: string;
  mentions: readonly MentionSpan[];
  quote: GroupQuote | null;
  notifyQuotedMember: boolean;
}

export const emptyTeamGroupDraft: TeamGroupDraft = {
  revision: 0,
  inputVersion: 0,
  text: '',
  mentions: [],
  quote: null,
  notifyQuotedMember: false,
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
): TeamGroupAudience {
  const memberIds = new Set<string>();
  for (const { target } of draft.mentions) {
    if (target.kind === 'everyone')
      return { kind: 'everyone', expectedMemberIds: eligibleMemberIds };
    memberIds.add(target.id);
  }
  if (!memberIds.size && draft.notifyQuotedMember && draft.quote?.member)
    memberIds.add(draft.quote.member.id);
  return memberIds.size ? { kind: 'members', memberIds: [...memberIds] } : { kind: 'none' };
}
