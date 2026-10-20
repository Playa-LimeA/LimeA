import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SearchSource } from '../../../../shared/contracts/tools/web-search';
import { nativeSearchObservationSchema } from '../../../../shared/contracts/tools/web-search';
import type { ChatMessagePart } from '../../../../shared/contracts/chat';
import { SiteIcon } from '../../components/site-icon';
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
  try {
    const parsed = JSON.parse(part.text) as {
      observation: unknown;
      stepId: string;
      attemptId: string | null;
    };
    const observation = nativeSearchObservationSchema.parse(parsed.observation);
    if (observation.type === 'source')
      return <SearchSources sources={[{ title: observation.title, url: observation.url }]} />;
    if (observation.state === 'completed') return null;
    const finished = parts.some((p) => {
      if (p.kind !== 'search') return false;
      try {
        const next = JSON.parse(p.text) as {
          observation: { id: string; state: string };
          stepId: string;
        };
        return (
          next.stepId === parsed.stepId &&
          next.observation.id === observation.id &&
          next.observation.state === 'completed'
        );
      } catch {
        return false;
      }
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
  } catch {
    return null;
  }
}
