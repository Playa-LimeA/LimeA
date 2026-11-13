import { lazy, type ComponentType } from 'react';
import type { ToolRendererProps } from './types';
import { FallbackRenderer } from './renderers/fallback';

// 文件图标等资源仅在工具实际出现时加载，不随空工作区入口预加载。
const McpRenderer = lazy(() =>
  import('./renderers/mcp').then((module) => ({ default: module.McpRenderer })),
);
const ReadRenderer = lazy(() =>
  import('./renderers/read').then((module) => ({ default: module.ReadRenderer })),
);
const ReadImageRenderer = lazy(() =>
  import('./renderers/read-image').then((module) => ({ default: module.ReadImageRenderer })),
);
const SearchRenderer = lazy(() =>
  import('./renderers/search').then((module) => ({ default: module.SearchRenderer })),
);
const EditRenderer = lazy(() =>
  import('./renderers/file-mutation').then((module) => ({ default: module.EditRenderer })),
);
const WriteRenderer = lazy(() =>
  import('./renderers/file-mutation').then((module) => ({ default: module.WriteRenderer })),
);
const WebFetchRenderer = lazy(() =>
  import('./renderers/web-fetch').then((module) => ({ default: module.WebFetchRenderer })),
);

const WebSearchRenderer = lazy(() =>
  import('./renderers/web-search').then((module) => ({ default: module.WebSearchRenderer })),
);
const SkillRenderer = lazy(() =>
  import('./renderers/skill').then((module) => ({ default: module.SkillRenderer })),
);
const AskRenderer = lazy(() =>
  import('./renderers/ask').then((module) => ({ default: module.AskRenderer })),
);
const PopQuizRenderer = lazy(() =>
  import('./renderers/pop-quiz').then((module) => ({ default: module.PopQuizRenderer })),
);
const TodoRenderer = lazy(() =>
  import('./renderers/todo').then((module) => ({ default: module.TodoRenderer })),
);
const AutomationRenderer = lazy(() =>
  import('./renderers/automation').then((module) => ({ default: module.AutomationRenderer })),
);
const CommandRenderer = lazy(() =>
  import('./renderers/command').then((module) => ({ default: module.CommandRenderer })),
);
const SubagentsRenderer = lazy(() =>
  import('./renderers/subagents').then((module) => ({ default: module.SubagentsRenderer })),
);
const KnowledgeRenderer = lazy(() =>
  import('./renderers/knowledge').then((module) => ({ default: module.KnowledgeRenderer })),
);
const ContextArchiveRenderer = lazy(() =>
  import('./renderers/context-archive').then((module) => ({
    default: module.ContextArchiveRenderer,
  })),
);
const renderers = new Map<string, ComponentType<ToolRendererProps>>([
  ['ContextArchive', ContextArchiveRenderer],
  ...[
    'KnowledgeBase',
    'KnowledgeImport',
    'KnowledgeRead',
    'KnowledgeSearch',
    'KnowledgeWritePage',
    'KnowledgeTask',
  ].map((name) => [name, KnowledgeRenderer] as [string, ComponentType<ToolRendererProps>]),
  ...['SpawnAgent', 'GetAgent', 'SendAgent', 'WaitAgents', 'StopAgent'].map(
    (name) => [name, SubagentsRenderer] as [string, ComponentType<ToolRendererProps>],
  ),
  ['Ask', AskRenderer],
  ['PopQuiz', PopQuizRenderer],
  ['Read', ReadRenderer],
  ['ReadImage', ReadImageRenderer],
  ['Glob', SearchRenderer],
  ['Grep', SearchRenderer],
  ['Edit', EditRenderer],
  ['Write', WriteRenderer],
  ['WebFetch', WebFetchRenderer],
  ['WebSearch', WebSearchRenderer],
  ['Skill', SkillRenderer],
  ['Todo', TodoRenderer],
  ['Automation', AutomationRenderer],
  ['shell', CommandRenderer],
  ['job', CommandRenderer],
]);

export function resolveToolRenderer(name: string): ComponentType<ToolRendererProps> {
  if (name.startsWith('mcp_')) return McpRenderer;
  return renderers.get(name) ?? FallbackRenderer;
}
