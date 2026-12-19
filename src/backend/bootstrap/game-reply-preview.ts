import { parsePartialJson } from 'ai';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { replyTableName } from '../../shared/games/reply-table.ts';

// 只为短回复解析有界前缀。超限、格式不明或没有增量时，等私有模型返回校验后的结果。
const previewLimit = 8192;

async function readNote(raw: string, fromText: boolean) {
  const json = fromText ? raw.trim().replace(/^```(?:json)?\s*|```$/g, '') : raw.trimStart();
  if (!json.startsWith('{')) return;
  const { value } = await parsePartialJson(json);
  if (value && typeof value === 'object' && 'note' in value && typeof value.note === 'string') {
    const note = value.note.trim().slice(0, 360);
    if (note.isWellFormed()) return note;
  }
}

/** 只旁观私有 respond 的参数和兼容文本，不改变原流和最终校验。 */
export function withGameReplyPreview(
  driver: ModelDriver,
  preview: (text: string) => void,
): ModelDriver {
  let shown = '';
  return {
    ...driver,
    async *stream(input) {
      const respond = input.tools?.[0]?.name;
      if (
        !input.privateTask ||
        !input.exclusiveTools ||
        !(
          input.tools?.length === 1 ||
          (input.tools?.length === 2 && input.tools[1]?.name === replyTableName)
        ) ||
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
          event.name === replyTableName
        ) {
          raw = undefined;
          publish('');
        } else if (event.type === 'tool-input-start' && event.name === respond) {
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
