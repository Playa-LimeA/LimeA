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
  // 记忆分支与分支对话／侧聊分支并行使用 0081。只接受两条精确历史，
  // 保留已执行标识与摘要，在正常升级事务中补齐另一分支，不能放开任意缺号。
  const parallelMemoryMigrations = [
    [
      '0081_conversation_branches',
      '439c18263d2e3d7ede76d6b230e8b7c47e31b76da490d97ac1ec3586357a8d33',
    ],
    ['0081_memory', '4fa4b98c7682173747d8244fd00455c55baf094bb0cf48b5ef42690a7241ba3f'],
    ['0082_side_chats', '2fd0ebbf4834e6ececbd817b75d6726ea39e2d2c812f8340c2327479f269e932'],
  ] as const;
  if (
    parallelMemoryMigrations.every(([id, checksum]) =>
      migrations.some((entry) => entry.id === id && entry.checksum === checksum),
    )
  ) {
    if (lastApplied === '0081_memory')
      candidates.push(
        migrations.filter(
          (entry) => !['0081_conversation_branches', '0082_side_chats'].includes(entry.id),
        ),
      );
    if (lastApplied === '0082_side_chats')
      candidates.push(migrations.filter((entry) => entry.id !== '0081_memory'));
  }
  // 首版朋友圈直接从 0088 升至 0090。附件分支本身是完整清单的前缀。
  if (
    lastApplied === '0090_moments' &&
    migrations.some(
      (entry) =>
        entry.id === '0089_message_attachments' &&
        entry.checksum === '6dde962d78279abd27d5e86840c36a6ac65155214195029a1551c38068711c02',
    ) &&
    migrations.some(
      (entry) =>
        entry.id === '0090_moments' &&
        entry.checksum === '6b3e4ce11e4c3f7c37eeadc02cd3830c8e2397bac43aeccce2b269d7b051ed5f',
    )
  )
    candidates.push(migrations.filter((entry) => entry.id !== '0089_message_attachments'));

  // Todoist 与记忆工具从 0099 并行开发。仅接受已核实的独立分支账本。
  const todoistId = '0100_todoist_connections';
  const teamMigrations = [
    [
      '0100_conversation_memory_tools',
      '7eadf863591484460fe1d0967be7e9f1806859d6b9cce9ae20a3a021b419efe2',
    ],
    ['0101_team_member_list', '071b6f961777b86966b0c4bbd984d3636acc726cdf050d7ca026e16c9d70d847'],
    [
      '0102_team_character_skills',
      '0554f8abdc5b9d1416192482304147e58b13394513b95d874be68ada1feab1d8',
    ],
  ] as const;
  const parallel0100 = [
    [todoistId, '37bf01978511cb52bd7118d33b67b1c3eff36e5d813c9fa9e0f0147cb96b0713'],
    ...teamMigrations,
  ] as const;
  if (
    parallel0100.every(([id, checksum]) =>
      migrations.some((entry) => entry.id === id && entry.checksum === checksum),
    )
  ) {
    if (lastApplied === todoistId)
      candidates.push(
        migrations.filter((entry) => !teamMigrations.some(([id]) => id === entry.id)),
      );
    if (lastApplied === '0101_team_member_list' || lastApplied === '0102_team_character_skills')
      candidates.push(migrations.filter((entry) => entry.id !== todoistId));
  }

  // MiMo 参考音频与外部编程智能体工作流从 0118 并行开发。仅接受已核实的独立分支账本。
  const speechReferenceId = '0119_speech_reference_audio';
  const externalWorkMigrations = [
    ['0119_external_work_runs', 'ccf0fd2690bfa71c121d8b1094f96017b529a15378769a185615dd8d6bca2876'],
    [
      '0120_external_work_activity',
      '80f5f325e974e82532bb1fb5eec7b1d017ecd6873598605106f1b5afb15a01f7',
    ],
    [
      '0121_external_work_host_boot',
      '778319684e5e82570d16feb81fdb8532051c93004122c018877234dc7f6cc1a8',
    ],
  ] as const;
  const parallel0119 = [
    [speechReferenceId, '01845faaa6f87ad2207191aff6366d22bfa70f8aa3c3c4de904d2d360ce34801'],
    ...externalWorkMigrations,
  ] as const;
  if (
    parallel0119.every(([id, checksum]) =>
      migrations.some((entry) => entry.id === id && entry.checksum === checksum),
    )
  ) {
    if (lastApplied === speechReferenceId)
      candidates.push(
        migrations.filter((entry) => !externalWorkMigrations.some(([id]) => id === entry.id)),
      );
    if (
      lastApplied === '0120_external_work_activity' ||
      lastApplied === '0121_external_work_host_boot'
    )
      candidates.push(migrations.filter((entry) => entry.id !== speechReferenceId));
  }
  return candidates;
}
