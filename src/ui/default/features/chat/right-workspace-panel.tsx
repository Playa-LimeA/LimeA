import { useState } from 'react';
import { Bot, Code2, Globe2, GitCompareArrows, UsersRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';

type DetailTab = 'files' | 'agents' | 'browser';

export function RightWorkspacePanel() {
  const { t } = useTranslation('shell');
  const [tab, setTab] = useState<DetailTab>('files');

  const content =
    tab === 'files'
      ? {
          icon: <Code2 className="size-icon-lg" />,
          title: t('chat.filePreviewTitle'),
          description: t('chat.filePreviewEmpty'),
          note: t('chat.filePreviewReadOnly'),
        }
      : tab === 'agents'
        ? {
            icon: <UsersRound className="size-icon-lg" />,
            title: t('chat.subagentTab'),
            description: t('chat.subagentEmpty'),
            note: '',
          }
        : {
            icon: <Globe2 className="size-icon-lg" />,
            title: t('chat.browserTab'),
            description: t('chat.browserPending'),
            note: '',
          };

  return (
    <aside aria-label={t('chat.rightPanel')} className="workspace-details">
      <div className="details-header">
        <div aria-label={t('chat.rightPanel')} className="details-tabs" role="tablist">
          <button
            aria-selected={tab === 'files'}
            className="details-tab"
            data-active={tab === 'files'}
            onClick={() => setTab('files')}
            role="tab"
            type="button"
          >
            <Code2 aria-hidden="true" className="size-icon-sm" />
            {t('chat.fileTab')}
          </button>
          <button
            aria-selected={tab === 'agents'}
            className="details-tab"
            data-active={tab === 'agents'}
            onClick={() => setTab('agents')}
            role="tab"
            type="button"
          >
            <UsersRound aria-hidden="true" className="size-icon-sm" />
            {t('chat.subagentTab')}
          </button>
          <button
            aria-selected={tab === 'browser'}
            className="details-tab"
            data-active={tab === 'browser'}
            onClick={() => setTab('browser')}
            role="tab"
            type="button"
          >
            <Globe2 aria-hidden="true" className="size-icon-sm" />
            {t('chat.browserTab')}
          </button>
        </div>
      </div>
      <div className="details-body" role="tabpanel">
        {tab === 'files' && (
          <div className="details-preview-path">
            <GitCompareArrows aria-hidden="true" className="size-icon-sm" />
            {t('chat.previewOnly')}
          </div>
        )}
        <div className="details-empty">
          <span aria-hidden="true" className="details-empty-icon">
            {content.icon}
          </span>
          <span className="details-empty-title">{content.title}</span>
          <span className="details-empty-description">{content.description}</span>
          {content.note && (
            <span className="details-empty-note">
              <Bot aria-hidden="true" className="size-icon-xs" />
              {content.note}
            </span>
          )}
        </div>
      </div>
    </aside>
  );
}
