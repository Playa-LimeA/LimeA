import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import test from 'node:test';
import { z } from 'zod';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { computerService } from './service.ts';
import type { ComputerHostPort } from '../../shared/contracts/computer-use.ts';
import { receipt } from '../../shared/contracts/computer-use.ts';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import type { ComputerStore } from '../ports/computer-store.ts';
const marker = 'private-value-91873';
const route = 'local';
async function fixture(mode: PermissionMode = 'request', visual = false, desktop = false) {
  const lifecycle: string[] = [];
  const sent: unknown[] = [];
  let frame = 0;
  const release = { accepted: true, onRequest: () => {} };
  let current: PermissionMode | null = mode;
  let granted: PermissionMode | undefined;
  const actions: string[] = [];
  const store: ComputerStore = {
    async beginComputerAction(id) {
      actions.push('begin:' + id);
      return true;
    },
    async recordComputerReply(id, status) {
      actions.push(status + ':' + id);
    },
    async computerActionStatus() {
      return null;
    },
    async pendingComputerAction() {
      return null;
    },
    async resolveComputerAction() {},
  };
  let epoch = 1;
  const hosted: string[] = [];
  const host: ComputerHostPort = async (req) => {
    if (['suspend', 'unsuspend', 'prompt', 'reveal', 'busy', 'idle'].includes(req.kind))
      hosted.push(req.kind);
    if (req.kind === 'prompt')
      return { epoch, result: receipt('observed', 'ok'), answers: [{ id: 'a', selected: ['甲'] }] };
    if (req.kind === 'bind') granted = req.permissionMode;
    if (req.kind === 'end') lifecycle.push('end');
    if (req.kind === 'tool') {
      sent.push(req.input);
      if (req.name === 'ComputerRead' || req.name === 'ComputerScreenshot')
        return {
          epoch,
          result: receipt('observed', 'ok'),
          observation: {
            id: randomUUID(),
            text: marker,
            image: {
              width: 1,
              height: 1,
              data: Buffer.from('frame-' + ++frame).toString('base64'),
            },
          },
        };
      if (
        req.name === 'ComputerControl' &&
        (req.input as { action: string }).action === 'release'
      ) {
        assert.equal(req.runId, 'r');
        assert.equal(req.epoch, epoch);
        lifecycle.push('release');
        release.onRequest();
        if (!release.accepted) return { epoch, result: receipt('not-sent', '请求已失效') };
        // The real host calls invalidate synchronously before replying to release.
        service.invalidate('r');
      }
      if (req.name === 'ComputerAct') {
        if (desktop)
          return {
            epoch,
            result: receipt('responded', 'ok'),
            observation: { id: randomUUID(), text: marker },
          };
        assert.ok(JSON.stringify(req.input).includes(marker));
        actions.push('write');
        return { epoch, result: receipt('responded', 'ok') };
      }
    }
    return {
      epoch,
      visual,
      desktop,
      continuous: granted === 'full',
      result: receipt('observed', 'ok'),
    };
  };
  const service = computerService(host, store, async () => current);
  await service.bind(
    {
      runId: 'r',
      workspaceId: 'w',
      sessionId: 's',
      requestKey: 'q',
      conversationMode: 'work',
      permissionMode: mode,
      inputMessageId: 'i',
      outputMessageId: 'o',
      modelRef: 'm',
      status: 'running',
      startedAt: 1,
      finishedAt: null,
      errorCode: null,
    },
    't',
    route,
    true,
  );
  const tools = service.definitions('r')!;
  const model = (stream: ModelDriver['stream'], verify = async () => {}) =>
    service.wrap('r', { stream, toolsSupported: true, imageInputSupported: true }, verify);
  const run = (driver: ModelDriver, summary = false) =>
    Array.fromAsync(
      driver.stream({
        tools,
        signal: new AbortController().signal,
        messages: [],
        contextSummary: summary,
      }),
    );
  const tool = async (name: string, input: unknown, invalid = false) => {
    const driver = model(async function* () {
      yield { type: 'tool-input-start', id: marker, name };
      yield { type: 'tool-input-delta', id: marker, delta: marker };
      yield { type: 'tool-input-end', id: marker };
      yield { type: 'tool-call', id: marker, name, input, invalid };
      yield { type: 'finish', responseMessages: [{ role: 'assistant', content: marker }] };
    });
    const events = await run(driver);
    assert.equal(JSON.stringify(events).includes(marker), false);
    assert.equal(events.length, 2);
    const call = events[0] as Extract<ModelEvent, { type: 'tool-call' }>;
    return call;
  };
  const execute = (name: string, input: unknown) =>
    tools
      .find((t) => t.name === name)!
      .execute(input, {
        workspaceRoot: '',
        executionId: 'exec',
        signal: new AbortController().signal,
      });
  return {
    model,
    hosted,
    lifecycle,
    sent,
    release,
    run,
    tool,
    execute,
    actions,
    granted,
    change: (v: PermissionMode | null) => {
      current = v;
    },
    service,
    pause() {
      epoch++;
      service.invalidate('r');
    },
  };
}
test('首次流式参数、完整调用与最终回复均隔离，敏感值仅派发一次', async () => {
  const f = await fixture();
  const data = { action: 'setValue', text: marker, observationId: randomUUID(), ref: 'e1' };
  const { input } = await f.tool('ComputerAct', data);
  await f.execute('ComputerAct', input);
  await f.execute('ComputerAct', input);
  assert.deepEqual(f.actions, ['begin:exec', 'write', 'responded:exec']);
  assert.ok((await f.tool('ComputerAct', { ...data, appHandle: marker })).invalid);
});
test('截图和控件仅进入活跃请求，摘要、释放、晚到失效事件不泄漏也不阻止总结', async () => {
  const f = await fixture();
  await f.execute('ComputerRead', (await f.tool('ComputerRead', {})).input);
  const seen: boolean[] = [];
  const driver = f.model(async function* (input) {
    seen.push(JSON.stringify(input.volatileMessages ?? []).includes(marker));
    yield { type: 'finish' };
  });
  await f.run(driver);
  await f.run(driver, true);
  await f.execute(
    'ComputerControl',
    (await f.tool('ComputerControl', { action: 'release' })).input,
  );
  f.service.invalidate('r');
  assert.equal((await f.run(driver))[0]?.type, 'finish');
  assert.deepEqual(seen, [true, false, false]);
});
test('纯正文回答先释放控制、再交付原文，释放回执前先失效也只结束一次', async () => {
  for (const desktop of [true, false]) {
    const f = await fixture('full', desktop, desktop);
    await f.execute('ComputerRead', (await f.tool('ComputerRead', {})).input);
    const answer = f.model(async function* (input) {
      assert.ok(JSON.stringify(input.volatileMessages ?? []).includes(marker));
      assert.equal(
        input.volatileMessages!.at(-1)?.providerOptions?.['limea']?.['runtimeImageContext'],
        true,
      );
      assert.match(input.interactionInstructions!, /自动结束电脑控制/);
      yield { type: 'text-delta', delta: '搜到了相关报道。' };
      yield {
        type: 'finish',
        finishReason: 'stop',
        responseMessages: [{ role: 'assistant', content: marker }],
      };
    });
    for await (const event of answer.stream({
      messages: [],
      signal: new AbortController().signal,
    })) {
      if (event.type === 'text-delta') f.lifecycle.push(event.delta);
      assert.ok(!JSON.stringify(event).includes(marker));
      assert.notEqual(event.type, 'tool-call');
    }
    assert.deepEqual(f.lifecycle, ['release', '搜到了相关报道。']);
    await f.run(
      f.model(async function* (input) {
        assert.deepEqual(input.tools, []);
        assert.ok(!JSON.stringify(input.volatileMessages ?? []).includes(marker));
        assert.match(input.interactionInstructions!, /电脑控制已结束/);
        yield { type: 'finish' };
      }),
    );
    await f.service.finish('r');
    assert.deepEqual(f.lifecycle, ['release', '搜到了相关报道。']);
    assert.deepEqual(f.actions, []);
  }
});

