import { z } from 'zod';
import { postAssetIds } from './post-assets.ts';
import { sanitizePostSvg } from './post-svg.ts';

export const publishPostName = 'plugin_0000000000000000_publish_post';
export const listAssetsName = 'plugin_0000000000000000_list_assets';
export const listAssetsSchema = z.strictObject({
  kind: z.enum(['image', 'prompt', 'all']).optional(),
  query: z.string().trim().max(48).optional(),
});
export type ListAssets = z.infer<typeof listAssetsSchema>;

export const postChannels = ['video', 'forum', 'shorts', 'notes', 'question'] as const;
export type PostChannel = (typeof postChannels)[number];
export const needsImage = (site: PostChannel) => site !== 'forum' && site !== 'question';

// 只有 post 内的字段可以进入公开动态，账号、日期和回执由游戏填写。
export const publicPostSchema = z
  .strictObject({
    channel: z.enum(postChannels),
    title: z.string().trim().min(1).max(64),
    text: z.string().trim().min(1).max(1200),
    // attached 仅表示玩家本轮已选图，不能由模型指定个人资产编号。
    assetId: z.enum([...postAssetIds, 'attached'] as const).optional(),
    svg: z
      .string()
      .trim()
      .max(4000)
      .refine((value) => !!sanitizePostSvg(value))
      .optional(),
  })
  .refine(({ channel, assetId, svg }) => (assetId ? !svg : !!svg || !needsImage(channel)));

export const chatPostSchema = z.strictObject({
  note: z.string().trim().min(1).max(360),
  post: publicPostSchema,
});
export type ChatPost = z.infer<typeof chatPostSchema>;
