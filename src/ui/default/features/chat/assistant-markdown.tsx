import { lazy, type ComponentProps } from 'react';

type MarkdownComponent =
  (typeof import('../../components/ai-elements/content'))['AssistantMarkdown'];
let loaded: MarkdownComponent | undefined;
let loading: Promise<MarkdownComponent> | undefined;

export function preloadAssistantMarkdown(): Promise<MarkdownComponent> {
  return (loading ??= import('../../components/ai-elements/content').then((module) => {
    loaded = module.AssistantMarkdown;
    return loaded;
  }));
}

const LazyMarkdown = lazy(() =>
  preloadAssistantMarkdown().then((defaultExport) => ({ default: defaultExport })),
);

/** 已预取的组件直接渲染，避免首次 lazy 挂载仍进入异步占位。 */
export function AssistantMarkdown(props: ComponentProps<MarkdownComponent>) {
  const Component = loaded ?? LazyMarkdown;
  return <Component {...props} />;
}