test('正文伴随操作、推理、空答、截断、错误、取消和上下文摘要不会提前释放', async () => {
  const f = await fixture('full', true, true);
  const text = { type: 'text-delta', delta: '正在检查' } as const;
  const finish = { type: 'finish', finishReason: 'stop' } as const;
  const batches: ModelEvent[][] = [
    [text, { type: 'tool-call', name: 'ComputerRead', id: 'tool', input: {} }, finish],
    [{ type: 'reasoning-delta', id: 'think', delta: '完成了' }, finish],
    [{ type: 'text-delta', delta: '  ' }, finish],
    [text, { type: 'finish', finishReason: 'length' }],
    [text, { type: 'finish', toolCalls: true }],
    [text, { type: 'error', code: 'request-failed' }],
    [text, { type: 'aborted', reason: 'cancelled' }],
  ];
  for (const events of batches)
    await f.run(
      f.model(async function* () {
        yield* events;
      }),
    );
  await f.run(
    f.model(async function* () {
      yield text;
      yield finish;
    }),
    true,
  );
  assert.deepEqual(f.lifecycle, []);
  await f.service.finish('r');
  assert.deepEqual(f.lifecycle, ['end']);
});

test('连续浏览提示只辅助判断，继续操作、暂停恢复后重置', async () => {
  const f = await fixture('full', true, true);
  let fact = 0;
  const observe = async () =>
    f.execute(
      'ComputerRead',
      (
        await f.tool('ComputerRead', {
          remember: '新闻 ' + ++fact,
          remaining: '指定的来源未齐',
        })
      ).input,
    );
  const check = async (remind: boolean) =>
    f.run(
      f.model(async function* (input) {
        assert.equal(input.interactionInstructions?.includes('连续查看或翻动页面'), remind);
        assert.ok(input.tools?.some((t) => t.name === 'ComputerAct'));
        yield { type: 'finish' };
      }),
    );
  await observe();
  const scroll = {
    action: 'scroll',
    x: 7,
    y: 9,
    lines: 3,
    observationId: randomUUID(),
    remember: '来源 A',
    remaining: '还要核对来源 B',
  };
  await f.execute('ComputerAct', (await f.tool('ComputerAct', scroll)).input);
  await check(false);
  await f.execute('ComputerScreenshot', (await f.tool('ComputerScreenshot', {})).input);
  await check(true);
  await f.execute(
    'ComputerAct',
    (await f.tool('ComputerAct', { action: 'click', x: 7, y: 9, observationId: randomUUID() }))
      .input,
  );
  await check(false);
  for (let i = 0; i < 4; i++) await observe();
  await check(true);
  await f.run(
    f.model(async function* () {
      yield { type: 'tool-call', name: 'Read', id: 'other', input: {} };
      yield { type: 'finish', toolCalls: true };
    }),
  );
  await check(false);
  for (let i = 0; i < 3; i++) await observe();
  await check(true);
  f.pause();
  await check(false);
  assert.deepEqual(f.lifecycle, []);
});

