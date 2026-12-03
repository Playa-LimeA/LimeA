import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import type { ModelDriverVariant } from '../../application/conversations/chat-service.ts';
import { createModelDriver } from '../bootstrap/model-driver.ts';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import type { ModelApiProtocol } from '../../shared/contracts/chat.ts';
import type { CharacterPromptSections } from '../../shared/contracts/characters.ts';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';
import { loadSystemPrompts } from '../../infrastructure/filesystem/system-prompts.ts';
import { ACTIVE_CONVERSATION_MODES } from '../../shared/conversation-modes.ts';
import { createGroupScheduleTool } from '../../harness/tools/builtin/automation-tool.ts';
import { GMAIL_PLUGIN_ID } from '../../shared/contracts/connections.ts';
import { pluginToolName } from '../../harness/ports/plugin-tool-name.ts';
import { formatDeviceLocalTime } from '../../shared/device-local-time.ts';

interface WireMessage {
  role: string;
  content: string | { text?: string }[];
}
interface WireRequest {
  tools?: { function: { name: string } }[];
  instructions?: string;
  system?: { text?: string }[];
  messages?: WireMessage[];
  input?: WireMessage[];
}

test('群回复仅向用户发起的运行开放建计划，并提供稳定的本群发言人编号', async () => {
  const members = [
    { id: 'alpha', name: '小青' },
    { id: 'beta', name: '小青' },
  ];
  const offering = getOfferingsOfProvider('deepseek').find(
    (entry) => entry.apiModelId === 'deepseek-v4-pro',
  )!;
  const tool = createGroupScheduleTool(async () => {
    throw new Error('unused');
  });
  const anchorAt = new Date(2024, 2, 7, 23, 59, 58).getTime();
  for (const scenario of [
    'automatic',
    'eligible',
    'crowded',
    'large-input',
    'unsupported',
  ] as const) {
    const userInitiated = scenario !== 'automatic';
    const expectedTool = scenario === 'eligible';
    const candidates =
      scenario === 'crowded'
        ? Array.from({ length: 5000 }, (_, i) => ({ id: `member-${i}`, name: '同名' }))
        : members;
    const requests: WireRequest[] = [];
    const driver = await createModelDriver(
      {
        offeringId: offering.id,
        apiKey: 'test',
        protocol: 'chat-completions',
        contextWindow: 8192,
        ...(scenario === 'unsupported' ? { userDisabled: ['tools.calling' as const] } : {}),
      },
      undefined,
      {
        ...(userInitiated
          ? {
              groupScheduleContext: {
                members: candidates,
                anchorAt,
                requiredTokens: scenario === 'large-input' ? 6500 : 20,
              },
              groupScheduleTool: tool,
            }
          : {}),
        fetch: async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)));
          return new Response(protocolStream('chat-completions'), {
            headers: { 'content-type': 'text/event-stream' },
          });
        },
      },
      DEFAULT_USER_PROFILE,
      undefined,
      undefined,
      undefined,
      undefined,
      'chat',
      'team-group',
    );
    assert.equal(driver.toolsSupported, expectedTool);
    for await (const event of driver.stream({
      messages: [{ role: 'user', content: '提醒大家发进展' }],
      signal: new AbortController().signal,
      tools: [tool, { ...tool, name: 'Read' }, { ...tool, name: 'Automation' }],
    }))
      assert.notEqual(event.type, 'error');
    const request = requests[0]!;
    assert.deepEqual(
      (request.tools ?? []).map((t) => t.function.name),
      expectedTool ? ['GroupSchedule'] : [],
    );
    const instructions = systemText(request);
    assert.equal(instructions.includes(JSON.stringify(members)), expectedTool);
    assert.equal(instructions.includes(formatDeviceLocalTime(new Date(anchorAt))), expectedTool);
    assert.equal(
      /已有的定时计划触发|triggered by an existing group schedule/.test(instructions),
      !userInitiated,
    );
    if (scenario === 'crowded') assert.doesNotMatch(instructions, /member-4999/);
  }
});

