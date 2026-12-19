import type { ModelMessage } from 'ai';
import type { GameModelGateway } from '../../application/games/kernel/model-calls.ts';
import type { ModelDriver, ModelEvent } from '../../harness/ports/model-driver.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import {
  chatProposalSchema,
  chatRevisionSchema,
  reviseProposalName,
  submitProposalName,
} from '../../shared/games/limea-world/chat-proposal.ts';
import { replyTableName, replyTableSchema } from '../../shared/games/reply-table.ts';

// 游戏工具只接收结构化数据，不经过通用工具派发器。
async function privateResultOnly(): Promise<never> {
  throw new Error('private-result-only');
}
const tableTool: ToolDefinition = {
  name: replyTableName,
  description:
    '需要对比数据时可单独调用一次，在发言气泡外展示表格。每行与列数一致，所有单元格填纯文本。收到回执后再调用 respond 提交正文，不要在正文中重复表格。',
  inputSchema: replyTableSchema,
  execute: privateResultOnly,
};
const proposalTool: ToolDefinition = {
  name: submitProposalName,
  description:
    '将一份完整企划提交给老板审批，同时在 note 里回复老板。proposal.description 是公开摘要，proposal.readme 是内部企划书。此次调用直接完成发言，不能同时调用 respond 或其他工具。',
  inputSchema: chatProposalSchema,
  execute: privateResultOnly,
};
const revisionTool: ToolDefinition = {
  name: reviseProposalName,
  description:
    '按老板要求修改指定的待审批提案。projectId 填原提案编号，changes 只填需要改动的字段，至少一项。cost 是修改后的总预算。note 回复老板本次改了什么。调用后直接结束发言，不再调用其他工具。',
  inputSchema: chatRevisionSchema,
  execute: privateResultOnly,
};

type Call = Extract<ModelEvent, { type: 'tool-call' }>;
type Finish = Extract<ModelEvent, { type: 'finish' }>;
type ReplyTools = Pick<
  Parameters<GameModelGateway['request']>[0],
  'beginTableReply' | 'submitProposal' | 'reviseProposal'
>;

function acceptProposal(call: Call, { submitProposal, reviseProposal }: ReplyTools) {
  if (call.name === reviseProposalName && reviseProposal) {
    const revision = chatRevisionSchema.safeParse(call.input);
    if (!revision.success) throw new Error('game-reply-invalid-revision');
    return reviseProposal(revision.data);
  }
  if (call.name === submitProposalName && submitProposal) {
    const draft = chatProposalSchema.safeParse(call.input);
    if (!draft.success) throw new Error('game-reply-invalid-proposal');
    return submitProposal(draft.data);
  }
  throw new Error('game-reply-invalid-tool');
}

function checkedHistory(call: Call, finish: Finish): ModelMessage[] {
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
  return assistant;
}

function tableFeedback(call: Call): ModelMessage {
  return {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: call.id,
        toolName: call.name,
        output: { type: 'text', value: '表格已接收。现在只调用 respond 提交正文。' },
      },
    ],
  };
}

/** 首轮只能选择一项。提交或修改提案直接完成发言，表格续轮和纠正只能提交正文。 */
export function withGameReplyTools(driver: ModelDriver, handlers: ReplyTools): ModelDriver {
  const { beginTableReply, submitProposal, reviseProposal } = handlers;
  if (driver.toolsSupported === false || (!beginTableReply && !submitProposal && !reviseProposal))
    return driver;
  if (submitProposal && reviseProposal) throw new Error('game-reply-conflicting-tools');
  const choices = [
    ...(beginTableReply ? [tableTool] : []),
    ...(submitProposal ? [proposalTool] : []),
    ...(reviseProposal ? [revisionTool] : []),
  ];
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
        !respond ||
        respond.name !== 'plugin_0000000000000000_respond'
      ) {
        yield* driver.stream(input);
        return;
      }
      const steps = first ? [[respond, ...choices], [respond]] : [[respond]];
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
          else if (event.type === 'text-delta' && tools.length > 1) {
            // 预览层已逐段观察文本，避免表格前的解释混入续轮的兼容 JSON。
            text += event.delta;
            if (text.length > 100000) throw new Error('private-model-output-limit');
          } else if (event.type !== 'tool-call' || event.name === respond.name) {
            yield event;
            if (event.type === 'error' || event.type === 'aborted') return;
          }
        }
        input.signal.throwIfAborted();
        if (!finish || (start && start.name !== respond.name && !call))
          throw new Error('private-model-incomplete');
        if (!call || call.name === respond.name) {
          if (text) yield { type: 'text-delta', delta: text };
          yield finish;
          return;
        }
        if (
          call.invalid ||
          (finish.finishReason && !['tool-calls', 'stop'].includes(finish.finishReason))
        )
          throw new Error('game-reply-invalid-tool');
        const history = checkedHistory(call, finish);
        if (call.name !== replyTableName) {
          // 先等整条流结束，再把发言映射回私有模型原有的结果格式，不追加模型请求。
          const value = acceptProposal(call, handlers);
          input.signal.throwIfAborted();
          yield { type: 'tool-call', id: call.id, name: respond.name, input: value };
          yield finish;
          return;
        }
        if (!beginTableReply) throw new Error('game-reply-invalid-tool');
        const table = replyTableSchema.safeParse(call.input);
        if (!table.success) throw new Error('game-reply-invalid-table');
        feedback = [...history, tableFeedback(call)];
        await beginTableReply(table.data, finish.usage ? [{ ...finish.usage }] : []);
      }
    },
  };
}
