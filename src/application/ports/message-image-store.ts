import type { MessageImage, MessageImageInput } from '../../shared/contracts/local-images.ts';

export interface MessageImageStore {
  getSavedMessageImage(input: MessageImageInput): Promise<MessageImage | null>;
  saveMessageImage(input: MessageImageInput & { value: MessageImage }): Promise<void>;
  findReadableImage(input: { sessionId: string; path: string }): Promise<boolean>;
}
