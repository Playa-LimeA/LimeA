import { z } from 'zod';

export const previewImageSchema = z.strictObject({
  dataUrl: z
    .string()
    .max(6 * 1024 * 1024)
    .regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/),
  width: z.number().int().positive().max(8192),
  height: z.number().int().positive().max(8192),
});
export type PreviewImage = z.infer<typeof previewImageSchema>;
export const messageImageInputSchema = z.strictObject({
  sessionId: z.string().min(1).max(128),
  messageId: z.string().min(1).max(128),
  source: z.string().min(1).max(4096),
  current: z.boolean().optional(),
});
export type MessageImageInput = z.infer<typeof messageImageInputSchema>;
export interface MessageImage {
  state: 'pending' | 'ready' | 'unavailable';
  source: string;
  capturedAt: number;
  path?: string;
  workspaceId?: string;
  relativePath?: string;
  size?: number;
  image?: PreviewImage;
  /** 原图尺寸；预览可能被归一化缩小，读图工具的限制按这套数值判断。 */
  sourceSize?: { width: number; height: number };
  error?: string;
}
export interface LocalImagesApi {
  getMessageImage(input: MessageImageInput): Promise<MessageImage>;
}
export interface MessageImageNavigation {
  navigationId: string;
  input: MessageImageInput;
  snapshot: MessageImage;
}
