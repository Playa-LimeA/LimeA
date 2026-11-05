import type { CommandRuntimeSnapshot } from '../../../../shared/contracts/command-runtime.ts';
export type CommandTaskPage = Pick<
  CommandRuntimeSnapshot,
  'records' | 'deliveredExecutionIds' | 'failedRunExecutionIds'
>;

/** Preserve the browsed range, but let fresh records replace stale facts and flags. */
export function mergeCommandTaskPages(
  previous: CommandTaskPage | null,
  incoming: CommandTaskPage,
): CommandTaskPage {
  const ids = new Set(incoming.records.map((r) => r.executionId));
  const mergeFlags = (key: 'deliveredExecutionIds' | 'failedRunExecutionIds') => [
    ...new Set([...incoming[key], ...(previous?.[key] ?? []).filter((id) => !ids.has(id))]),
  ];
  return {
    records: [
      ...incoming.records,
      ...(previous?.records ?? []).filter((r) => !ids.has(r.executionId)),
    ],
    deliveredExecutionIds: mergeFlags('deliveredExecutionIds'),
    failedRunExecutionIds: mergeFlags('failedRunExecutionIds'),
  };
}
