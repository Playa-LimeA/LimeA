import { parseArgs } from 'node:util';
import {
  createModelBinding,
  getOfferingsOfProvider,
  ModelConfigurationError,
  streamModelText,
} from '../out/integrations/models/index.js';

function readOptions() {
  try {
    return parseArgs({
      options: {
        list: { type: 'boolean', default: false },
        prompt: { type: 'string', default: '请只回复一个字：好' },
      },
    }).values;
  } catch {
    // 无效命令行也不回显原始参数，避免用户误把密钥当成参数。
    console.error('参数无效。用 --list 查看模型，或用 --prompt 指定测试消息。');
    process.exitCode = 1;
    return null;
  }
}

async function main() {
  const options = readOptions();
  if (!options) return;
  const offerings = getOfferingsOfProvider('deepseek').filter(
    (record) => record.lifecycle === 'active',
  );
  if (options.list) {
    for (const offering of offerings) console.log(`${offering.apiModelId}\t${offering.id}`);
    return;
  }
  const apiKey = process.env.DEEPSEEK_API_KEY;
  const modelId = process.env.DEEPSEEK_MODEL;
  if (!apiKey?.trim() || !modelId?.trim()) {
    console.error(
      '请在 .env.local 配置 DEEPSEEK_API_KEY 和 DEEPSEEK_MODEL；用 --list 查看目录中的调用模型名。',
    );
    process.exitCode = 1;
    return;
  }
  const offering = offerings.find((record) => record.apiModelId === modelId.trim());
  if (!offering) {
    console.error('配置的模型不在当前 DeepSeek 可用目录中，请用 --list 核对调用模型名。');
    process.exitCode = 1;
    return;
  }
  const controller = new AbortController();
  const onInterrupt = () => controller.abort();
  process.on('SIGINT', onInterrupt);
  try {
    const baseURL = process.env.DEEPSEEK_BASE_URL?.trim();
    const binding = createModelBinding({
      offeringId: offering.id,
      apiKey,
      ...(baseURL ? { baseURL } : {}),
      settings: { maxOutputTokens: 1024 },
    });
    let hasText = false;
    for await (const event of streamModelText({
      binding,
      messages: [{ role: 'user', content: options.prompt }],
      signal: controller.signal,
    })) {
      if (event.type === 'text-delta') {
        process.stdout.write(event.delta);
        hasText = true;
      } else if (event.type === 'finish') {
        if (hasText) process.stdout.write('\n');
        console.log(`结束原因：${event.finishReason}；用量：${JSON.stringify(event.usage)}`);
      } else if (event.type === 'aborted') {
        if (hasText) process.stdout.write('\n');
        console.error(event.reason === 'timeout' ? '调用超时。' : '调用已取消。');
        process.exitCode = event.reason === 'timeout' ? 1 : 130;
      } else if (event.type === 'error') {
        if (hasText) process.stdout.write('\n');
        console.error(
          `调用失败：${event.code}${event.statusCode === undefined ? '' : `（HTTP ${event.statusCode}）`}`,
        );
        process.exitCode = 1;
      }
    }
  } catch (error) {
    if (error instanceof ModelConfigurationError) {
      console.error(`配置无效：${error.code}；字段：${error.fields.join(', ')}`);
    } else {
      console.error('验证入口执行失败，请检查构建产物与运行环境。');
    }
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', onInterrupt);
  }
}

await main();
