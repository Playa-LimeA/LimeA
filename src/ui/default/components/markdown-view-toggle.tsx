import { CodeXml, Eye } from 'lucide-react';
import { ToggleGroup } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/button';

export function MarkdownViewToggle({
  value,
  onValueChange,
  label,
  className,
  disabled,
}: {
  value: 'preview' | 'code' | '';
  onValueChange: (value: 'preview' | 'code') => void;
  label?: string;
  className?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation('shell');
  return (
    <ToggleGroup.Root
      aria-label={label ?? t('files.markdownView')}
      className={`file-view-toggle${className ? ` ${className}` : ''}`}
      type="single"
      disabled={disabled ?? false}
      onValueChange={(next) => {
        if (next === 'preview' || next === 'code') onValueChange(next);
      }}
      value={value}
    >
      <ToggleGroup.Item asChild value="preview">
        <Button className="file-view-toggle-button" size="xs" variant="ghost">
          <Eye aria-hidden="true" className="size-icon-sm" />
          {t('files.previewMode')}
        </Button>
      </ToggleGroup.Item>
      <ToggleGroup.Item asChild value="code">
        <Button className="file-view-toggle-button" size="xs" variant="ghost">
          <CodeXml aria-hidden="true" className="size-icon-sm" />
          {t('files.codeMode')}
        </Button>
      </ToggleGroup.Item>
    </ToggleGroup.Root>
  );
}
