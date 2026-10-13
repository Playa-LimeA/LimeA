import { lazy, type ComponentType } from 'react';
import type { ToolRendererProps } from './types';
import { FallbackRenderer } from './renderers/fallback';

// 文件图标等资源仅在工具实际出现时加载，不随空工作区入口预加载。
const ReadRenderer = lazy(() =>
  import('./renderers/read').then((module) => ({ default: module.ReadRenderer })),
);

const renderers = new Map<string, ComponentType<ToolRendererProps>>([['Read', ReadRenderer]]);

export function resolveToolRenderer(name: string): ComponentType<ToolRendererProps> {
  return renderers.get(name) ?? FallbackRenderer;
}
