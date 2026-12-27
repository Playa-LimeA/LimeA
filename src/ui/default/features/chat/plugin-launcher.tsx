import { ScrapbookIcon, type ScrapbookIconSpec } from '../../components/scrapbook-icon';
import type { PluginPromptDraft } from '@limea/plugin-api/browser';
import { useEffect, useState } from 'react';
import { ArrowLeft, Gamepad2, Grid2X2, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { panelAvailableInMode, type ConversationMode } from '../../../../shared/conversation-modes';
import { type PluginPanelView } from '../../../../shared/contracts/plugin-panels';
import { subscribePluginsChanged } from '../../../../plugins/renderer/plugin-events';
import { PluginWorkspacePanel } from '../../../../plugins/renderer/workspace-panel';
import { Button } from '../../components/ui/button';
import './plugin-launcher.css';

export function PluginLauncher({
  placement,
  mode,
  services,
  sessionId,
  workspaceId,
  active,
  onManage,
  busy = false,
  characterName = null,
  autoOpenTool,
  onStartRun,
  draftId,
  onInsertPrompt,
}: {
  draftId?: string | undefined;
  onInsertPrompt?: ((prompt: PluginPromptDraft, draftId: string) => boolean) | undefined;
  busy?: boolean;
  characterName?: string | null;
  autoOpenTool?: string;
  onStartRun?: (toolName: string, message: string) => Promise<boolean>;
  placement: 'miniGame' | 'miniApp';
  mode: ConversationMode;
  services: DesktopApi;
  sessionId: string | null;
  workspaceId: string | null;
  active: boolean;
  onManage: () => void;
}) {
  const { t } = useTranslation('shell');
  const [panels, setPanels] = useState<PluginPanelView[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [selected, setSelected] = useState<string | null>(null);
  const [opened, setOpened] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let disposed = false,
      request = 0;
    const refresh = () => {
      const id = ++request;
      void services
        .getPluginSettings()
        .then((value) => {
          if (disposed || id !== request) return;
          setPanels(
            value.plugins
              .flatMap((p) => p.panels ?? [])
              .filter((p) => p.placement === placement && panelAvailableInMode(p, mode)),
          );
          setStatus('ready');
        })
        .catch(() => {
          if (!disposed && id === request) setStatus('failed');
        });
    };
    const unsubscribe = subscribePluginsChanged(refresh);
    refresh();
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [services, mode, placement, revision]);
  useEffect(() => {
    const match = panels.find((panel) => panel.tools?.some((tool) => tool.name === autoOpenTool));
    if (match) {
      setSelected(match.id);
      setOpened((value) => (value.includes(match.id) ? value : [...value, match.id]));
    }
  }, [autoOpenTool, panels]);
  const current = panels.find((p) => p.id === selected);
  const icon: ScrapbookIconSpec =
    placement === 'miniGame'
      ? { name: 'game-center', fallback: Gamepad2 }
      : { name: 'plugins', fallback: Grid2X2 };
  return (
    <section
      className="plugin-launcher"
      aria-label={t(`chat.workspaceLauncher.${placement}.title`)}
    >
      <header className="plugin-launcher-toolbar">
        {current ? (
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setSelected(null)}
              aria-label={t('pluginPanels.back')}
            >
              <ArrowLeft size={16} />
            </Button>
            <span>{current.name}</span>
          </>
        ) : (
          <span>{t(`chat.workspaceLauncher.${placement}.title`)}</span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onManage}
          aria-label={t('pluginPanels.manage')}
          title={t('pluginPanels.manage')}
        >
          <Settings2 size={16} />
        </Button>
      </header>
      {!current && (
        <div className="plugin-launcher-home">
          {status === 'loading' ? (
            <p role="status">{t('pluginPanels.loading')}</p>
          ) : status === 'failed' ? (
            <div role="alert">
              <p>{t('pluginPanels.failed')}</p>
              <Button onClick={() => setRevision((v) => v + 1)}>{t('pluginPanels.retry')}</Button>
            </div>
          ) : panels.length ? (
            <div className="plugin-launcher-grid">
              {panels.map((panel) => (
                <button
                  className="plugin-launcher-tile"
                  key={panel.id}
                  disabled={busy && !panel.tools?.some((tool) => tool.name === autoOpenTool)}
                  onClick={() => {
                    setOpened((value) => (value.includes(panel.id) ? value : [...value, panel.id]));
                    setSelected(panel.id);
                  }}
                >
                  <span className="plugin-launcher-icon">
                    {panel.icon ? (
                      <img src={new URL(panel.icon, panel.resourceBase).href} alt="" />
                    ) : (
                      <ScrapbookIcon {...icon} size={36} />
                    )}
                  </span>
                  <span>{panel.name}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="plugin-launcher-empty">
              <ScrapbookIcon {...icon} size={36} />
              <h2>{t('pluginPanels.empty')}</h2>
              <p>{t('pluginPanels.emptyDescription')}</p>
              <Button variant="outline" onClick={onManage}>
                {t('pluginPanels.add')}
              </Button>
            </div>
          )}
        </div>
      )}
      {panels
        .filter((panel) => opened.includes(panel.id))
        .map((panel) => (
          <div
            className="plugin-launcher-instance"
            hidden={current?.id !== panel.id}
            key={`${panel.id}:${panel.resourceBase}`}
          >
            <PluginWorkspacePanel
              panel={panel}
              busy={busy}
              characterName={characterName}
              {...(onStartRun ? { onStartRun } : {})}
              draftId={draftId}
              onInsertPrompt={onInsertPrompt}
              services={services}
              mode={mode}
              sessionId={sessionId}
              workspaceId={workspaceId}
              active={active && current?.id === panel.id}
            />
          </div>
        ))}
    </section>
  );
}
