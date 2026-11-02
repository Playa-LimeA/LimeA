// 仅兼容合并前已发布的 Chat 分支：0035 后直接接 0040–0042。
// Learn 的 0036–0039 原文与摘要仍被冻结；其他缺号或未来历史不在例外内。
const LEARN_BRANCH_MIGRATIONS = new Set([
  '0036_pop_quiz',
  '0037_learn_mode',
  '0038_pop_quiz_grading',
  '0039_pop_quiz_continue',
]);
const CHAT_BRANCH_TIPS = new Set([
  '0040_unbounded_model_steps',
  '0041_plugin_tools',
  '0042_message_images',
]);

export function migrationHistoryCandidates<T extends { id: string }>(
  migrations: readonly T[],
  lastApplied: string | undefined,
): readonly (readonly T[])[] {
  return lastApplied && CHAT_BRANCH_TIPS.has(lastApplied)
    ? [migrations, migrations.filter((entry) => !LEARN_BRANCH_MIGRATIONS.has(entry.id))]
    : [migrations];
}
