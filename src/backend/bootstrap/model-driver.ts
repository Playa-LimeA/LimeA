import type { ModelDriver } from '../../harness/index.ts';
import type { ModelConnection } from '../../integrations/models/model-factory.ts';

/** 装配现有供应商适配器，核心拿到的接口不包含密钥或厂商实例。 */
export async function createModelDriver(connection: ModelConnection): Promise<ModelDriver> {
  // 沿用按需加载：单独启动存储后台不需要初始化供应商 SDK。
  const [{ createModelBinding }, { streamModelText }] = await Promise.all([
    import('../../integrations/models/model-factory.ts'),
    import('../../integrations/models/text-stream.ts'),
  ]);
  const binding = createModelBinding({
    ...connection,
    settings: connection.settings ?? { maxOutputTokens: 4096 },
  });
  return {
    async *stream(input) {
      for await (const event of streamModelText({ binding, ...input })) {
        if (event.type === 'text-delta') yield { type: 'text-delta', delta: event.delta };
        else if (event.type === 'finish') yield { type: 'finish' };
        else if (event.type === 'aborted') yield event;
        else if (event.type === 'error') yield { type: 'error', code: event.code };
      }
    },
  };
}
