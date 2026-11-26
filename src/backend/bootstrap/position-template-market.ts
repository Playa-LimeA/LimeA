import { createHash } from 'node:crypto';
import {
  positionTemplateCatalogSchema,
  positionTemplateSelectionSchema,
  type PositionTemplate,
  type PositionTemplateSelection,
  type PositionTemplateSummary,
} from '../../shared/contracts/position-template-market.ts';

const maxBytes = 1024 * 1024;
const catalogPath = 'positions/catalog.json';

export function createPositionTemplateMarket(options: {
  root: () => Promise<string>;
  download: (
    root: string,
    path: string,
    maxBytes: number,
    missingIsEmpty?: boolean,
  ) => Promise<Buffer | null>;
}) {
  async function catalog(root: string) {
    const bytes = await options.download(root, catalogPath, maxBytes, true);
    if (!bytes) return null;
    return positionTemplateCatalogSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    );
  }

  return {
    async list(): Promise<PositionTemplateSummary[] | null> {
      const data = await catalog(await options.root());
      if (!data) return null;
      return data.positions.map(({ id, name, description, sha256 }) => ({
        id,
        name,
        description,
        sha256,
      }));
    },
    async read(raw: PositionTemplateSelection): Promise<PositionTemplate> {
      const { id, sha256 } = positionTemplateSelectionSchema.parse(raw);
      const root = await options.root();
      const data = await catalog(root);
      const entry = data?.positions.find((position) => position.id === id);
      if (!entry || entry.sha256 !== sha256) throw new Error('职位模板已变化，请刷新清单');
      const bytes = await options.download(root, entry.path, maxBytes);
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== sha256)
        throw new Error('职位模板摘要不匹配');
      const prompt = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!prompt.trim()) throw new Error('职位模板正文为空');
      return { name: entry.name, prompt };
    },
  };
}