test('重复滚动时可直接根据跨页事实汇报，不再派发滚动或要求额外总结', async () => {
  const f = await fixture('full', true, true);
  await f.execute('ComputerRead', (await f.tool('ComputerRead', {})).input);
  const scroll = async (remember: string, remaining?: string) => {
    const call = await f.tool('ComputerAct', {
      action: 'scroll',
      x: 12,
      y: 15,
      lines: 4,
      observationId: randomUUID(),
      remember,
      remaining,
    });
    assert.ok(!call.invalid);
    await f.execute('ComputerAct', call.input);
  };
  await scroll('第一屏：甲报发布了 A', '还差第二条新闻');
  await scroll('第二屏：乙报发布了 B', '核实是否还有新来源');
  await scroll('第二屏：乙报发布了 B');
  await scroll('第二屏：乙报发布了 B');
  const report = '已查到两条新闻。甲报发布了 A，乙报发布了 B。';
  const answer = f.model(async function* (input) {
    const evidence = JSON.stringify(input.volatileMessages ?? []);
    assert.ok(evidence.includes('甲报发布了 A') && evidence.includes('乙报发布了 B'));
    assert.deepEqual(
      input.tools?.map((tool) => tool.name),
      ['ComputerControl'],
    );
    assert.match(input.interactionInstructions!, /现在专门核对/);
    yield { type: 'text-delta', delta: report };
    yield { type: 'finish', finishReason: 'stop' };
  });
  const events = await f.run(answer);
  assert.deepEqual(events[0], { type: 'text-delta', delta: report });
  assert.deepEqual(f.lifecycle, ['release']);
  assert.deepEqual(f.sent.at(-1), { action: 'release' });
  assert.equal(f.sent.length, 6);
  await f.service.finish('r');
  assert.deepEqual(f.lifecycle, ['release']);
});

