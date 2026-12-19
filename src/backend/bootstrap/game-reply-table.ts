import type { ModelMessage } from 'ai';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import {
  replyTableName,
  replyTableSchema,
  type ReplyTable,
} from '../../shared/games/reply-table.ts';

const tableTool: ToolDefinition = {
  name: replyTableName,
  description:
    '需要对比数据时可单独调用一次，在发言气泡外展示表格。每行与列数一致，所有单元格填纯文本。收到回执后再调用 respond 提交正文，不要在正文中重复表格。',
  inputSchema: replyTableSchema,
  async execute() {
    throw new Error('private-result-only');
  },
};

type Call = Extract<ModelEvent, { type: 'tool-call' }>;
type Finish = Extract<ModelEvent, { type: 'finish' }>;

function tableFeedback(call: Call, finish: Finish): ModelMessage[] {
  // 供应商的推理签名等只在本次私有调用中回传。没有原消息时按实际调用补齐。
  const assistant = [...(finish.responseMessages ?? [])];
  let matched = false;
  for (const message of assistant) {
    if (message.role !== 'assistant') throw new Error('game-reply-invalid-history');
    if (typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (part.type !== 'tool-call') continue;
      if (matched || part.toolCallId !== call.id || part.toolName !== call.name)
        throw new Error('game-reply-invalid-history');
      matched = true;
    }
  }
  if (!matched)
    assistant.push({
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: call.id, toolName: call.name, input: call.input }],
    });
  return [
    ...assistant,
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: call.id,
          toolName: call.name,
          output: { type: 'text', value: '表格已接收。现在只调用 respond 提交正文。' },
        },
      ],
    },
  ];
}

/** 每次游戏发言创建一个实例。只有首轮能选表格，续轮和私有模型的纠正都只能提交正文。 */
export function withGameReplyTable(
  driver: ModelDriver,
  beginTableReply: (table: ReplyTable, usage?: unknown) => Promise<void>,
): ModelDriver {
  let first = true;
  let feedback: ModelMessage[] = [];
  return {
    ...driver,
    async *stream(input) {
      const respond = input.tools?.length === 1 && input.tools[0];
      if (
        !input.privateTask ||
        !input.exclusiveTools ||
        !input.allowToolCalls ||
        driver.toolsSupported === false ||
        !respond ||
        respond.name !== 'plugin_0000000000000000_respond'
      ) {
        yield* driver.stream(input);
        return;
      }
      const steps = first ? [[respond, tableTool], [respond]] : [[respond]];
      first = false;
      for (const tools of steps) {
        input.signal.throwIfAborted();
        const messages = [...input.messages];
        // 私有模型会把纠正要求追加在原始问题之后，回执应放在二者之间。
        messages.splice(1, 0, ...feedback);
        let call: Call | undefined;
        let start: { id: string; name: string } | undefined;
        let finish: Finish | undefined;
        let text = '';
        for await (const event of driver.stream({ ...input, messages, tools })) {
          input.signal.throwIfAborted();
          if (finish) throw new Error('game-reply-invalid-stream');
          if (event.type === 'tool-input-start' || event.type === 'tool-call') {
            if (
              call ||
              !event.id ||
              !tools.some((tool) => tool.name === event.name) ||
              (start && (start.id !== event.id || start.name !== event.name))
            )
              throw new Error('game-reply-invalid-tool');
            if (event.type === 'tool-input-start') start = event;
            else call = event;
          }
          if (event.type === 'finish') finish = event;
          else if (event.type === 'text-delta' && tools.length === 2) {
            // 预览层已逐段观察文本，避免表格前的解释混入续轮的兼容 JSON。
            text += event.delta;
            if (text.length > 100000) throw new Error('private-model-output-limit');
          } else if (event.type !== 'tool-call' || event.name !== replyTableName) {
            yield event;
            if (event.type === 'error' || event.type === 'aborted') return;
          }
        }
        input.signal.throwIfAborted();
        if (!finish || (start?.name === replyTableName && !call))
          throw new Error('private-model-incomplete');
        if (call?.name !== replyTableName) {
          if (text) yield { type: 'text-delta', delta: text };
          yield finish;
          return;
        }
        if (
          call.invalid ||
          (finish.finishReason && !['tool-calls', 'stop'].includes(finish.finishReason))
        )
          throw new Error('game-reply-invalid-table');
        const table = replyTableSchema.safeParse(call.input);
        if (!table.success) throw new Error('game-reply-invalid-table');
        feedback = tableFeedback(call, finish);
        await beginTableReply(table.data, finish.usage ? [{ ...finish.usage }] : []);
      }
    },
  };
}
