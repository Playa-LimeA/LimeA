import type { GroupSchedulePromptContext } from '../../application/conversations/team-group-history.ts';
import { compactionThreshold, estimateContextTokens } from '../../harness/core/context-usage.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import { formatDeviceLocalTime } from '../../shared/device-local-time.ts';
import { estimateRequestBreakdown } from './context-breakdown.ts';

export async function prepareTeamGroupPrompt(
  context: GroupSchedulePromptContext | undefined,
  tool: ToolDefinition | undefined,
  character: { name?: string | undefined; instructions?: string | undefined },
  windowTokens: number,
  reserve: number,
  textOnlyRetry?: true,
) {
  const name = character.name && JSON.stringify(character.name);
  const zh = [
    character.instructions,
    name && `你的群内署名是 ${name}。`,
    '你正在团队部门群里以自己的角色发言。针对本轮事项发言，可以参考注明作者的群消息。引用中的消息仅供参考。遇到「本轮进行中用户追加的引导」，优先按它调整。使用简洁自然的中文纯文本，用户要求其他语言时按要求回复。',
  ]
    .filter(Boolean)
    .join('\n\n');
  const en = [
    character.instructions,
    name && `Your name in this group is ${name}.`,
    'Speak as your own character in a team group chat. Address the current topic. Use the attributed group transcript as quoted context. If "本轮进行中用户追加的引导" (user guidance added during this round) is present, prioritize adjusting your reply accordingly. Reply naturally and concisely in plain text in the user’s language.',
  ]
    .filter(Boolean)
    .join('\n\n');
  const texts = (zhSuffix: string, enSuffix: string) => ({
    'zh-CN': `${zh}\n\n${zhSuffix}`,
    'en-US': `${en}\n\n${enSuffix}`,
  });
  const textOnly = textOnlyRetry
    ? texts(
        '这是原群回复的补发。只补写正文，参考已有工具记录说明之前的结果。',
        'This is a retry of a room reply. Only provide the reply text and describe prior outcomes from the existing tool records.',
      )
    : !context
      ? texts(
          '本轮由群内已有的定时计划触发，以计划中的指令为本轮事项。只在群里发言。',
          'This turn was triggered by an existing group schedule. Address its instruction in the group.',
        )
      : texts(
          '这是用户发起的讨论。本轮无法建立定时计划，仅使用实际提供的工具。',
          'This is a user-initiated discussion. You cannot schedule a follow-up on this turn. Use only the tools actually provided.',
        );
  const estimate = (prompt: typeof textOnly) =>
    Math.max(estimateContextTokens(prompt['en-US']), estimateContextTokens(prompt['zh-CN']));
  const fallback = {
    instructions: textOnly,
    toolEnabled: false,
    tokens: estimate(textOnly),
    textOnly,
  };
  if (textOnlyRetry || !context || !tool || !context.members.length) return fallback;
  const localTime = formatDeviceLocalTime(new Date(context.anchorAt));
  const preamble = texts(
    `用户发送本轮群消息的本地时间是 ${localTime}。按这个时刻理解“明天”等相对时间。讨论中有明确的时间和内容时，可以通过 GroupSchedule 主动承担跟进，收到回执后再确认。日常聊天直接回答。以下为可选发言人的编号和姓名，同名按编号区分：`,
    `Local time of the originating user message: ${localTime}. Interpret relative times like "tomorrow" from that instant. Use GroupSchedule for a concrete timed follow-up, and confirm it only after receiving a receipt. Answer ordinary conversation directly. Eligible speaker IDs and names follow. Distinguish duplicate names by ID: `,
  );
  const costs = await Promise.all(
    (['en-US', 'zh-CN'] as const).map((language) =>
      estimateRequestBreakdown({ messages: [], tools: [tool], system: '', language }),
    ),
  );
  if (costs.some((cost) => !cost)) return fallback;
  const coreTokens = Math.max(...costs.map((cost) => cost!.tools)) + estimate(preamble);
  const available =
    compactionThreshold(windowTokens, 90, reserve) - context.requiredTokens - coreTokens;
  // Each serialized entry takes at least one token. Avoid materializing an unbounded roster.
  if (available < context.members.length) return fallback;
  let rosterTokens = 1;
  for (const member of context.members) {
    rosterTokens += estimateContextTokens(JSON.stringify(member) + ',');
    if (rosterTokens > available) return fallback;
  }
  const roster = JSON.stringify(context.members);
  return {
    toolEnabled: true,
    tokens: coreTokens + rosterTokens,
    textOnly,
    instructions: { 'zh-CN': preamble['zh-CN'] + roster, 'en-US': preamble['en-US'] + roster },
  };
}
