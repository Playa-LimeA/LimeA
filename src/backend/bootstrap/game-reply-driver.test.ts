import { searchWorldName, readSiteName } from '../../shared/games/limea-world/chat-web.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { z } from 'zod';
import { createReplySession } from '../../application/games/kernel/reply-tools.ts';
import {
  decisionReply,
  prompt,
  proposalReply,
  responseFor,
  revisionReply,
} from '../../application/games/limea-world/agents.ts';
import { decisionTarget } from '../../application/games/limea-world/proposal-decision.ts';
import { revisionTarget } from '../../application/games/limea-world/proposal-revision.ts';
import { initial, plan } from '../../application/games/limea-world/rules.ts';
import { createPrivateModel } from '../../harness/core/private-model.ts';
import {
  judgementRequest,
  parseJudgements,
  type JudgementBatch,
} from '../../application/games/limea-world/judgements.ts';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import { chatReplyLimit, chatReplySchema } from '../../shared/games/limea-world/chat-reply.ts';
import { inviteReplyName } from '../../shared/games/limea-world/chat-invite.ts';
import {
  checkWorkloadName,
  listColleaguesName,
  replyMessageName,
  sendMessageName,
} from '../../shared/games/limea-world/chat-mail.ts';
import { listAssetsName, publishPostName } from '../../shared/games/limea-world/chat-post.ts';
import {
  approveProposalName,
  rejectProposalName,
  reviseProposalName,
  submitProposalName,
  type ChatDecision,
} from '../../shared/games/limea-world/chat-proposal.ts';
import { callBudget } from '../../shared/games/limea-world/world.ts';
import { replyTableName } from '../../shared/games/reply-table.ts';
import { withGameReplyPreview } from './game-reply-preview.ts';
import { withGameReplyTools } from './game-reply-tools.ts';
import { createModelDriver } from './model-driver.ts';

const respond = 'plugin_0000000000000000_respond';
const note = '先做试点';
const proposal = {
  author: 'product',
  title: '跟拍日历',
  description: '排好拍摄日程',
  readme: '## 内部计划\n先招募十人。',
  cost: 3000,
  price: 19,
  channel: 'forum',
};
const table = { title: '预算', columns: ['项目', '金额'], rows: [['跟拍', '3000']] };

