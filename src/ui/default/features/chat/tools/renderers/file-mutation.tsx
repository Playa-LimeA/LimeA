import { builtinToolInput } from '../types';
import { FilePen, Pencil } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import {
  FILE_MUTATION_ERROR_CODES,
  type FileMutationResult,
} from '../../../../../../shared/contracts/tools/file-mutation';
import { READ_ERROR_CODES } from '../../../../../../shared/contracts/tools/read';
import { FileIcon } from '../../../../components/file-icon';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

function FileMutationDiffPreview({
  preview,
}: {
  preview: NonNullable<FileMutationResult['diffPreview']>;
}) {
  const { t } = useTranslation('shell');
  return (
    <div aria-label={t('chat.tools.diffPreview')} className="chat-file-diff" role="region">
      <div className="chat-file-diff-lines">
        {preview.lines.map((line, index) => (
          <div className="chat-file-diff-line" data-kind={line.kind} key={index}>
            <span aria-hidden="true" className="chat-file-diff-number">
              {line.lineNumber ?? ''}
            </span>
            <span aria-hidden="true" className="chat-file-diff-marker">
              {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ''}
            </span>
            <code>{line.text || ' '}</code>
          </div>
        ))}
      </div>
      {preview.truncated && (
        <p className="chat-file-diff-truncated" role="note">
          {t('chat.tools.diffPreviewTruncated')}
        </p>
      )}
    </div>
  );
}

function FileMutationDetails({ view }: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const errorCode = view.errorCode;
  const errorText = errorCode
    ? FILE_MUTATION_ERROR_CODES.includes(errorCode as (typeof FILE_MUTATION_ERROR_CODES)[number]) ||
      READ_ERROR_CODES.includes(errorCode as (typeof READ_ERROR_CODES)[number])
      ? (t(`chat.tools.errors.${errorCode}` as never) as string)
      : t('chat.tools.failed')
    : undefined;
  const result = view.result?.type === 'file-mutation' ? view.result : undefined;
  const preview = errorText ? undefined : result?.diffPreview;
  return (
    <>
      {preview ? (
        <FileMutationDiffPreview preview={preview} />
      ) : (
        <>
          <ToolInput
            label={t('chat.tools.parameters')}
            input={view.input}
            rawText={view.inputText || t('chat.tools.waitingInput')}
          />
          <ToolOutput
            label={t(errorText ? 'chat.tools.error' : 'chat.tools.result')}
            errorText={errorText}
            output={
              result
                ? {
                    action: t(`chat.tools.mutations.${result.action}`),
                    filePath: result.filePath,
                    bytesWritten: result.bytesWritten,
                    ...(result.replacements === undefined
                      ? {}
                      : { replacements: result.replacements }),
                    ...(result.lineChanges ? { lineChanges: result.lineChanges } : {}),
                  }
                : undefined
            }
          />
        </>
      )}
    </>
  );
}

function FileMutationRenderer(props: ToolRendererProps & { operation: 'edit' | 'write' }) {
  const { t } = useTranslation('shell');
  const rawInput = builtinToolInput(props.view);
  const input = rawInput && 'file_path' in rawInput ? rawInput : undefined;
  const path = (input?.file_path ?? '').replace(/\\/g, '/');
  const separator = path.lastIndexOf('/');
  const name = path.slice(separator + 1);
  const directory = separator >= 0 ? path.slice(0, separator + 1) : '';
  const result = props.view.result?.type === 'file-mutation' ? props.view.result : undefined;
  const label = t(`chat.tools.${props.operation}`);
  const changes = props.view.status === 'succeeded' ? result?.lineChanges : undefined;
  return (
    <ToolLayout
      {...props}
      renderer={props.operation}
      icon={
        props.operation === 'edit' ? (
          <ScrapbookIcon fallback={Pencil} name="edit-file" />
        ) : (
          <ScrapbookIcon fallback={FilePen} name="write-file" />
        )
      }
      kindLabel={label}
      changeSummary={
        changes && (changes.added > 0 || changes.removed > 0) ? (
          <>
            <span className="sr-only">{t('chat.tools.mutations.lineChanges', changes)}</span>
            {changes.added > 0 && (
              <span className="chat-tool-lines-added" aria-hidden="true">
                +{changes.added}
              </span>
            )}
            {changes.removed > 0 && (
              <span className="chat-tool-lines-removed" aria-hidden="true">
                -{changes.removed}
              </span>
            )}
          </>
        ) : undefined
      }
      primaryText={
        name ? (
          <>
            <FileIcon path={path} size="var(--ui-icon-sm)" />
            <span>{name}</span>
          </>
        ) : (
          t('chat.tools.waitingInput')
        )
      }
      secondaryText={
        directory ? <span className="chat-tool-directory">{directory}</span> : undefined
      }
      title={input?.file_path}
      renderContent={() => <FileMutationDetails {...props} />}
    />
  );
}

export function EditRenderer(props: ToolRendererProps) {
  return <FileMutationRenderer {...props} operation="edit" />;
}

export function WriteRenderer(props: ToolRendererProps) {
  return <FileMutationRenderer {...props} operation="write" />;
}