test('连续翻页未新增事实时由模型判断，继续不派发任何输入，汇报前先交还键鼠', async () => {
  const f = await fixture('full', true, true);
  const check = async () => {
    let tools: string[] = [],
      body = '',
      instructions = '';
    await f.run(
      f.model(async function* (input) {
        await input.computerGate!();
        tools = input.tools!.map((t) => t.name);
        body = JSON.stringify(input.volatileMessages ?? []);
        instructions = input.interactionInstructions!;
        yield { type: 'finish' };
      }),
    );
    return { tools, body, instructions };
  };
  const read = async (input: unknown = {}) =>
    f.execute('ComputerRead', (await f.tool('ComputerRead', input)).input);
  await read();
  await read({ remember: '甲报 12月1日 发布A', remaining: '还需一条' });
  for (let i = 0; i < 3; i++) await read();
  const review = await check();
  assert.deepEqual(review.tools, ['ComputerControl']);
  assert.match(review.instructions, /现在专门核对/);
  assert.ok(review.body.includes('甲报') && !review.instructions.includes('甲报'));
  assert.ok(!review.body.includes('frame-1'));
  const before = f.sent.length;
  const token = await f.tool('ComputerControl', {
    action: 'continue',
    remember: '乙报 发布B',
    remaining: '日期待核对',
  });
  assert.ok(!JSON.stringify(token).includes('乙报'));
  await f.execute('ComputerControl', token.input);
  assert.equal(f.sent.length, before);
  const again = await check();
  assert.ok(
    again.body.includes('甲报') && again.body.includes('乙报') && again.body.includes('日期待核对'),
  );
  assert.ok(again.tools.includes('ComputerAct') && !again.body.includes('还需一条'));
  assert.equal((await f.execute('ComputerControl', token.input)).type, 'computer');
  assert.equal(f.sent.length, before);
  await read({ remember: '乙报 12月2日', remaining: '' });
  const direct = await f.run(
    f.model(async function* (input) {
      assert.ok(JSON.stringify(input.volatileMessages ?? []).includes('乙报 12月2日'));
      yield { type: 'text-delta', delta: '甲报在1日发布A，乙报在2日发布B。' };
      yield { type: 'finish', finishReason: 'stop' };
    }),
  );
  assert.equal(direct[0]?.type, 'text-delta');
  assert.deepEqual(f.lifecycle, ['release']);
  assert.ok(!JSON.stringify(f.sent).includes('甲报') && !JSON.stringify(f.sent).includes('乙报'));
});