// 只替换供应商网络响应。工具声明、增量参数、回执都走实际协议适配和私有驱动。
function chatStream(deltas: unknown[], reason = 'stop') {
  function frame(delta: unknown, finish_reason: string | null = null) {
    return (
      'data: ' +
      JSON.stringify({
        id: 'local',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'local-test',
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      '\n\n'
    );
  }
  return new Response(
    deltas.map((delta) => frame(delta)).join('') + frame({}, reason) + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

function toolStream(name: string, args: unknown, id = 'call-' + name) {
  const text = JSON.stringify(args);
  const split = Math.max(1, text.indexOf('试点'));
  const first = {
    index: 0,
    id,
    type: 'function',
    function: { name, arguments: text.slice(0, split) },
  };
  const last = { index: 0, function: { arguments: text.slice(split) } };
  return chatStream(
    [{ role: 'assistant', tool_calls: [first] }, { tool_calls: [last] }],
    'tool_calls',
  );
}

async function captureDriver(reply: (step: number) => Response) {
  const offering = getOfferingsOfProvider('deepseek').find(
    (item) => item.apiModelId === 'deepseek-v4-pro',
  );
  assert.ok(offering);
  const requests: {
    tools: { function: { name: string; parameters: { properties: Record<string, unknown> } } }[];
    messages: unknown[];
    tool_choice?: unknown;
  }[] = [];
  const driver = await createModelDriver(
    {
      offeringId: offering.id,
      protocol: 'chat-completions',
      baseURL: 'http://127.0.0.1:8199/custom',
      apiKey: 'test-only-key',
      settings: { maxOutputTokens: 1024 },
    },
    undefined,
    {
      async fetch(_url, init) {
        assert.equal(typeof init?.body, 'string');
        requests.push(JSON.parse(String(init?.body)));
        return reply(requests.length);
      },
    },
    DEFAULT_USER_PROFILE,
  );
  const previews: string[] = [];
  return {
    requests,
    previews,
    observed: withGameReplyPreview(driver, (text) => previews.push(text)),
  };
}

function company() {
  return initial(
    '试点公司',
    [{ role: 'product', characterId: 'p', instruction: '', name: '产品策划', model: '测试' }],
    1,
  );
}

test('员工私聊、会议接收完整工具名、短名、旧格式和正常结束的短文本，同一请求只发一次', async () => {
  const legacy = {
    note,
    title: '简报',
    price: 29,
    cost: 3000,
    channel: 'forum',
    pick: 0,
    score: 50,
  };
  const state = company();
  const turn = plan(state, { kind: 'ask', role: 'meeting', text: '都在吗？' }, 'greeting', 0);
  for (const reply of [
    () => toolStream(respond, { note }),
    () => toolStream('respond', { note }),
    () => toolStream(respond, legacy),
    () =>
      chatStream([
        { role: 'assistant', reasoning_content: '内部推理' },
        { content: '先做' },
        { content: '试点' },
      ]),
    () => chatStream([{ role: 'assistant', content: JSON.stringify(legacy) }]),
    () =>
      chatStream([
        { role: 'assistant', content: '```json\n' + JSON.stringify({ note }) + '\n```' },
      ]),
  ]) {
    const { requests, observed } = await captureDriver(reply);
    const driver = withGameReplyTools(observed, { worldChat: true });
    const result = await createPrivateModel(driver, new AbortController().signal, 10000, {
      singleAttempt: true,
    }).request({
      inheritCharacter: true,
      prompt: prompt(state, turn, 'product'),
      outputSchema: z.toJSONSchema(chatReplySchema) as never,
    });
    assert.deepEqual(result.value, { note });
    assert.equal(requests.length, 1);
    assert.deepEqual(
      requests[0]!.tools.map((tool) => tool.function.name),
      [respond],
    );
    assert.deepEqual(Object.keys(requests[0]!.tools[0]!.function.parameters.properties), ['note']);
    assert.match(JSON.stringify(requests[0]!.messages), /plugin_0000000000000000_respond/);
  }
});

test('没有业务工具时仍拒绝多调用、越权、残缺输出、推理和非正常结束，不回退到伴随正文', async () => {
  const body = { role: 'assistant', content: JSON.stringify({ note }) };
  const tool = (name: string, index: number) => ({
    index,
    id: 'call' + index,
    type: 'function',
    function: { name, arguments: body.content },
  });
  for (const reply of [
    () => chatStream([{ ...body, tool_calls: [tool(respond, 0), tool(respond, 1)] }], 'tool_calls'),
    () => chatStream([{ ...body, tool_calls: [tool(approveProposalName, 0)] }], 'tool_calls'),
    () => toolStream('respond', { note, approval: { projectId: 1 } }),
    () => toolStream(respond, { note, post: { title: '发文' } }),
    () => chatStream([body], 'content_filter'),
    () => chatStream([body], 'tool_calls'),
    () => chatStream([{ content: '这还没说完' }], 'length'),
    () => chatStream([{ content: '{"note":"断了' }]),
    () => chatStream([{ content: '<think>内部推理</think>' }]),
    () => chatStream([{ content: '字'.repeat(chatReplyLimit + 1) }]),
  ]) {
    const { requests, observed } = await captureDriver(reply);
    const driver = withGameReplyTools(observed, { worldChat: true });
    await assert.rejects(
      createPrivateModel(driver, new AbortController().signal, 10000, {
        singleAttempt: true,
      }).request({
        inheritCharacter: true,
        prompt: '都在吗？',
        outputSchema: z.toJSONSchema(chatReplySchema) as never,
      }),
      /game-reply-invalid|private-model/,
    );
    assert.equal(requests.length, 1);
  }
});

test('只有实际调用已注册的提案工具才提交，动作回执只返回正文', async () => {
  for (const submit of [false, true]) {
    let accepted = 0;
    const { requests, observed } = await captureDriver(() =>
      submit ? toolStream(submitProposalName, { note, proposal }) : chatStream([{ content: note }]),
    );
    const driver = withGameReplyTools(observed, {
      worldChat: true,
      submitProposal(value) {
        accepted++;
        return proposalReply(value, 'product').reply;
      },
    });
    const result = await createPrivateModel(driver, new AbortController().signal, 10000, {
      singleAttempt: true,
    }).request({
      inheritCharacter: true,
      prompt: '请提交一份提案',
      outputSchema: z.toJSONSchema(chatReplySchema) as never,
    });
    assert.deepEqual(result.value, { note });
    assert.equal(accepted, submit ? 1 : 0);
    assert.equal(requests.length, 1);
  }
});

test('私有驱动支持直接发帖和先查一次素材再发帖，流式预览只显示给老板的回复', async () => {
  for (const lookup of [false, true]) {
    const post = { channel: 'video', title: '蓝鲸', text: '今天聊聊蓝鲸。', assetId: 'deepseek' };
    const assets = 'deepseek · 蓝色长发，鲸尾发饰';
    const query = { query: '鲸', kind: 'image' };
    const { requests, previews, observed } = await captureDriver((step) =>
      lookup && step === 1
        ? toolStream(listAssetsName, query)
        : toolStream(publishPostName, { post, note }),
    );
    const accepted: unknown[] = [];
    const wrapped = withGameReplyTools(observed, {
      ...(lookup
        ? {
            async listAssets(input) {
              assert.deepEqual(input, query);
              assert.deepEqual(previews, []);
              return assets;
            },
          }
        : {}),
      publishPost(input) {
        accepted.push(input.post);
        return { note: input.note };
      },
    });
    const result = await createPrivateModel(wrapped, new AbortController().signal).request({
      inheritCharacter: true,
      prompt: '在视频站发布一条关于蓝鲸的动态。',
      outputSchema: z.toJSONSchema(z.strictObject({ note: z.string() })) as never,
    });
    assert.deepEqual(result.value, { note });
    assert.deepEqual(accepted, [post]);
    assert.deepEqual(previews, ['先做', note]);
    assert.equal(requests.length, lookup ? 2 : 1);
    const last = requests.at(-1)!;
    assert.deepEqual(
      last.tools.map((t) => t.function.name),
      [respond, publishPostName],
    );
    assert.partialDeepStrictEqual(last.tools[1]!.function.parameters, {
      additionalProperties: false,
      properties: { post: { additionalProperties: false } },
    });
    if (lookup) {
      assert.deepEqual(
        requests[0]!.tools.map((t) => t.function.name),
        [respond, listAssetsName, publishPostName],
      );
      assert.partialDeepStrictEqual(last.messages.at(-1), {
        role: 'tool',
        tool_call_id: 'call-' + listAssetsName,
        content: assets,
      });
    }
  }
});

async function checkDecision(kind: 'approve' | 'reject') {
  const state = company();
  const approve = kind === 'approve';
  const text = approve ? '批准 #1' : '驳回 #1';
  const name = approve ? approveProposalName : rejectProposalName;
  const turn = plan(state, { kind: 'ask', role: 'product', text }, kind, callBudget - 1);
  const target = decisionTarget(state, turn, 'product');
  assert.ok(target);
  assert.equal(target.kind, kind);
  const { project } = target;
  const before = structuredClone(state);
  const response = responseFor(turn, 'product');
  const decision = { projectId: project.id };
  const prefix = approve ? '收到，按原方案准备' : '收到，这次不做';
  const note = prefix + '试点。';
  const { requests, previews, observed } = await captureDriver(() =>
    toolStream(name, { ...decision, note }),
  );
  const accepted: unknown[] = [];
  const wrapped = withGameReplyTools(observed, {
    [approve ? 'approveProposal' : 'rejectProposal'](value: ChatDecision) {
      const { reply, ...attachment } = decisionReply(state, turn, 'product', kind, value);
      accepted.push(attachment);
      return reply;
    },
  });
  const result = await createPrivateModel(wrapped, new AbortController().signal).request({
    inheritCharacter: true,
    prompt: prompt(state, turn, 'product'),
    outputSchema: z.toJSONSchema(response) as never,
  });
  const answer = response.parse(result.value);
  assert.equal(answer.note, note);
  assert.equal(answer.cost, project.cost);
  assert.equal(answer.channel, project.channel);
  assert.deepEqual(accepted, [approve ? { approval: decision } : { rejection: decision }]);
  assert.deepEqual(state, before);
  assert.deepEqual(previews, [prefix, note]);
  assert.equal(requests.length, 1);
  const request = requests[0]!;
  assert.deepEqual(
    request.tools.map((t) => t.function.name),
    [respond, name],
  );
  assert.ok(JSON.stringify(request.messages).includes(name));
  const parameters = request.tools[1]!.function.parameters;
  assert.deepEqual(Object.keys(parameters.properties).sort(), ['note', 'projectId']);
  assert.partialDeepStrictEqual(parameters, {
    additionalProperties: false,
    required: ['note', 'projectId'],
    properties: {
      note: { minLength: 1, maxLength: 360 },
      projectId: { type: 'integer', minimum: 1, maximum: 60 },
    },
  });
}

test('批准工具只收提案编号与答复，整轮结束前保持原预算和状态', () => checkDecision('approve'));
test('驳回工具只收提案编号与答复，整轮结束前保持原预算和状态', () => checkDecision('reject'));

test('游戏私有驱动用最后一次额度直接修订原提案，仅传入变更的预算字段', async () => {
  const state = company();
  const text = '这个提案预算有点高，改成 2500 元';
  const turn = plan(state, { kind: 'ask', role: 'product', text }, 'revision', callBudget - 1);
  const project = revisionTarget(state, turn, 'product');
  assert.ok(project);
  const response = responseFor(turn, 'product');
  const revision = { projectId: project.id, changes: { cost: 2500 } };
  const note = '预算降到 2500 元，先做试点。';
  const { requests, previews, observed } = await captureDriver(() =>
    toolStream(reviseProposalName, { ...revision, note }),
  );
  const accepted: unknown[] = [];
  const wrapped = withGameReplyTools(observed, {
    reviseProposal(value) {
      const result = revisionReply(state, turn, 'product', value);
      accepted.push(result.revision);
      return result.reply;
    },
  });
  const result = await createPrivateModel(wrapped, new AbortController().signal).request({
    inheritCharacter: true,
    prompt: prompt(state, turn, 'product', false),
    outputSchema: z.toJSONSchema(response) as never,
  });
  const answer = response.parse(result.value);
  assert.equal(answer.note, note);
  assert.equal(answer.title, project.title);
  assert.equal(answer.cost, 2500);
  assert.deepEqual(accepted, [revision]);
  assert.deepEqual(previews, ['预算降到 2500 元，先做', note]);
  assert.equal(requests.length, 1);
  const request = requests[0]!;
  assert.deepEqual(
    request.tools.map((t) => t.function.name),
    [respond, reviseProposalName],
  );
  assert.ok(JSON.stringify(request.messages).includes(reviseProposalName));
  assert.partialDeepStrictEqual(request.tools[1]!.function.parameters, {
    additionalProperties: false,
    required: ['note', 'projectId', 'changes'],
    properties: {
      changes: {
        additionalProperties: false,
        properties: { cost: { minimum: 1000, maximum: 18000 }, readme: { maxLength: 2000 } },
      },
    },
  });
});

test('游戏私有驱动在首轮提供三选一，提案一次结束，表格回执后只给正文工具', async () => {
  for (const submit of [true, false]) {
    const state = company();
    const text = submit ? '请提交跟拍日历提案' : '请列表说明预算';
    const turn = plan(state, { kind: 'ask', role: 'product', text }, 'discussion', 0);
    const response = responseFor(turn, 'product');
    const attachments: unknown[] = [];
    const { requests, previews, observed } = await captureDriver((step) => {
      if (submit) return toolStream(submitProposalName, { proposal, note });
      return step === 1
        ? toolStream(replyTableName, table)
        : toolStream(respond, {
            note,
            title: '预算',
            price: 19,
            cost: 3000,
            channel: 'forum',
            pick: 0,
            score: 50,
          });
    });
    const wrapped = withGameReplyTools(observed, {
      async beginTableReply(value) {
        attachments.push(value);
      },
      submitProposal(value) {
        const submission = proposalReply(value, 'product');
        attachments.push(submission.proposal);
        return submission.reply;
      },
    });
    const result = await createPrivateModel(wrapped, new AbortController().signal).request({
      inheritCharacter: true,
      prompt: prompt(state, turn, 'product', true),
      outputSchema: z.toJSONSchema(response) as never,
    });
    const answer = response.parse(result.value);
    assert.equal(answer.note, note);
    assert.equal(answer.title, submit ? proposal.title : '预算');
    assert.deepEqual(previews, ['先做', note]);
    assert.deepEqual(attachments, [submit ? proposal : table]);
    assert.equal(requests.length, submit ? 1 : 2);
    assert.deepEqual(
      requests[0]!.tools.map((t) => t.function.name),
      [respond, replyTableName, submitProposalName],
    );
    assert.ok(requests[0]!.tool_choice === undefined || requests[0]!.tool_choice === 'auto');
    assert.ok(JSON.stringify(requests[0]!.messages).includes(submitProposalName));
    assert.partialDeepStrictEqual(requests[0]!.tools[2]!.function.parameters, {
      additionalProperties: false,
      required: ['note', 'proposal'],
      properties: {
        proposal: { additionalProperties: false, properties: { readme: { maxLength: 2000 } } },
      },
    });
    if (!submit) {
      assert.deepEqual(
        requests[1]!.tools.map((t) => t.function.name),
        [respond],
      );
      assert.partialDeepStrictEqual(requests[1]!.messages.at(-1), {
        role: 'tool',
        tool_call_id: 'call-' + replyTableName,
      });
    }
  }
});

test('独立市场分析经协议查阅公开材料并返回结构化判断，不获得写入工具', async () => {
  const batch: JudgementBatch = {
    role: 'software',
    day: 3,
    cases: [
      {
        key: 'item1',
        project: 1,
        title: '一键合影',
        price: 29,
        topic: 'photo',
        channel: 'forum',
        heat: { forum: 68, video: 72 },
        trigger: '软件上架',
        evidence: [{ id: 'version', text: '多人合影修复' }],
      },
    ],
  };
  const answer = {
    judgements: [
      {
        key: 'item1',
        level: 1,
        confidence: 'medium',
        audience: '影楼',
        evidence: ['version'],
        reason: '多人合影有使用场景',
        review: '关注批量处理进度',
      },
    ],
  };
  const { requests, observed } = await captureDriver((step) =>
    step === 1 ? toolStream(searchWorldName, { query: '合影' }) : toolStream(respond, answer),
  );
  const driver = withGameReplyTools(observed, {
    web: {
      directory: new Map([['apps.world', '软件市场']]),
      canReadAfterSearch: false,
      async lookup(query) {
        assert.deepEqual(query, { query: '合影' });
        return '当前在售合影产品';
      },
    },
  });
  const job = judgementRequest(batch);
  const result = await createPrivateModel(driver, new AbortController().signal, 10000, {
    singleAttempt: true,
  }).request({ inheritCharacter: false, prompt: job.prompt, outputSchema: job.schema as never });
  assert.equal(parseJudgements(batch, result.value)[0]?.level, 1);
  assert.deepEqual(
    requests.map((r) => r.tools.map((t) => t.function.name)),
    [[respond, searchWorldName, readSiteName], [respond]],
  );
  assert.match(JSON.stringify(requests[1]!.messages), /当前在售合影产品/);
});

test('虚拟联网可再读一次站点，驱动只给回答工具收尾，完整保留两轮回执', async () => {
  const domain = 'tide.world';
  const { requests, previews, observed } = await captureDriver((step) =>
    step === 1
      ? toolStream(searchWorldName, { query: '票价' })
      : step === 2
        ? toolStream(readSiteName, { domain })
        : toolStream(respond, { note }),
  );
  const queries: unknown[] = [];
  const driver = withGameReplyTools(observed, {
    submitProposal: () => assert.fail(),
    web: {
      directory: new Map([[domain, '潮汐交通']]),
      canReadAfterSearch: true,
      async lookup(query) {
        queries.push(query);
        assert.deepEqual(previews, []);
        return '材料' + queries.length;
      },
    },
  });
  const result = await createPrivateModel(driver, new AbortController().signal).request({
    inheritCharacter: true,
    prompt: '查一下交通票价',
    outputSchema: z.toJSONSchema(z.strictObject({ note: z.string() })) as never,
  });
  assert.deepEqual(result.value, { note });
  assert.deepEqual(queries, [{ query: '票价' }, { domain }]);
  assert.deepEqual(
    requests.map((r) => r.tools.map((t) => t.function.name)),
    [
      [respond, searchWorldName, readSiteName, submitProposalName],
      [respond, readSiteName],
      [respond],
    ],
  );
  assert.partialDeepStrictEqual(requests[0]!.tools[2]!.function.parameters, {
    properties: { domain: { enum: [domain] } },
  });
  assert.deepEqual(
    requests[2]!.messages.filter((m) => (m as { role: string }).role === 'tool'),
    [searchWorldName, readSiteName].map((name, i) => ({
      role: 'tool',
      tool_call_id: 'call-' + name,
      content: '材料' + (i + 1),
    })),
  );
  assert.deepEqual(previews, ['先做', note]);
});

async function researchedReply(
  final: () => Response,
  options: {
    retry?: () => Response;
    spare?: number;
    cancel?: boolean;
  } = {},
) {
  const { requests, observed, previews } = await captureDriver((step) => {
    if (step === 1) return toolStream(searchWorldName, { query: '试拍' });
    if (step === 2) return final();
    return options.retry ? options.retry() : toolStream(respond, { note });
  });
  const controller = new AbortController();
  const activities: string[] = [];
  let reads = 0;
  let settlements = 0;
  const session = createReplySession(
    {
      chatLoop: {
        spare: options.spare ?? 4,
        allowCorrection: true,
        onActivity: (activity) => activities.push(activity),
      },
      web: {
        directory: new Map(),
        canReadAfterSearch: false,
        lookup() {
          reads++;
          return '只读试拍资料';
        },
      },
    },
    controller.signal,
    async () => {
      if (++settlements === 2 && options.cancel) controller.abort();
    },
  );
  const driver = withGameReplyTools(observed, { worldChat: true, ...session.tools });
  const result = createPrivateModel(driver, controller.signal, 10000, {
    singleAttempt: true,
  }).request({
    inheritCharacter: true,
    prompt: '查查试拍的需求。',
    outputSchema: z.toJSONSchema(chatReplySchema) as never,
  });
  return { result, requests, activities, previews, stats: () => ({ reads, settlements }) };
}

test('查资料后的长正文、完整序列化工具参数和流式预览不再被 360 字截断', async () => {
  const long = '材料'.repeat(chatReplyLimit / 2 - 1) + '试点';
  const streamed = () => toolStream(respond, { note: long });
  for (const final of [
    streamed,
    () => toolStream(respond, JSON.stringify({ note: long })),
    () => chatStream([{ content: long }]),
  ]) {
    const { result, requests, previews } = await researchedReply(final);
    assert.deepEqual((await result).value, { note: long });
    assert.equal(requests.length, 2);
    if (final === streamed) assert.equal(previews.at(-1), long);
  }
});

test('仅对可纠正的收尾正文续答一次，保留已取得的回执，撤回草稿且不开放任何业务工具', async () => {
  const failed = '失败原文'.repeat(chatReplyLimit / 4 + 1);
  const oversized = () => toolStream(respond, { note: failed });
  for (const final of [
    oversized,
    () => toolStream(respond, { content: '失败原文' }),
    () => chatStream([{ content: '   ' }]),
  ]) {
    const { result, requests, activities, stats, previews } = await researchedReply(final);
    assert.deepEqual((await result).value, { note });
    assert.deepEqual(activities, ['search', 'correct']);
    assert.deepEqual(stats(), { reads: 1, settlements: 2 });
    assert.equal(requests.length, 3);
    const correction = requests[2]!;
    assert.deepEqual(
      correction.tools.map((tool) => tool.function.name),
      [respond],
    );
    assert.match(JSON.stringify(correction.messages), /只读试拍资料/);
    assert.doesNotMatch(JSON.stringify(correction.messages), /失败原文/);
    if (final === oversized)
      assert.deepEqual(previews, [failed.slice(0, chatReplyLimit), '', '先做', note]);
  }
});

test('不纠正混合操作、未知工具、截断、过滤或没有续答额度的回复，取消期间不发请求', async () => {
  for (const final of [
    () => toolStream(respond, { note: '', approval: {} }),
    () => toolStream(publishPostName, { note }),
    () => chatStream([{ content: ' ' }], 'length'),
    () => chatStream([{ content: ' ' }], 'content_filter'),
    () => chatStream([{ content: '{"note":"未完' }]),
  ]) {
    const { result, requests } = await researchedReply(final);
    await assert.rejects(result);
    assert.equal(requests.length, 2);
  }
  const blank = () => toolStream(respond, { note: '' });
  for (const options of [{ spare: 1 }, { cancel: true }]) {
    const { result, requests } = await researchedReply(blank, options);
    await assert.rejects(result);
    assert.equal(requests.length, 2);
  }
  for (const retry of [blank, () => toolStream(searchWorldName, { query: '再查' })]) {
    const { result, requests, stats } = await researchedReply(blank, { retry });
    await assert.rejects(result);
    assert.equal(requests.length, 3);
    assert.equal(stats().reads, 1);
  }
});

test('员工连续查阅不同资料再制表，每步重取允许工具，收尾保留全部私有回执', async () => {
  const domain = 'tide.world';
  const steps = [
    [searchWorldName, { query: '合影' }],
    [readSiteName, { domain }],
    [searchWorldName, { query: '定价' }],
    [replyTableName, table],
    [respond, { note }],
  ] as const;
  const { requests, observed, previews } = await captureDriver((step) => {
    const [name, args] = steps[step - 1]!;
    return toolStream(name, args, 'step-' + step);
  });
  const research = [searchWorldName, readSiteName, replyTableName];
  const queries: unknown[] = [];
  const activities: string[] = [];
  const signal = new AbortController().signal;
  const session = createReplySession(
    {
      chatLoop: { spare: 4, onActivity: (activity) => activities.push(activity) },
      web: {
        directory: new Map([[domain, '潮汐交通']]),
        canReadAfterSearch: false,
        lookup(query) {
          queries.push(query);
          return '材料' + queries.length;
        },
      },
      submitProposal: () => assert.fail('查阅公开资料后不能提交提案'),
      onReplyTable(value) {
        assert.deepEqual(value, table);
        assert.deepEqual(previews, []);
      },
    },
    signal,
    async () => {
      assert.equal(requests.length, activities.length + 1);
    },
  );
  const driver = withGameReplyTools(observed, { worldChat: true, ...session.tools });
  const result = await createPrivateModel(driver, signal, 10000, {
    singleAttempt: true,
  }).request({
    inheritCharacter: true,
    prompt: '请查两个来源，再做个对比表。',
    outputSchema: z.toJSONSchema(chatReplySchema) as never,
  });
  assert.deepEqual(
    queries,
    steps.slice(0, 3).map(([, query]) => query),
  );
  assert.deepEqual(activities, ['search', 'read', 'search', 'table']);
  assert.deepEqual(result.value, { note });
  assert.deepEqual(previews, ['先做', note]);
  assert.deepEqual(
    requests.map((request) => request.tools.map((tool) => tool.function.name)),
    [
      [respond, ...research, submitProposalName],
      ...Array(3).fill([respond, ...research]),
      [respond],
    ],
  );
  for (const [index, request] of requests.entries()) {
    const results = request.messages.filter((m) => (m as { role: string }).role === 'tool');
    assert.equal(results.length, index);
    for (let i = 0; i < index; i++)
      assert.partialDeepStrictEqual(results[i], {
        tool_call_id: 'step-' + (i + 1),
        ...(i < 3 ? { content: '材料' + (i + 1) } : {}),
      });
  }
});

test('会议追问只允许指定岗位，发言可预览且与提案工具互不触发', async () => {
  const invitation = { role: 'studio', note };
  const { requests, observed, previews } = await captureDriver(() =>
    toolStream(inviteReplyName, invitation),
  );
  const invitations: unknown[] = [];
  const driver = withGameReplyTools(observed, {
    worldChat: true,
    // 非游戏工具即使误列在允许列表里也没有可供注册的定义。
    worldTools: () => [submitProposalName, inviteReplyName, 'Read', 'WebSearch'],
    submitProposal: () => assert.fail('会议追问不提交提案'),
    inviteReply: {
      roles: ['studio', 'growth'],
      submit(input) {
        invitations.push(input);
        return { note: input.note };
      },
    },
  });
  const result = await createPrivateModel(driver, new AbortController().signal).request({
    inheritCharacter: true,
    prompt: '请讨论一下试点的成本。',
    outputSchema: z.toJSONSchema(chatReplySchema) as never,
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(
    requests[0]!.tools.map((tool) => tool.function.name),
    [respond, submitProposalName, inviteReplyName],
  );
  assert.partialDeepStrictEqual(requests[0]!.tools[2]!.function.parameters, {
    additionalProperties: false,
    properties: { role: { enum: ['studio', 'growth'] }, note: { maxLength: 360 } },
  });
  assert.deepEqual(invitations, [invitation]);
  assert.deepEqual(previews, ['先做', note]);
  assert.deepEqual(result.value, { note });
});

test('员工先查同事和档期再交接，逐步收窄工具，私信正文只交给游戏', async () => {
  const draft = { role: 'product', kind: 'proposal', content: '请准备试点的产品提案。' };
  const steps = [
    [listColleaguesName, {}],
    [checkWorkloadName, {}],
    [sendMessageName, draft],
  ] as const;
  const { requests, observed, previews } = await captureDriver((step) => {
    const [name, args] = steps[step - 1]!;
    return toolStream(name, args);
  });
  const sent: unknown[] = [];
  const activities: string[] = [];
  const signal = new AbortController().signal;
  const session = createReplySession(
    {
      chatLoop: { spare: 3, onActivity: (activity) => activities.push(activity) },
      submitProposal: () => assert.fail(),
      onReplyTable: () => assert.fail(),
      mail: {
        roles: ['product', 'studio'],
        proposal: true,
        colleagues: () => '同事清单',
        workload: () => '档期回执',
        send(input) {
          sent.push(input);
          return { note };
        },
      },
    },
    signal,
    async () => {
      assert.equal(requests.length, activities.length + 1);
      assert.deepEqual(session.tools.worldTools!(), []);
    },
  );
  const driver = withGameReplyTools(observed, { worldChat: true, ...session.tools });
  const result = await createPrivateModel(driver, signal, 10000, { singleAttempt: true }).request({
    inheritCharacter: true,
    prompt: '查一下谁有空，请产品策划给我一份提案。',
    outputSchema: z.toJSONSchema(chatReplySchema) as never,
  });
  assert.deepEqual(result.value, { note });
  assert.deepEqual(sent, [draft]);
  assert.deepEqual(activities, ['colleagues', 'workload']);
  assert.deepEqual(previews, []);
  assert.deepEqual(session.tools.worldTools!(), []);
  assert.deepEqual(
    requests.map((request) => request.tools.map((tool) => tool.function.name)),
    [
      [
        respond,
        replyTableName,
        submitProposalName,
        listColleaguesName,
        checkWorkloadName,
        sendMessageName,
      ],
      [respond, checkWorkloadName, sendMessageName],
      [respond, sendMessageName],
    ],
  );
  assert.partialDeepStrictEqual(requests[2]!.tools[1]!.function.parameters, {
    additionalProperties: false,
    properties: {
      role: { enum: ['product', 'studio'] },
      kind: { enum: ['proposal', 'consult'] },
      content: { maxLength: 360 },
    },
  });
  assert.deepEqual(
    requests[2]!.messages.filter((m) => (m as { role: string }).role === 'tool'),
    [
      { role: 'tool', tool_call_id: 'call-' + listColleaguesName, content: '同事清单' },
      { role: 'tool', tool_call_id: 'call-' + checkWorkloadName, content: '档期回执' },
    ],
  );
});

test('最后一次额度可回复当前私信，不能指定收件人或另发新信', async () => {
  const draft = { kind: 'deliver', content: '试点排期已确认。' };
  const { requests, observed, previews } = await captureDriver(() =>
    toolStream(replyMessageName, draft),
  );
  const signal = new AbortController().signal;
  const replies: unknown[] = [];
  const session = createReplySession(
    {
      chatLoop: { spare: 0, onActivity: () => assert.fail() },
      submitProposal: () => assert.fail(),
      mail: {
        roles: [],
        replies: ['deliver', 'ask_owner'],
        reply(input) {
          replies.push(input);
          return { note };
        },
      },
    },
    signal,
    async () => assert.fail(),
  );
  const driver = withGameReplyTools(observed, { worldChat: true, ...session.tools });
  const result = await createPrivateModel(driver, signal).request({
    inheritCharacter: true,
    prompt: '请交付试点排期。',
    outputSchema: z.toJSONSchema(chatReplySchema) as never,
  });
  assert.deepEqual(result.value, { note });
  assert.deepEqual(replies, [draft]);
  assert.deepEqual(previews, []);
  assert.equal(requests.length, 1);
  assert.deepEqual(
    requests[0]!.tools.map((tool) => tool.function.name),
    [respond, submitProposalName, replyMessageName],
  );
  const schema = requests[0]!.tools[2]!.function.parameters;
  assert.partialDeepStrictEqual(schema, {
    additionalProperties: false,
    properties: { kind: { enum: ['deliver', 'ask_owner'] } },
  });
  assert.deepEqual(Object.keys(schema.properties).sort(), ['content', 'kind']);
});
