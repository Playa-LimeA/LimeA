import { useState } from 'react';
import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SearchSource } from '../../../../shared/contracts/tools/web-search';
import { nativeSearchObservationSchema } from '../../../../shared/contracts/tools/web-search';
import type { ChatMessagePart } from '../../../../shared/contracts/chat';
import { SiteIcon } from '../../components/site-icon';

const VISIBLE_SOURCES = 5;

/** 解析一条持久化的原生搜索观测；格式不符时按无观测处理，不让单条坏数据影响整段消息。 */
export function readNativeSearchObservation(part: ChatMessagePart) {
  if (part.kind !== 'search') return null;
  try {
    const parsed = JSON.parse(part.text) as { observation: unknown };
    const observation = nativeSearchObservationSchema.safeParse(parsed.observation);
    return observation.success ? observation.data : null;
  } catch {
    return null;
  }
}

/** 去掉常见追踪参数后比较，既合并同一页面的重复结果，也不误删带业务参数的链接。 */
const TRACKING_PARAM = /^(?:utm_.*|ref|from|spm|scene|share|share_token|fbclid|gclid)$/i;

function sourceKey(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()])
      if (TRACKING_PARAM.test(key)) parsed.searchParams.delete(key);
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

/** 来源在流式响应里通常晚于正文到达，统一收集到回答末尾展示，不按到达顺序散落。 */
export function collectNativeSearchSources(parts: readonly ChatMessagePart[]): SearchSource[] {
  const seen = new Set<string>();
  const sources: SearchSource[] = [];
  for (const part of parts) {
    const observation = readNativeSearchObservation(part);
    if (observation?.type !== 'source') continue;
    const key = sourceKey(observation.url);
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push({ title: observation.title, url: observation.url });
  }
  return sources;
}

function sourceHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function NativeSearchSources({ sources }: { sources: readonly SearchSource[] }) {
  const { t } = useTranslation('shell');
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? sources : sources.slice(0, VISIBLE_SOURCES);
  return (
    <section className="chat-native-sources">
      <p className="chat-native-sources-title">
        <Search aria-hidden="true" className="size-icon-md" />
        <span>{t('webSearch.nativeSources')}</span>
        <span className="chat-native-sources-count">
          {t('webSearch.nativeSourcesCount', { count: sources.length })}
        </span>
      </p>
      <ol className="chat-native-sources-list">
        {visible.map((source) => (
          <li key={sourceKey(source.url)}>
            <a href={source.url} rel="noreferrer noopener" target="_blank" title={source.url}>
              <SiteIcon url={source.url} />
              <span className="chat-native-source-title">
                {source.title || sourceHost(source.url)}
              </span>
              <span className="chat-native-source-host">{sourceHost(source.url)}</span>
            </a>
          </li>
        ))}
      </ol>
      {sources.length > VISIBLE_SOURCES && (
        <button
          className="chat-native-sources-more"
          onClick={() => setExpanded(!expanded)}
          type="button"
        >
          {t(expanded ? 'webSearch.nativeSourcesCollapse' : 'webSearch.nativeSourcesExpand', {
            count: sources.length - VISIBLE_SOURCES,
          })}
        </button>
      )}
    </section>
  );
}

export function SearchSources({ sources }: { sources: readonly SearchSource[] }) {
  return (
    <ol className="web-search-sources">
      {sources.map((source, index) => (
        <li key={`${index}:${source.url}`}>
          <a href={source.url} rel="noreferrer noopener" target="_blank">
            <SiteIcon url={source.url} />
            {source.title || new URL(source.url).hostname}
          </a>
          <span className="web-search-url">{source.url}</span>
          {source.snippet && <p>{source.snippet}</p>}
        </li>
      ))}
    </ol>
  );
}

function readNativeSearchStepId(part: ChatMessagePart): string | null {
  if (part.kind !== 'search') return null;
  try {
    const parsed = JSON.parse(part.text) as { stepId?: unknown };
    return typeof parsed.stepId === 'string' ? parsed.stepId : null;
  } catch {
    return null;
  }
}

export function NativeSearchPart({
  part,
  parts,
  running,
}: {
  part: ChatMessagePart;
  parts: readonly ChatMessagePart[];
  running: boolean;
}) {
  const { t } = useTranslation('shell');
  const observation = readNativeSearchObservation(part);
  if (!observation) return null;
  if (observation.type === 'source') return null;
  if (observation.state === 'completed') return null;
  const stepId = readNativeSearchStepId(part);
  const finished = parts.some((p) => {
    const next = readNativeSearchObservation(p);
    return (
      next?.type === 'activity' &&
      next.id === observation.id &&
      next.state === 'completed' &&
      readNativeSearchStepId(p) === stepId
    );
  });
  return (
    <p className="chat-native-search">
      <Search aria-hidden="true" className="size-icon-md" />
      <span>{t('webSearch.nativeActivity')}</span>
      <span>
        {t(
          finished
            ? 'webSearch.nativeCompleted'
            : running
              ? 'webSearch.nativeRunning'
              : 'webSearch.nativeInterrupted',
        )}
      </span>
    </p>
  );
}
