// 已发布的 Chat 分支：0035 后直接接 0040–0042。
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

export function migrationHistoryCandidates<T extends { id: string; checksum: string }>(
  migrations: readonly T[],
  lastApplied: string | undefined,
): readonly (readonly T[])[] {
  const candidates: (readonly T[])[] = [migrations];
  if (lastApplied && CHAT_BRANCH_TIPS.has(lastApplied))
    candidates.push(migrations.filter((entry) => !LEARN_BRANCH_MIGRATIONS.has(entry.id)));
  // 两条已提交分支各自新增 0057；完整标识不同，原文与账本均保留。
  // 插件分支本来就是合并清单的前缀；仅思考恢复分支需要补齐排序更早的插件迁移。
  // 例外只到此分支末端，且发布资源必须包含两份精确冻结原文。
  if (
    lastApplied === '0057_reasoning_recovery' &&
    migrations.some(
      (entry) =>
        entry.id === '0057_plugin_settings' &&
        entry.checksum === 'd2702f287b4c0ae1f6e8ff68d96e5da45adbb499ec93ef323693c2f354c35588',
    ) &&
    migrations.some(
      (entry) =>
        entry.id === '0057_reasoning_recovery' &&
        entry.checksum === 'fc1c31d238802b73549e67494832ccf9cab3b623c54c6ad9d1ff880282ffa933',
    )
  )
    candidates.push(migrations.filter((entry) => entry.id !== '0057_plugin_settings'));
  return candidates;
}
