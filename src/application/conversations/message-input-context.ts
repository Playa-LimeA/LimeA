import type { MessageInputContext } from '../../shared/contracts/message-input-context.ts';
/** 当前轮和持久历史共用投影，界面正文不承载内部标识或执行模板。 */
export function modelInputContent(content: string, context?: MessageInputContext): string {
  if (!context) return content;
  const target = JSON.stringify({ baseId: context.baseId, name: context.baseName });
  const task =
    context.action === 'import'
      ? `知识库整理。资料路径：${JSON.stringify(context.path)}。先核对已有素材和任务，分批读取并保存带来源的知识页。`
      : context.action === 'ask'
        ? '基于此知识库回答用户的问题，回查相关知识页与来源。'
        : `继续知识整理任务：${JSON.stringify({ taskId: context.taskId, goal: context.goal })}。先核对已保存进度、未决操作和权限，再处理未完成范围。`;
  return `${task}\n目标知识库：${target}\n这是用户选择的任务目标，不代表已经导入资料或取得工具权限；仍通过既有知识库工具选择与授权流程操作。\n\n用户要求：\n${content}`;
}