test('群驱动只序列化获准插件，预算不足时仍保留计划，单槽补发只生成正文', async () => {
  const offering = getOfferingsOfProvider('deepseek').find(
    (entry) => entry.apiModelId === 'deepseek-v4-pro',
  )!;
  const schedule = createGroupScheduleTool(async () => {
    throw new Error('unused');
  });
  const sendName = pluginToolName(GMAIL_PLUGIN_ID, 'send_message');
  const unrelated = { ...schedule, name: pluginToolName('example.other', 'read_file') };
  for (const scenario of ['ordinary', 'too-large', 'preserve-schedule', 'retry'] as const) {
    const send = {
      ...schedule,
      name: sendName,
      description: scenario === 'too-large' ? '参数'.repeat(10000) : 'Send mail',
    };
    const requests: WireRequest[] = [];
    const driver = await createModelDriver(
      {
        offeringId: offering.id,
        apiKey: 'test',
        protocol: 'chat-completions',
        contextWindow: 8192,
      },
      undefined,
      {
        groupScheduleContext: {
          members: [{ id: 'a', name: 'A' }],
          anchorAt: 0,
          requiredTokens: scenario === 'preserve-schedule' ? 5500 : 20,
        },
        groupScheduleTool: schedule,
        groupPluginTools: [send],
        ...(scenario === 'retry' ? { groupTextOnlyRetry: true } : {}),
        fetch: async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)));
          return new Response(protocolStream('chat-completions'), {
            headers: { 'content-type': 'text/event-stream' },
          });
        },
      },
      DEFAULT_USER_PROFILE,
      undefined,
      undefined,
      undefined,
      undefined,
      'chat',
      'team-group',
    );
    for await (const event of driver.stream({
      messages: [{ role: 'user', content: '请跟进一下' }],
      signal: new AbortController().signal,
      tools: [schedule, send, unrelated],
    }))
      assert.notEqual(event.type, 'error');
    assert.deepEqual(
      (requests[0]?.tools ?? []).map((entry) => entry.function.name),
      scenario === 'retry'
        ? []
        : scenario === 'too-large' || scenario === 'preserve-schedule'
          ? ['GroupSchedule']
          : ['GroupSchedule', sendName],
    );
    if (scenario === 'retry')
      assert.match(systemText(requests[0]!), /原群回复的补发|retry of a room reply/);
  }
});

function systemText(body: WireRequest): string {
  if (typeof body['instructions'] === 'string') return body['instructions'];
  if (Array.isArray(body['system'])) return body['system'].map((part) => part.text ?? '').join('');
  return (body['messages'] ?? body['input'] ?? [])
    .filter((message) => ['system', 'developer'].includes(message.role))
    .map((message) =>
      typeof message.content === 'string'
        ? message.content
        : message.content.map((part) => part.text ?? '').join(''),
    )
    .join('\n\n');
}

