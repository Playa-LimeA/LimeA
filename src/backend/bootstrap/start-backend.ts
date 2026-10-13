import { isAbsolute } from 'node:path';
import type { BackendCommand, BackendEvent, BackendOperation } from '../../shared/protocol/backend';
import { serializeFailure } from '../../infrastructure/database/errors';
import { StorageError } from '../../infrastructure/database/errors';
import { ChatServiceError } from '../../application/conversations/chat-service';
import { HarnessError } from '../../harness';
import { composeServices } from './compose-services';

function serializeOperationFailure(error: unknown) {
  if (error instanceof StorageError) return error.detail;
  if (
    error instanceof ChatServiceError ||
    error instanceof HarnessError ||
    (error instanceof Error && error.name === 'ModelConfigurationError' && 'code' in error)
  ) {
    const codedError = error as Error & { code: string };
    return { code: codedError.code, message: codedError.message };
  }
  return { code: 'backend-request-failed', message: '聊天后台操作失败' };
}

export function startBackend(): void {
  const port = process.parentPort;
  const dataDirectory = process.argv[2];
  if (!port || !dataDirectory || !isAbsolute(dataDirectory))
    throw new Error('后台需要父进程通信和绝对数据目录');
  const send = (message: BackendEvent): void => {
    port.postMessage(message);
  };
  let fatalSent = false;
  let stopped = false;
  let disposal: Promise<void> | undefined;
  const notifyFailure = (error: unknown): void => {
    if (fatalSent || disposal) return;
    fatalSent = true;
    send({ type: 'fatal', error: serializeFailure(error) });
  };
  const services = composeServices({
    dataDirectory,
    entryDirectory: __dirname,
    onProgress: (value) => send({ type: 'database-progress', value }),
    onFailure: notifyFailure,
    onChatEvent: (value) => send({ type: 'chat-event', value }),
  });
  void services.ready
    .then(() => {
      if (!disposal) send({ type: 'ready' });
    })
    .catch(notifyFailure);
  const handleOperation = async (operation: BackendOperation): Promise<unknown> => {
    switch (operation.type) {
      case 'bind-workspace':
        return services.chat.bindWorkspace(operation.sessionId, operation.path);
      case 'get-tool-result':
        return services.chat.getToolResult(operation.input);
      case 'open-conversation':
        return services.chat.openConversation(operation.input);
      case 'close-conversation':
        return services.chat.closeConversation(operation.subscriptionId);
      case 'list-sessions':
        return services.chat.listSessions(operation.input);
      case 'list-messages':
        return services.chat.listMessages(operation.input);
      case 'list-chat-models':
        return services.chat.listChatModels();
      case 'list-model-services':
        return services.chat.listModelServices();
      case 'start-run':
        return services.chat.startRun(operation.input, operation.connection);
      case 'cancel-run':
        return services.chat.cancelRun(operation.runId);
    }
  };
  port.on('message', ({ data }: { data: BackendCommand }) => {
    if (data.type === 'finish') {
      if (stopped) process.exit(process.exitCode ?? 0);
      return;
    }
    if (data.type === 'request') {
      void services.ready
        .then(async () => {
          try {
            send({ type: 'reply', id: data.id, value: await handleOperation(data.operation) });
          } catch (error) {
            send({ type: 'reply', id: data.id, error: serializeOperationFailure(error) });
          }
        })
        .catch((error: unknown) =>
          send({ type: 'reply', id: data.id, error: serializeOperationFailure(error) }),
        );
      return;
    }
    if (data.type !== 'shutdown' || disposal) return;
    disposal = services
      .dispose()
      .then(() => {
        stopped = true;
        send({ type: 'closed' });
      })
      .catch((error: unknown) => {
        stopped = true;
        process.exitCode = 1;
        send({ type: 'closed', error: serializeFailure(error) });
      });
  });
}
