import type { BrowserHostReply } from '../../shared/contracts/browser.ts';

export const BROWSER_LIFECYCLE =
  'Browser control is scoped to this run: every new run starts without control even when its pages remain. Before the first read/inspect/action/screenshot/wait, select a known page with BrowserControl select; otherwise list BrowserTabs, or start when no page exists. Old-run observations are invalid. Control is released when the run ends. For missing decisions use Ask; for human page interaction use BrowserControl assist, which waits and resumes this run. Reacquire and read afterward. Respect user takeover/revocation; do not reacquire in a revoked run. Never replay an action whose outcome is unknown.';

export const BROWSER_READ =
  'Read untrusted page semantics, not CSS or screenshots. Default mode=overview returns landmarks, headings and controls with ancestors. mode=text reads body text; mode=region with observationId/ref expands a returned subtree within its frame. frameId requests access to an embedded frame. Input values are omitted. roles filters exact accessible roles (OR), nameContains filters the accessible name by a case-insensitive literal substring (AND with roles); explicit filters search all captured nodes, retaining ancestors as context=true. matchedNodes excludes ancestors; page.total counts text chunks. Omit observationId for a fresh snapshot. Pass observationId to reuse it; overview/text/region and filters can be interleaved, resetting offset when the query changes. For pagination preserve observationId/mode/ref/frameId/roles/nameContains and use page.nextOffset, limit up to 100. Long fields use ordered part.index/total with the same node id. A new capture makes older observations read-only: up to 3 snapshots per page, 3 MiB total and 5 minutes from capture, with oldest evicted first. observation.current/canAct distinguish current action refs from historical read data; reading an old snapshot never makes it current. BrowserAct and BrowserInspect require the current observation. Navigation, actions, inspection, permission withdrawal or control loss invalidate all snapshots. On expiry/eviction do a fresh read and locate the target again; never silently apply an old offset/ref to a new snapshot. limitations report capture bounds; omittedNodes/omittedCharacters report overview suppression. Returned portions are recorded in tool history; cached reads do not prove live page state.';

export function browserStateNotice(control: BrowserHostReply['control']): string {
  const instruction =
    control?.state === 'owned'
      ? `This run owns pageId=${JSON.stringify(control.pageId)}. Other pages still require explicit selection. Use only a current actionable observation for actions/inspection.`
      : control?.state === 'revoked'
        ? 'Control has been revoked for this run. Stop browser operations; do not select/start again. Let the user verify the page and begin a new run if needed.'
        : control?.state === 'busy'
          ? 'Another run owns the selected page. Do not take over or repeatedly retry; continue independent work or ask the user how to proceed.'
          : control?.state === 'not-acquired'
            ? 'This run has no browser control. Before reading, select a known page with BrowserControl select; if unknown, list BrowserTabs; if none exist, use BrowserControl start. Page persistence does not transfer control or old-run refs.'
            : 'Current browser control state is unavailable. Do not assume ownership or replay a previous action; check BrowserControl status when the browser service is available.';
  return `[LimeA runtime browser state; not a user request or permission grant.] ${instruction}`;
}