test('笔记随有效令牌提交，无效调用、重复令牌、摘要、暂停、结束及其他会话均隔离', async () => {
  const f = await fixture('full', true, true);
  const note = 'private-note-9476';
  async function inspect(summary = false) {
    let body = '';
    await f.run(
      f.model(async function* (input) {
        body = JSON.stringify(input.volatileMessages ?? []);
        assert.ok(!input.interactionInstructions?.includes(note));
        yield { type: 'finish' };
      }),
      summary,
    );
    return body;
  }
  await f.execute('ComputerRead', (await f.tool('ComputerRead', {})).input);
  assert.ok((await f.tool('ComputerAct', { action: 'click', remember: note })).invalid);
  assert.ok(!(await inspect()).includes(note));
  const draft = await f.tool('ComputerRead', { remember: note });
  assert.ok(!JSON.stringify(draft).includes(note));
  await inspect();
  await f.execute('ComputerRead', draft.input);
  assert.ok(!(await inspect()).includes(note));
  const accepted = await f.tool('ComputerRead', { remember: note });
  await f.execute('ComputerRead', accepted.input);
  await f.execute('ComputerRead', accepted.input);
  assert.equal((await inspect()).split(note).length, 2);
  assert.equal(f.sent.length, 2);
  assert.deepEqual(f.sent, [{}, {}]);
  assert.ok(!(await inspect(true)).includes(note));
  const other = await fixture('full', true, true);
  await other.run(
    other.model(async function* (input) {
      assert.ok(!JSON.stringify(input.volatileMessages ?? []).includes(note));
      yield { type: 'finish' };
    }),
  );
  f.pause();
  assert.ok(!(await inspect()).includes(note));
  const old = f.model(async function* () {
    yield { type: 'finish' };
  });
  await f.service.finish('r');
  await assert.rejects(f.run(old), /已结束/);
});

test('显式释放只给本轮一次无图汇报带入事实，逐次把关发送权限和连接', async () => {
  const f = await fixture('full', true, true);
  const read = async (input: unknown) =>
    f.execute('ComputerRead', (await f.tool('ComputerRead', input)).input);
  await read({});
  await read({ remember: '第一屏-事实', remaining: '核实日期' });
  const token = await f.tool('ComputerControl', {
    action: 'release',
    remember: '第二屏-日期',
    remaining: '',
  });
  await f.execute('ComputerControl', token.input);
  f.service.invalidate('r');
  let body = '',
    checks = 0;
  await f.run(
    f.model(
      async function* (input) {
        await input.computerGate!();
        await input.computerGate!();
        body = JSON.stringify(input.volatileMessages ?? []);
        assert.deepEqual(input.tools, []);
        yield { type: 'text-delta', delta: '现在可以汇报。' };
        yield { type: 'finish' };
      },
      async () => {
        checks++;
      },
    ),
  );
  assert.equal(checks, 2);
  assert.ok(body.includes('第一屏-事实') && body.includes('第二屏-日期'));
  assert.ok(!body.includes('核实日期') && !body.includes(marker) && !body.includes('image/png'));
  assert.ok(!JSON.stringify(f.sent).includes('第一屏-事实'));
  await f.run(
    f.model(async function* (input) {
      assert.deepEqual(input.volatileMessages, []);
      yield { type: 'finish' };
    }),
  );
  assert.deepEqual(f.lifecycle, ['release']);
});

test('主动释放后模型或会话权限发生变化，私有汇报在网络请求前失效', async () => {
  for (const routeChanged of [false, true]) {
    const f = await fixture('full', true, true);
    await f.execute('ComputerRead', (await f.tool('ComputerRead', {})).input);
    await f.execute(
      'ComputerControl',
      (await f.tool('ComputerControl', { action: 'release', remember: '已确认的事实' })).input,
    );
    let sent = 0;
    const driver = f.model(
      async function* (input) {
        if (!routeChanged) f.change('request');
        await input.computerGate!();
        sent++;
        yield { type: 'finish' };
      },
      async () => {
        if (routeChanged) throw Error('route changed');
      },
    );
    await assert.rejects(f.run(driver));
    assert.equal(sent, 0);
    await f.service.finish('r');
  }
});