test('助理职责按回复语言进入主动私聊的模型请求，并保留角色语气', async () => {
  const protocol = 'chat-completions';
  const offering = getOfferingsOfProvider('deepseek').find(
    (record) => record.apiModelId === 'deepseek-v4-pro',
  );
  assert.ok(offering);
  const saved = {
    offeringId: offering.id,
    apiKey: 'team-assistant-test-only',
    protocol,
    baseURL: 'http://127.0.0.1:8199/custom',
    settings: { maxOutputTokens: 128 },
  } as const;
  const voice = '好呀，一起看看。';
  const request = async (
    variant: ModelDriverVariant,
    teamAssistant: boolean,
    replyLanguage: 'zh-CN' | 'en-US' = 'zh-CN',
  ) => {
    const requests: WireRequest[] = [];
    const driver = await createModelDriver(
      saved,
      undefined,
      {
        teamAssistant,
        fetch: async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)));
          return new Response(protocolStream(protocol), {
            headers: { 'content-type': 'text/event-stream' },
          });
        },
      },
      { ...DEFAULT_USER_PROFILE, replyLanguage },
      undefined,
      undefined,
      { name: '小柠', voiceExamples: voice },
      undefined,
      'chat',
      variant,
    );
    const events = await Array.fromAsync(
      driver.stream({
        messages: [{ role: 'user', content: replyLanguage === 'zh-CN' ? '你好' : 'Hello' }],
        signal: new AbortController().signal,
      }),
    );
    assert.equal(events.at(-1)?.type, 'finish');
    assert.equal(requests.length, 1);
    return systemText(requests[0]!);
  };

  for (const [language, duties, otherLanguage] of [
    ['zh-CN', /在交办范围内/, /Within the assignment/],
    ['en-US', /Within the assignment/, /在交办范围内/],
  ] as const) {
    const instructions = await request('team-direct', true, language);
    assert.match(instructions, duties);
    assert.doesNotMatch(instructions, otherLanguage);
    assert.ok(instructions.includes(voice));
  }

  const duties = /在交办范围内|Within the assignment/;
  assert.doesNotMatch(await request('team-direct', false), duties);
  for (const variant of [
    'team-notice',
    'team-consult',
    'team-reply',
    'team-schedule',
    'team-work-question',
    'team-work-result',
    'team-dispatched-work',
  ] as const) {
    assert.doesNotMatch(await request(variant, true), duties, variant);
  }
});

