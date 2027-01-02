import { writeFile } from 'node:fs/promises';
import { format } from 'prettier';
import { listModelServices } from '../../../src/application/models/model-service-catalog.ts';

// Keep this an offline publishing step. The standalone website never imports the desktop app.
const preferred = {
  alibaba: /^Qwen/,
  qwen: /^Qwen/,
  minimax: /^MiniMax/,
  bytedance: /^Seed/,
};

function examples(vendorId, options) {
  const general = options.filter(
    (model) => !/Healthcare|Legal|Preview|Highspeed/i.test(model.modelName),
  );
  const models = general.length ? general : options;
  const first = models.find((model) => preferred[vendorId]?.test(model.modelName)) ?? models[0];
  const next =
    models.find(
      (model) => model.modelFamily !== first.modelFamily && model.modelName !== first.modelName,
    ) ?? models.find((model) => model.modelName !== first.modelName);
  return next ? [first.modelName, next.modelName] : [first.modelName];
}

const providers = listModelServices()
  .map((vendor) => ({
    id: vendor.vendorId,
    name: vendor.name,
    aggregator: !!vendor.aggregator,
    channels: vendor.channels
      .filter((c) => c.runnable && c.models.length)
      .map((channel) => ({
        name: channel.name,
        examples: examples(vendor.vendorId, channel.models),
      })),
  }))
  .filter((vendor) => vendor.channels.length);
if (!providers.length) throw new Error('模型目录中没有可展示的渠道，请检查桌面端目录。');
const data = await format(JSON.stringify(providers), { parser: 'json', printWidth: 100 });
await writeFile(new URL('../src/providers.json', import.meta.url), data);
