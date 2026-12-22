import { searchWorldName, readSiteName } from '../../shared/games/limea-world/chat-web.ts';
import { parsePartialJson } from 'ai';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { listAssetsName, publishPostName } from '../../shared/games/limea-world/chat-post.ts';
import {
  approveProposalName,
  rejectProposalName,
  reviseProposalName,
  submitProposalName,
} from '../../shared/games/limea-world/chat-proposal.ts';
import { replyTableName } from '../../shared/games/reply-table.ts';

// 只为短回复解析有界前缀。超限、格式不明或没有增量时，等私有模型返回校验后的结果。
const previewLimit = 8192;
const hiddenTools = new Set<string>([
  replyTableName,
  listAssetsName,
  searchWorldName,
  readSiteName,
]);
const submissionNames = new Set<string>([
  publishPostName,
  submitProposalName,
  reviseProposalName,
  approveProposalName,
  rejectProposalName,
]);

async function readNote(raw: string, fromText: boolean) {
  const json = fromText ? raw.trim().replace(/^```(?:json)?\s*|```$/g, '') : raw.trimStart();
  if (!json.startsWith('{')) return;
  const { value } = await parsePartialJson(json);
  if (value && typeof value === 'object' && 'note' in value && typeof value.note === 'string') {
    const note = value.note.trim().slice(0, 360);
    if (note.isWellFormed()) return note;
  }
}

/** 只旁观私有发言的顶层 note 和兼容文本，不改变原流和最终校验。 */
export function withGameReplyPreview(
  driver: ModelDriver,
  preview: (text: string) => void,
): ModelDriver {
  let shown = '';
  return {
    ...driver,
    async *stream(input) {
      const respond = input.tools?.[0]?.name;
      const submission = input.tools?.find((tool) => submissionNames.has(tool.name))?.name;
      if (
        !input.privateTask ||
        !input.exclusiveTools ||
        input.tools?.slice(1).some((t) => !hiddenTools.has(t.name) && t.name !== submission) ||
        !respond ||
        !respond.endsWith('_respond')
      ) {
        yield* driver.stream(input);
        return;
      }
      function publish(text: string) {
        if (input.signal.aborted || text === shown) return;
        shown = text;
        try {
          preview(text);
        } catch {
          // 预览不可用时仍要正常接收模型结果。
        }
      }
      publish(''); // 私有模型纠正无效输出时重新开流，撤回上次草稿。
      let toolId: string | undefined;
      let raw: string | undefined = '';
      for await (const event of driver.stream(input)) {
        if (
          (event.type === 'tool-input-start' || event.type === 'tool-call') &&
          hiddenTools.has(event.name)
        ) {
          raw = undefined;
          publish('');
        } else if (
          event.type === 'tool-input-start' &&
          (event.name === respond || event.name === submission)
        ) {
          toolId = event.id;
          raw = '';
          publish('');
        } else if (event.type === 'tool-input-end' && event.id === toolId) {
          raw = undefined;
        } else if (
          raw !== undefined &&
          ((event.type === 'tool-input-delta' && event.id === toolId) ||
            (event.type === 'text-delta' && toolId === undefined))
        ) {
          if (raw.length + event.delta.length > previewLimit) raw = undefined;
          else {
            raw += event.delta;
            const note = await readNote(raw, toolId === undefined).catch(() => undefined);
            if (note) publish(note);
          }
        }
        yield event;
      }
    },
  };
}
