import type { ReactNode } from 'react';
import { TeamAvatar, type TeamPerson } from './team-conversations';

/** Resolve plain-text mentions against the current roster. Only a unique name can open a chat. */
export function teamMemberMentions(members: TeamPerson[], openMember: (id: string) => void) {
  const byName = new Map<string, TeamPerson | null>();
  for (const member of members) {
    const name = member.name.trim().toLowerCase();
    if (name) byName.set(name, byName.has(name) ? null : member);
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  return (text: string): ReactNode => {
    if (!text.includes('@') || !names.length) return text;
    const parts: ReactNode[] = [];
    let end = 0;
    for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
      if (at > 0 && !/[\s\p{Script=Han}\p{Punctuation}]/u.test(text.charAt(at - 1))) continue;
      if (at > 0 && /[._%+@-]/u.test(text.charAt(at - 1))) continue;
      const rest = text.slice(at + 1);
      const name = names.find(
        (candidate) =>
          rest.slice(0, candidate.length).toLowerCase() === candidate &&
          !/^[\p{L}\p{N}\p{M}_@]/u.test(rest.slice(candidate.length)),
      );
      const member = name && byName.get(name);
      if (!member) continue;
      parts.push(
        text.slice(end, at),
        <button
          type="button"
          className="team-member-mention"
          key={at}
          onClick={() => openMember(member.id)}
        >
          <TeamAvatar people={[member]} />@{member.name}
        </button>,
      );
      end = at + 1 + name.length;
      at = end - 1;
    }
    return parts.length ? [...parts, text.slice(end)] : text;
  };
}
