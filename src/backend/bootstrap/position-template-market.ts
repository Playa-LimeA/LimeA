import { createHash } from 'node:crypto';
import {
  positionTemplateCatalogSchema,
  positionTemplateCategoriesSchema,
  positionTemplateSelectionSchema,
  type PositionTemplate,
  type PositionTemplateListing,
  type PositionTemplateSelection,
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

  async function categories(root: string) {
    const bytes = await options.download(root, 'positions/categories.json', maxBytes, true);
    if (!bytes) return [];
    return positionTemplateCategoriesSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    ).categories;
  }

  return {
    async list(): Promise<PositionTemplateListing | null> {
      const root = await options.root();
      const [data, groups] = await Promise.all([catalog(root), categories(root).catch(() => [])]);
      if (!data) return null;

      const categoryByPosition = new Map<string, string>(
        groups.flatMap(({ id, positionIds }) =>
          positionIds.map((positionId) => [positionId, id] as const),
        ),
      );
      const items = data.positions.map(({ id, name, description, sha256 }) => {
        const categoryId = categoryByPosition.get(id);
        return { id, name, description, sha256, ...(categoryId && { categoryId }) };
      });
      const visibleCategories = new Set(items.map(({ categoryId }) => categoryId));
      return {
        items,
        categories: groups
          .filter(({ id }) => visibleCategories.has(id))
          .map(({ id, name }) => ({ id, name })),
      };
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
