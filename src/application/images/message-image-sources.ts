import type { ChatMessage } from '../../shared/contracts/chat.ts';
import { MESSAGE_IMAGE_SOURCE_LIMIT } from '../../shared/contracts/local-images.ts';
import { isTeamDirectSession } from '../../shared/contracts/team-direct.ts';
import { isTeamGroupSessionId } from '../../shared/contracts/team-group-session.ts';
import { localImageSources } from '../../shared/local-image-reference.ts';

/** Capture, preview, and annotation use the same persisted source order and budget. */
export function messageImageSources({ role, sessionId, parts }: ChatMessage): string[] {
  const includeOutputViews =
    role === 'assistant' && !isTeamDirectSession(sessionId) && !isTeamGroupSessionId(sessionId);
  const sources = new Set<string>();
  for (const part of parts) {
    if (part.kind !== 'text') continue;
    for (const source of localImageSources(part.text, includeOutputViews)) {
      sources.add(source);
      if (sources.size === MESSAGE_IMAGE_SOURCE_LIMIT) return [...sources];
    }
  }
  return [...sources];
}
