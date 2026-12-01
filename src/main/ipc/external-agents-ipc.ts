import { app, dialog, ipcMain } from 'electron';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import type { ExternalApprovalReview } from '../../application/ports/external-work-store';
import { DESKTOP_IPC } from '../../shared/protocol/desktop-ipc';
import { EXTERNAL_AGENTS, externalAgentIdSchema } from '../../shared/contracts/external-agents';
import { teamMemberId } from '../../shared/contracts/team-messaging';
import type { BackendOperation } from '../../shared/protocol/backend';
import { z } from 'zod';
import { reviewIsolatedRequest } from './connection-request-review';

export function registerExternalAgentsIpc(options: {
  backend: { request<T>(request: BackendOperation): Promise<T> };
  assertMainFrame(event: IpcMainInvokeEvent): void;
  window(): BrowserWindow | null | undefined;
}): () => void {
  const channels = [
    DESKTOP_IPC.getExternalWorkState,
    DESKTOP_IPC.reviewExternalWorkApproval,
    DESKTOP_IPC.getExternalAgents,
    DESKTOP_IPC.chooseExternalAgentExecutable,
    DESKTOP_IPC.refreshExternalAgent,
    DESKTOP_IPC.clearExternalAgentExecutable,
    DESKTOP_IPC.getTeamWorkAgent,
    DESKTOP_IPC.setTeamWorkAgent,
  ];
  ipcMain.handle(DESKTOP_IPC.getExternalWorkState, (event, raw: unknown) => {
    options.assertMainFrame(event);
    const sessionId = z.string().min(1).max(128).parse(raw);
    return options.backend.request({ type: 'get-external-work-state', sessionId });
  });
  ipcMain.handle(DESKTOP_IPC.reviewExternalWorkApproval, async (event, raw: unknown) => {
    options.assertMainFrame(event);
    const approvalId = z.string().uuid().parse(raw);
    const pending = await options.backend.request<ExternalApprovalReview | null>({
      type: 'get-external-work-approval',
      approvalId,
    });
    const parent = options.window();
    if (!parent || pending?.state !== 'pending' || pending.expiresAt <= Date.now()) return;
    const engine = EXTERNAL_AGENTS.find(({ id }) => id === pending.agentId)?.name;
    if (!engine || !pending.workspaceRoot) return;
    const zh = app.getLocale().startsWith('zh');
    options.assertMainFrame(event);
    const decision = await reviewIsolatedRequest({
      parent,
      title: zh ? engine + ' 请求操作审批' : engine + ' requests approval',
      introduction: zh
        ? '核对该项目及智能体请求的操作。'
        : 'Review the project and the action requested by the agent.',
      requestText: [
        (zh ? '工作项目' : 'Project') + '\n' + pending.workspaceRoot,
        (zh ? '请求的操作' : 'Requested action') + '\n' + pending.summary,
      ].join('\n\n'),
      confirmLabel: zh ? '允许一次' : 'Allow once',
      declineLabel: zh ? '拒绝' : 'Deny',
      locale: zh ? 'zh-CN' : 'en-US',
      expiresAt: pending.expiresAt,
    });
    if (!decision || parent.isDestroyed()) return;
    options.assertMainFrame(event);
    await options.backend.request({
      type: 'decide-external-work-approval',
      approvalId,
      generation: pending.generation,
      digest: pending.digest,
      decision,
    });
  });
  ipcMain.handle(DESKTOP_IPC.getExternalAgents, (event) => {
    options.assertMainFrame(event);
    return options.backend.request({ type: 'external-agent-settings', action: 'list' });
  });
  ipcMain.handle(DESKTOP_IPC.chooseExternalAgentExecutable, async (event, raw: unknown) => {
    options.assertMainFrame(event);
    const engine = externalAgentIdSchema.parse(raw);
    const parent = options.window();
    if (!parent) return null;
    const selected = await dialog.showOpenDialog(parent, {
      properties: ['openFile'],
      filters: [{ name: 'Executable', extensions: ['exe', 'ps1'] }],
    });
    if (selected.canceled || !selected.filePaths[0] || parent.isDestroyed()) return null;
    options.assertMainFrame(event);
    const zh = app.getLocale().startsWith('zh');
    const { response } = await dialog.showMessageBox(parent, {
      type: 'warning',
      message: zh
        ? '信任并运行此本地程序进行检测？'
        : 'Trust and run this local program to check it?',
      detail: selected.filePaths[0],
      buttons: zh ? ['取消', '信任并检测'] : ['Cancel', 'Trust and check'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1 || parent.isDestroyed()) return null;
    options.assertMainFrame(event);
    return options.backend.request({
      type: 'external-agent-settings',
      action: 'select',
      engine,
      executable: selected.filePaths[0],
    });
  });
  for (const [channel, action] of [
    [DESKTOP_IPC.refreshExternalAgent, 'refresh'],
    [DESKTOP_IPC.clearExternalAgentExecutable, 'clear'],
  ] as const) {
    ipcMain.handle(channel, (event, raw: unknown) => {
      options.assertMainFrame(event);
      const engine = externalAgentIdSchema.parse(raw);
      return options.backend.request({ type: 'external-agent-settings', action, engine });
    });
  }
  ipcMain.handle(DESKTOP_IPC.getTeamWorkAgent, (event, raw: unknown) => {
    options.assertMainFrame(event);
    return options.backend.request({
      type: 'get-team-work-agent',
      characterId: teamMemberId.parse(raw),
    });
  });
  ipcMain.handle(DESKTOP_IPC.setTeamWorkAgent, (event, raw: unknown) => {
    options.assertMainFrame(event);
    const input = z
      .object({ characterId: teamMemberId, agentId: externalAgentIdSchema.nullable() })
      .strict()
      .parse(raw);
    return options.backend.request({ type: 'set-team-work-agent', ...input });
  });

  return () => {
    for (const channel of channels) ipcMain.removeHandler(channel);
  };
}
