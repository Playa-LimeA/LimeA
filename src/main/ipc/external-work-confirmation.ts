import { createHash, randomUUID } from 'node:crypto';
import { app } from 'electron';
import type { BrowserWindow } from 'electron';
import { EXTERNAL_AGENTS } from '../../shared/contracts/external-agents';
import type { ExternalTeamWorkSelection } from '../../shared/contracts/team-work';
import { reviewIsolatedRequest } from './connection-request-review';

export interface ExternalWorkLaunchConfirmation {
  selection: ExternalTeamWorkSelection;
  root: string;
  revision: number;
  executable: string;
}

export function createExternalWorkConfirmation() {
  const requests = new Map<
    string,
    {
      digest: string;
      expires: number;
      confirmed: Promise<string>;
    }
  >();
  return function confirm(
    window: BrowserWindow,
    request: {
      target: string;
      key: string;
      content: string;
      launch: ExternalWorkLaunchConfirmation;
    },
  ): Promise<string> {
    const key = window.webContents.id + ':' + request.target + ':' + request.key;
    const digest = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const now = Date.now();
    for (const [knownKey, known] of requests) if (known.expires < now) requests.delete(knownKey);
    const previous = requests.get(key);
    if (previous) {
      if (previous.digest !== digest)
        throw Object.assign(new Error('external-work-confirmation-invalid'), {
          code: 'external-work-confirmation-invalid',
        });
      return previous.confirmed;
    }
    if (requests.size >= 256)
      throw Object.assign(new Error('external-work-confirmation-invalid'), {
        code: 'external-work-confirmation-invalid',
      });
    const engine = EXTERNAL_AGENTS.find(({ id }) => id === request.launch.selection.agentId)?.name;
    if (!engine) throw new Error('external-work-confirmation-invalid');
    const zh = app.getLocale().startsWith('zh');
    const expires = now + 300_000;
    const confirmed = reviewIsolatedRequest({
      parent: window,
      title: zh
        ? '允许 ' + engine + ' 本轮使用完全访问？'
        : 'Allow full access for ' + engine + ' on this turn?',
      introduction: zh
        ? '外部进程以当前系统用户运行，可访问该用户能访问的项目外文件与网络。'
        : 'The agent runs as the current system user and can access files outside the project and the network.',
      requestText: [
        (zh ? '工作项目' : 'Project') + '\n' + request.launch.root,
        (zh ? '本地程序' : 'Executable') + '\n' + request.launch.executable,
        (zh ? '发送正文' : 'Message') + '\n' + request.content,
      ].join('\n\n'),
      confirmLabel: zh ? '允许本次' : 'Allow this turn',
      locale: zh ? 'zh-CN' : 'en-US',
      expiresAt: expires,
    }).then((decision) => {
      if (decision !== 'allow' || window.isDestroyed())
        throw Object.assign(new Error('external-work-confirmation-cancelled'), {
          code: 'external-work-confirmation-cancelled',
        });
      return randomUUID();
    });
    const item = { digest, expires, confirmed };
    requests.set(key, item);
    void confirmed.catch(() => {
      if (requests.get(key) === item) requests.delete(key);
    });
    return confirmed;
  };
}
