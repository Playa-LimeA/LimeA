import assert from 'node:assert/strict';
import test from 'node:test';
import { createPrivateModel } from '../../harness/core/private-model.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { withGameReplyPreview } from './game-reply-preview.ts';

function ask(stream: ModelDriver['stream'], preview: (text: string) => void) {
  const driver = withGameReplyPreview({ stream }, preview);
  return createPrivateModel(driver, new AbortController().signal).request({
    inheritCharacter: true,
    prompt: '下一步怎么做？',
    outputSchema: {
      type: 'object',
      properties: { title: { type: 'string' }, note: { type: 'string' } },
      required: ['title', 'note'],
      additionalProperties: false,
    },
  });
}

test('工具参数只预览当前 respond 的正文，屏蔽推理、其它工具和无关文本', async () => {
  const previews: string[] = [];
  const final = { title: '内部标题', note: '先做试点' };
  const result = await ask(
    async function* (input) {
      const name = input.tools![0]!.name;
      const hidden = '{"note":"不能预览"}';
      yield { type: 'reasoning-delta', id: 'thought', delta: hidden };
      yield { type: 'text-delta', delta: '我会输出 ' + hidden };
      yield { type: 'tool-input-start', id: 'other', name: 'unrelated' };
      yield { type: 'tool-input-delta', id: 'other', delta: hidden };
      yield { type: 'tool-input-start', id: 'ok', name };
      yield { type: 'tool-input-delta', id: 'other', delta: hidden };
      yield { type: 'tool-input-delta', id: 'ok', delta: '{"title":"内部标题","note":"先做' };
      assert.deepEqual(previews, ['先做']);
      yield { type: 'tool-input-delta', id: 'ok', delta: '试点"}' };
      yield { type: 'tool-input-end', id: 'ok' };
      yield { type: 'text-delta', delta: hidden };
      assert.deepEqual(previews, ['先做', '先做试点']);
      yield { type: 'tool-call', id: 'ok', name, input: final };
      yield { type: 'finish' };
    },
    (text) => previews.push(text),
  );
  assert.deepEqual(result.value, final);
});

test('兼容文本和分段围栏，只读顶层 note，等转义和表情完整后再显示', async () => {
  for (const fenced of [false, true]) {
    const previews: string[] = [];
    const result = await ask(
      async function* () {
        if (fenced) {
          yield { type: 'text-delta', delta: '  ```js' };
          yield { type: 'text-delta', delta: 'on\n' };
        }
        yield { type: 'text-delta', delta: '{"title":"隐藏","note":"先试' };
        yield { type: 'text-delta', delta: '\\uD83D' };
        yield { type: 'text-delta', delta: '\\uDE' };
        assert.deepEqual(previews, ['先试']);
        yield { type: 'text-delta', delta: '04\\n\\"一周\\""}' };
        if (fenced) yield { type: 'text-delta', delta: '\n```' };
        yield { type: 'finish' };
      },
      (text) => previews.push(text),
    );
    const note = '先试😄\n"一周"';
    assert.deepEqual(previews, ['先试', note]);
    assert.deepEqual(result.value, { title: '隐藏', note });
  }
});

test('纠正无效响应时清空草稿，没有参数增量时只交付校验后的结果', async () => {
  const previews: string[] = [];
  let attempts = 0;
  const final = { title: '标题', note: '定稿' };
  const result = await ask(
    async function* (input) {
      if (++attempts === 1) {
        yield { type: 'text-delta', delta: '{"meta":{"note":"嵌套字段"}' };
        yield { type: 'text-delta', delta: ',"note":"初稿"}' };
      } else {
        assert.deepEqual(previews, ['初稿', '']);
        yield { type: 'tool-call', id: 'ok', name: input.tools![0]!.name, input: final };
      }
      yield { type: 'finish' };
    },
    (text) => previews.push(text),
  );
  assert.deepEqual(previews, ['初稿', '']);
  assert.deepEqual(result.value, final);
  assert.equal(attempts, 2);
});

test('预览输入超限或观察者异常不影响正常的私有请求', async () => {
  const final = { title: '标题', note: '答复' };
  for (const prefix of ['', ' '.repeat(9000)]) {
    let calls = 0;
    const result = await ask(
      async function* () {
        yield { type: 'text-delta', delta: prefix + JSON.stringify(final) };
        yield { type: 'finish' };
      },
      () => {
        calls++;
        throw new Error('preview-unavailable');
      },
    );
    assert.equal(calls, prefix ? 0 : 1);
    assert.deepEqual(result.value, final);
  }
});
