import { randomUUID } from 'node:crypto';
import { receipt, requestComputerSchema } from '../../shared/contracts/computer-use.ts';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';

const guidance =
  '当用户要求用电脑、操作桌面应用或游戏时，先单独调用 ComputerControl，action 为 request。LimeA 按用户的电脑控制设置处理本轮授权。取得授权后直接继续本轮，不要再次询问。不可用命令、脚本、查找源码、运行原生程序等手段代替电脑控制。被拒绝后停止。';
export function declinesDesktop(content: string) {
  return /(?:不要|不用|无需|禁止|不许|别|不可|不能|不准).{0,12}(?:电脑控制|控制电脑|computer[ _-]?use)|(?:do not|don't|never) (?:use )?computer[ _-]?use/i.test(
    content,
  );
}
export function explicitDesktopIntent(content: string) {
  if (
    declinesDesktop(content) ||
    /^(?:请问|如何|怎么|为何|为什么|怎样|解释|介绍|how |why |what )|(?:功能|原理|代码|实现|设置|教程|如何|怎么).{0,12}[?？]$/i.test(
      content.trim(),
    )
  )
    return false;
  return /(?:用|通过|开启|打开|调用|启用|申请|请|帮我|使用)\s*(?:一下|你的|内置的)?\s*(?:电脑控制|控制电脑|computer[ _-]?use)|^(?:电脑控制|控制电脑|computer[ _-]?use)(?:[，,：:\s]|$)|(?:use|request)\s+computer[ _-]?use\b/i.test(
    content.trim(),
  );
}
export function computerOffer(
  content: string,
  activate: (ticket: string, signal: AbortSignal) => Promise<boolean | 'desktop'>,
) {
  let phase: 'ready' | 'requested' | 'denied' = 'ready';
  const required = explicitDesktopIntent(content);
  const definition: ToolDefinition = {
    name: 'ComputerControl',
    description: guidance,
    inputSchema: requestComputerSchema,
    async execute(input, scope) {
      requestComputerSchema.parse(input);
      if (phase !== 'ready' || scope.signal.aborted) throw Error('申请已失效');
      phase = 'requested';
      try {
        const visual = await activate(randomUUID(), scope.signal);
        return receipt(
          'observed',
          visual === 'desktop'
            ? '已授权整个桌面。请依据当前画面和窗口列表直接继续任务。'
            : visual
              ? '已授权纯视觉。请调用 ComputerScreenshot。'
              : '已授权。请先读取所选窗口。',
        );
      } catch {
        phase = 'denied';
        return receipt('not-sent', '未取得电脑控制授权，本轮已停止。');
      }
    },
  };
  function wrap(driver: ModelDriver): ModelDriver {
    return {
      ...driver,
      async *stream(input) {
        if (phase !== 'ready') throw Error('电脑授权已结束');
        if (input.contextSummary || !input.tools?.some((t) => t === definition)) {
          yield* driver.stream(input);
          return;
        }
        const hidden = new Set<string>();
        let requested = false,
          calls = 0;
        for await (const event of driver.stream({
          ...input,
          ...(required ? { exclusiveTools: true } : {}),
          interactionInstructions: [input.interactionInstructions, guidance]
            .filter(Boolean)
            .join('\n'),
        })) {
          if ('state' in event) {
            yield event;
            continue;
          }
          if (event.type === 'tool-input-start' && event.name === 'ComputerControl') {
            hidden.add(event.id);
            continue;
          }
          if (
            (event.type === 'tool-input-delta' || event.type === 'tool-input-end') &&
            hidden.has(event.id)
          )
            continue;
          if (event.type === 'tool-call') {
            calls++;
            if (event.name === 'ComputerControl') {
              if (
                calls !== 1 ||
                event.invalid ||
                !requestComputerSchema.safeParse(event.input).success
              )
                throw Error('电脑控制必须独立申请');
              requested = true;
              yield {
                type: 'tool-call',
                id: randomUUID(),
                name: 'ComputerControl',
                input: { action: 'request' },
              };
              continue;
            }
            if (requested || required || hidden.has(event.id)) throw Error('电脑控制必须独立申请');
          }
          if (event.type === 'finish' && (requested || hidden.size)) {
            const { responseMessages: _raw, ...finish } = event;
            yield finish;
            continue;
          }
          yield event;
        }
      },
    };
  }
  return { definition, required, wrap, denied: () => phase === 'denied' };
}
