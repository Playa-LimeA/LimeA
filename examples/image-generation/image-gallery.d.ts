import type { ReactElement } from 'react';
export { ImageGeneration } from 'devignerui';
export interface GalleryItem {
  id: string | number;
  status: 'generating' | 'refining' | 'complete' | 'error';
  name: string;
  ratio: number;
  source?: string;
  notice?: string;
}
export function ImageGallery(props: {
  items: GalleryItem[];
  initialIndex?: number;
  selection?: { id: GalleryItem['id'] } | undefined;
  onSelect?: (index: number) => void;
  labels?: Record<
    | 'gallery'
    | 'carousel'
    | 'preview'
    | 'previous'
    | 'next'
    | 'select'
    | 'generating'
    | 'refining'
    | 'complete'
    | 'error',
    string
  >;
}): ReactElement | null;