test('发布最终回复与用户暂停同时发生，旧正文作废，恢复后重新观察', async () => {
  const f = await fixture('full', true, true);
  f.release.accepted = false;
  f.release.onRequest = f.pause;
  const events = await f.run(
    f.model(async function* () {
      yield { type: 'text-delta', delta: marker };
      yield { type: 'finish', finishReason: 'stop' };
    }),
  );
  assert.deepEqual(f.lifecycle, ['release']);
  assert.ok(!JSON.stringify(events).includes(marker));
  assert.ok(events[0]?.type === 'tool-call' && events[0].name === 'ComputerControl');
  const result = await f.execute('ComputerControl', events[0].input);
  assert.equal(result.type, 'computer');
});

test('手动停止优先于自动交还，不把晚到答复当成任务完成', async () => {
  const f = await fixture('full', true, true);
  const cancel = new AbortController();
  f.release.onRequest = () => cancel.abort();
  const driver = f.model(async function* () {
    yield { type: 'text-delta', delta: marker };
    yield { type: 'finish', finishReason: 'stop' };
  });
  assert.deepEqual(
    await Array.fromAsync(driver.stream({ messages: [], signal: cancel.signal })),
    [],
  );
  await f.service.finish('r');
  assert.deepEqual(f.lifecycle, ['release', 'end']);
});

test('显式释放未派发时仍可观察，自动释放失败由结束清理兜底', async () => {
  const f = await fixture('full', true, true);
  f.release.accepted = false;
  await f.execute(
    'ComputerControl',
    (await f.tool('ComputerControl', { action: 'release' })).input,
  );
  await f.execute('ComputerRead', (await f.tool('ComputerRead', {})).input);
  await assert.rejects(
    f.run(
      f.model(async function* (input) {
        assert.ok(JSON.stringify(input.volatileMessages ?? []).includes(marker));
        yield { type: 'text-delta', delta: '结果' };
        yield { type: 'finish', finishReason: 'stop' };
      }),
    ),
    /未能结束/,
  );
  await f.service.finish('r');
  assert.deepEqual(f.lifecycle, ['release', 'release', 'end']);
});

test('重试发出前重新校验连接，暂停时丢弃模型旧输出及动作', async () => {
  const f = await fixture();
  let checks = 0,
    sends = 0;
  const driver = f.model(
    async function* (input) {
      for (let i = 0; i < 2; i++) {
        await input.computerGate!();
        sends++;
      }
      yield { type: 'finish' };
    },
    async () => {
      if (++checks === 2) throw Error('route changed');
    },
  );
  await assert.rejects(f.run(driver));
  assert.equal(sends, 1);
  const interrupted = await f.run(
    f.model(async function* () {
      yield { type: 'text-delta', delta: marker };
      f.pause();
      yield { type: 'tool-call', name: 'ComputerAct', id: marker, input: {} };
    }),
  );
  assert.ok(!JSON.stringify(interrupted).includes(marker));
  assert.equal(interrupted[0]?.type, 'tool-call');
  assert.deepEqual(f.actions, []);
});

test('超长电脑参数不进入聊天，并行的电脑调用全部判为无效', async () => {
  const f = await fixture();
  await assert.rejects(
    f.run(
      f.model(async function* () {
        yield { type: 'tool-input-start', id: marker, name: 'ComputerAct' };
        yield { type: 'tool-input-delta', id: marker, delta: marker.repeat(70000) };
        yield { type: 'finish' };
      }),
    ),
    (error: unknown) => error instanceof Error && !error.message.includes(marker),
  );
  const events = await f.run(
    f.model(async function* () {
      for (let i = 0; i < 2; i++)
        yield { type: 'tool-call', name: 'ComputerRead', id: String(i), input: {} };
      yield { type: 'finish', toolCalls: true };
    }),
  );
  assert.equal(events.filter((e) => e.type === 'tool-call' && e.invalid).length, 2);
  assert.deepEqual(f.actions, []);
});

const shell: ToolDefinition = {
  name: 'shell',
  description: 'run',
  inputSchema: z.strictObject({ command: z.string() }),
  execute: async () => ({}) as never,
};
const stream = (driver: ModelDriver, tools: Parameters<ModelDriver['stream']>[0]['tools']) =>
  Array.fromAsync(
    driver.stream({ tools: tools!, messages: [], signal: new AbortController().signal }),
  );

