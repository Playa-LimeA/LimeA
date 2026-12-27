import { builtinToolInput } from '../types';
import { Image } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import { IMAGE_ERROR_CODES } from '../../../../../../shared/contracts/tools/image-read';
import { READ_ERROR_CODES } from '../../../../../../shared/contracts/tools/read';
import { FileIcon } from '../../../../components/file-icon';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

export function ReadImageRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const { view } = props;
  const result = view.result?.type === 'image-reference' ? view.result : undefined;
  const input = builtinToolInput(view);
  const filePath =
    result?.filePath ?? (input && 'file_path' in input ? input.file_path : undefined);
  const path = (filePath ?? '').replace(/\\/g, '/');
  const index = path.lastIndexOf('/');
  const reference = input && 'image_ref_id' in input ? input.image_ref_id : undefined;
  const code = view.errorCode;
  const known = [...IMAGE_ERROR_CODES, ...READ_ERROR_CODES].find((value) => value === code);
  return (
    <ToolLayout
      {...props}
      renderer="read-image"
      icon={<ScrapbookIcon fallback={Image} name="read-image" />}
      kindLabel={t('chat.tools.readImage')}
      primaryText={
        path ? (
          <>
            <FileIcon path={path} size="var(--ui-icon-sm)" />
            <span>{path.slice(index + 1)}</span>
          </>
        ) : (
          (reference ?? t('chat.tools.waitingInput'))
        )
      }
      secondaryText={
        index >= 0 ? (
          <span className="chat-tool-directory">{path.slice(0, index + 1)}</span>
        ) : undefined
      }
      title={filePath ?? reference}
      renderContent={() => (
        <>
          <ToolInput label={t('chat.tools.parameters')} input={input} rawText={view.inputText} />
          <ToolOutput
            label={t(code ? 'chat.tools.error' : 'chat.tools.result')}
            output={result}
            errorText={
              code
                ? known
                  ? t(`chat.tools.errors.${known}`)
                  : t('chat.tools.genericFailure')
                : undefined
            }
          />
        </>
      )}
    />
  );
}
