import type { ImageReadInput, ImageReadResult } from '../../shared/contracts/tools/image-read.ts';
import type { ToolScope } from './tool.ts';

export interface ImageReader {
  read(input: ImageReadInput, scope: ToolScope): Promise<ImageReadResult>;
}