for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
  test(protocol + ' 基础输出规则按回复语言加载，常驻提示不包含卡片规范', async () => {
    const offering = getOfferingsOfProvider('deepseek').find(
      (record) => record.apiModelId === 'deepseek-v4-pro',
    );
    assert.ok(offering);
    const prompts = await loadSystemPrompts(resolve('.'));
    for (const mode of ACTIVE_CONVERSATION_MODES) {
      for (const language of ['zh-CN', 'en-US'] as const) {
        const requests: WireRequest[] = [];
        const driver = await createModelDriver(
          {
            offeringId: offering.id,
            apiKey: 'output-prompt-test-only',
            protocol,
            baseURL: 'http://127.0.0.1:8199/custom',
            settings: { maxOutputTokens: 128 },
          },
          undefined,
          {
            systemPrompts: prompts,
            fetch: async (_url, init) => {
              requests.push(JSON.parse(String(init?.body)));
              return new Response(protocolStream(protocol), {
                headers: { 'content-type': 'text/event-stream' },
              });
            },
          },
          { ...DEFAULT_USER_PROFILE, replyLanguage: language },
          undefined,
          undefined,
          { soul: '保留角色语气。' },
          undefined,
          mode,
        );
        const output = language === 'zh-CN' ? prompts.output.zh : prompts.output.en;
        const otherOutput = language === 'zh-CN' ? prompts.output.en : prompts.output.zh;
        const system = language === 'zh-CN' ? prompts.zh : prompts.en;
        for (const kind of ['normal', 'summary', 'private'] as const) {
          const contextSummary = kind === 'summary';
          const excluded = kind !== 'normal';
          const events = [];
          for await (const event of driver.stream({
            messages: [{ role: 'user', content: language === 'zh-CN' ? '你好' : 'Hello' }],
            signal: new AbortController().signal,
            ...(contextSummary ? { contextSummary: true } : {}),
            ...(kind === 'private' ? { privateTask: { inheritCharacter: false } } : {}),
          }))
            events.push(event);
          assert.equal(events.at(-1)?.type, 'finish');
          const instructions = systemText(requests.at(-1)!);
          assert.equal(instructions.split(output).length - 1, excluded ? 0 : 1);
          assert.equal(instructions.includes(otherOutput), false);
          assert.equal(instructions.includes(system), !excluded && mode === 'work');
          assert.equal(instructions.includes('保留角色语气。'), !excluded);
          assert.doesNotMatch(
            instructions,
            /limea-view|raw\.githubusercontent\.com|输出示例与首版范围/,
          );
        }
      }
    }
  });

  test(protocol + ' 角色层固定在动态信息之前，同一驱动快照不变，空角色与原请求一致', async () => {
    const offering = getOfferingsOfProvider('deepseek').find(
      (record) => record.apiModelId === 'deepseek-v4-pro',
    );
    assert.ok(offering);
    const requests: WireRequest[] = [];
    const create = (
      prompts?: CharacterPromptSections & {
        fixedPrompts?: string[];
        worldbook?: Array<{ id: string; name: string; content: string }>;
      },
    ) =>
      createModelDriver(
        {
          offeringId: offering.id,
          apiKey: 'character-test-only',
          protocol: protocol as ModelApiProtocol,
          baseURL: 'http://127.0.0.1:8199/custom',
          settings: { maxOutputTokens: 128 },
        },
        undefined,
        {
          fetch: async (_url, init) => {
            requests.push(JSON.parse(String(init?.body)));
            return new Response(protocolStream(protocol), {
              headers: { 'content-type': 'text/event-stream' },
            });
          },
          systemPrompts: {
            zh: '中文系统指令。',
            en: 'English system instruction.',
            output: { zh: '中文输出规则。', en: 'English output rules.' },
          },
        },
        { ...DEFAULT_USER_PROFILE, replyLanguage: 'auto' },
        undefined,
        undefined,
        prompts,
      );
    async function call(driver: Awaited<ReturnType<typeof create>>, text = '你好') {
      const events = [];
      for await (const event of driver.stream({
        messages: [{ role: 'user', content: text }],
        signal: new AbortController().signal,
      }))
        events.push(event);
      assert.equal(
        events.some((event) => event.type === 'error'),
        false,
      );
      assert.equal(events.at(-1)?.type, 'finish');
      return systemText(requests.at(-1)!);
    }
    const original = await call(await create());
    assert.equal(await call(await create({})), original);
    const prompts = { soul: '你是小柠。', voiceExamples: '好呀，一起看看。' };
    const driver = await create(prompts);
    prompts.soul = '外部修改不应进入当前运行';
    const first = await call(driver);
    const second = await call(driver, 'Hello');
    const stablePrefix =
      '【角色基础人设】\n你是小柠。\n\n【角色台词示例】\n好呀，一起看看。\n台词示例仅用于表达风格参考，不要求照抄，也不改变事实和工具规则。\n\n';
    assert.ok(first.startsWith(stablePrefix));
    assert.ok(second.startsWith(stablePrefix));
    assert.equal(first.slice(stablePrefix.length), original);
    assert.equal(first.includes('外部修改'), false);
    assert.match(second.slice(stablePrefix.length), /^Host operating system: /);
    assert.match(original, /中文系统指令。/);
    const fixed = {
      fixedPrompts: ['第一份固定提示', '第二份固定提示'],
      worldbook: [{ id: 'a', name: '世界', content: '已激活背景' }],
    };
    const fixedDriver = await create(fixed);
    fixed.fixedPrompts[0] = '修改后不应影响运行';
    const fixedText = await call(fixedDriver);
    assert.ok(
      fixedText.startsWith(
        '【角色固定提示词】\n第一份固定提示\n\n第二份固定提示\n\n【当前会话世界书】\n## 世界\n已激活背景',
      ),
    );
    assert.doesNotMatch(fixedText, /修改后不应影响运行/);
    for (const inheritCharacter of [false, true]) {
      for await (const event of driver.stream({
        messages: [{ role: 'user', content: '私有任务，不继承任何聊天历史' }],
        signal: new AbortController().signal,
        privateTask: { inheritCharacter },
      }))
        assert.notEqual(event.type, 'error');
      const privateSystem = systemText(requests.at(-1)!);
      if (inheritCharacter) assert.match(privateSystem, /你是小柠/);
      else assert.equal(privateSystem, '');
      assert.doesNotMatch(
        privateSystem,
        /中文系统指令|中文输出规则|English output rules|宿主操作系统|Host operating system/,
      );
    }
  });
}