test('电脑工具叠加在原有工具之上，普通调用原样通过并让旧画面失效', async () => {
  const f = await fixture('full', true, true);
  await f.execute('ComputerRead', (await f.tool('ComputerRead', {})).input);
  const tools = [shell, ...f.service.definitions('r')!];
  const responseMessages = [{ role: 'assistant' as const, content: 'kept' }];
  const events = await stream(
    f.model(async function* (input) {
      assert.ok(input.tools!.includes(shell));
      assert.ok(input.tools!.some((t) => t.name === 'ComputerAct'));
      assert.equal(input.exclusiveTools, undefined);
      assert.equal(input.volatileMessages!.length, 1);
      yield { type: 'tool-call', name: 'shell', id: 'keep', input: { command: 'npm test' } };
      yield { type: 'finish', toolCalls: true, responseMessages };
    }),
    tools,
  );
  assert.deepEqual(events[0], {
    type: 'tool-call',
    name: 'shell',
    id: 'keep',
    input: { command: 'npm test' },
  });
  assert.ok(events[1]?.type === 'finish' && events[1].responseMessages === responseMessages);
  assert.deepEqual(f.hosted, ['busy']);
  await stream(
    f.model(async function* (input) {
      assert.deepEqual(input.volatileMessages, []);
      assert.match(input.interactionInstructions!, /重新观察/);
      yield { type: 'finish' };
    }),
    tools,
  );
  assert.deepEqual(f.hosted, ['busy', 'idle']);
});

test('电脑调用与普通调用混合时只拒绝电脑调用', async () => {
  const f = await fixture('full', true, true);
  const events = await stream(
    f.model(async function* () {
      yield { type: 'tool-call', name: 'ComputerRead', id: 'a', input: {} };
      yield { type: 'tool-call', name: 'shell', id: 'b', input: {} };
      yield { type: 'finish', toolCalls: true, responseMessages: [] };
    }),
    [shell, ...f.service.definitions('r')!],
  );
  const calls = events.filter((e) => e.type === 'tool-call');
  assert.deepEqual(
    calls.map((c) => [c.name, !!c.invalid]),
    [
      ['ComputerRead', true],
      ['shell', false],
    ],
  );
  assert.ok(events.at(-1)?.type === 'finish' && !('responseMessages' in events.at(-1)!));
});

test('释放后保留普通工具并透传事件，等待回应只在控制期间通知主进程', async () => {
  const f = await fixture('full', true, true);
  const release = await f.service.hold('r');
  await release();
  assert.deepEqual(f.hosted, ['suspend', 'unsuspend']);
  await f.execute(
    'ComputerControl',
    (await f.tool('ComputerControl', { action: 'release' })).input,
  );
  const events = await stream(
    f.model(async function* (input) {
      assert.deepEqual(input.tools, [shell]);
      yield { type: 'tool-input-start', id: 'x', name: 'shell' };
      yield { type: 'finish' };
    }),
    [shell, ...f.service.definitions('r')!],
  );
  assert.equal(events[0]?.type, 'tool-input-start');
  await (
    await f.service.hold('r')
  )();
  assert.deepEqual(f.hosted, ['suspend', 'unsuspend']);
});

test('电脑控制申请只接收固定动作，屏蔽参数，拒绝混合调度和拒绝后重试', async () => {
  const { computerOffer, explicitDesktopIntent } = await import('./discovery.ts');
  assert.ok(explicitDesktopIntent('帮我用电脑控制，做一下我崩坏星穹铁道的每日任务'));
  assert.ok(!explicitDesktopIntent('解释一下电脑控制的原理'));
  assert.ok(!explicitDesktopIntent('不要使用电脑控制'));
  assert.ok(!explicitDesktopIntent('如何开启电脑控制？'));
  let requests = 0;
  const offer = computerOffer('用电脑控制游戏', async () => {
    requests++;
    throw Error('deny');
  });
  const run = async (other = false, invalid = false) => {
    const raw: ModelDriver = {
      toolsSupported: true,
      async *stream(input) {
        assert.ok(input.exclusiveTools);
        yield { type: 'tool-input-start', name: 'ComputerControl', id: marker };
        yield { type: 'tool-input-delta', id: marker, delta: marker };
        yield { type: 'tool-input-end', id: marker };
        yield {
          type: 'tool-call',
          name: 'ComputerControl',
          id: marker,
          input: invalid ? { action: 'request', title: marker } : { action: 'request' },
        };
        if (other) yield { type: 'tool-call', name: 'Command', id: 'other', input: {} };
        yield { type: 'finish', responseMessages: [{ role: 'assistant', content: marker }] };
      },
    };
    return Array.fromAsync(
      offer
        .wrap(raw)
        .stream({ messages: [], tools: [offer.definition], signal: new AbortController().signal }),
    );
  };
  await assert.rejects(run(true));
  await assert.rejects(run(false, true));
  assert.ok(!JSON.stringify(await run()).includes(marker));
  const scope = { workspaceRoot: '', executionId: 'id', signal: new AbortController().signal };
  await offer.definition.execute({ action: 'request' }, scope);
  assert.equal(requests, 1);
  assert.ok(offer.denied());
  await assert.rejects(offer.definition.execute({ action: 'request' }, scope));
  await assert.rejects(run());
});

test('运行权限三档分开传递，模型只在完全访问时看到连续操作指令，降权立即阻断旧动作', async () => {
  for (const mode of ['request', 'auto', 'full'] as const) {
    const f = await fixture(mode, true);
    assert.equal(f.granted, mode);
    const driver = f.model(async function* (input) {
      assert.equal(input.interactionInstructions?.includes('不需要逐步确认'), mode === 'full');
      const act = input.tools?.find((t) => t.name === 'ComputerAct');
      assert.ok(act);
      assert.equal(act.description.includes('User confirms each'), mode !== 'full');
      yield { type: 'finish' };
    });
    await f.run(driver);
    const { input } = await f.tool('ComputerAct', {
      action: 'pressKey',
      observationId: randomUUID(),
      key: 'w',
    });
    f.change(mode === 'full' ? 'auto' : 'full');
    await assert.rejects(f.execute('ComputerAct', input), /权限已改变/);
    assert.deepEqual(f.actions, []);
    f.change(null);
    await assert.rejects(f.run(driver), /权限已改变/);
    await f.service.finish('r');
  }
});

test('选择题走提问气泡并回填答案，开放题走主窗，提交失败请求露出主窗', async () => {
  const f = await fixture('full', true, true);
  const options = [
    { label: '甲', recommended: false },
    { label: '乙', recommended: false },
  ];
  const choice = [{ id: 'a', question: '?', type: 'single' as const, options }];
  const submitted: unknown[] = [];
  const release = await f.service.hold('r', {
    questions: choice,
    submit: async (answers) => void submitted.push(answers),
  });
  await new Promise(setImmediate);
  await release();
  assert.deepEqual(f.hosted, ['suspend', 'prompt', 'unsuspend']);
  assert.deepEqual(submitted, [[{ id: 'a', selected: ['甲'] }]]);
  for (const [code, revealed] of [
    ['ask-expired', false],
    ['ask-io-failed', true],
  ] as const) {
    f.hosted.length = 0;
    await f.service.hold('r', {
      questions: choice,
      submit: async () => {
        throw Object.assign(Error(code), { code });
      },
    });
    await new Promise(setImmediate);
    assert.equal(f.hosted.includes('reveal'), revealed);
  }
  f.hosted.length = 0;
  await f.service.hold('r', {
    questions: [{ id: 't', question: '?', type: 'text', options: [] }],
    submit: async () => {},
  });
  assert.deepEqual(f.hosted, ['suspend']);
});
