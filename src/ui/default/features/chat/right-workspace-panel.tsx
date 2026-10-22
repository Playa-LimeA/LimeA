import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  FileStack,
  Globe2,
  Grid2X2,
  MessageCirclePlus,
  ScanLine,
  SquareDashedMousePointer,
  SquareTerminal,
  X,
} from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Workspace } from '../../../../shared/contracts/workspaces';
import type { FileNavigationRequest } from '../../../../shared/file-reference';

const WORKSPACE_ENTRIES = [
  { id: 'files', icon: FileStack },
  { id: 'conversation', icon: MessageCirclePlus },
  { id: 'browser', icon: Globe2 },
  { id: 'terminal', icon: SquareTerminal },
  { id: 'review', icon: ScanLine },
  { id: 'canvas', icon: SquareDashedMousePointer },
  { id: 'miniApp', icon: Grid2X2 },
] as const;

type WorkspaceEntry = (typeof WORKSPACE_ENTRIES)[number]['id'];

const loadFiles = () => import('./files/file-workspace');

export function RightWorkspacePanel({
  active = true,
  services,
  workspace,
  pendingNavigation,
  onNavigationComplete,
}: {
  active?: boolean;
  services: DesktopApi;
  workspace: Workspace | null;
  pendingNavigation: FileNavigationRequest | null;
  onNavigationComplete: (navigationId: string) => void;
}) {
  const { t } = useTranslation('shell');
  const [filesOpen, setFilesOpen] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [loadRevision, setLoadRevision] = useState(0);
  const [retryNavigation, setRetryNavigation] = useState<FileNavigationRequest | null>(null);
  const failedNavigation = useRef<FileNavigationRequest | null>(null);
  const navigation =
    pendingNavigation ??
    (retryNavigation?.workspaceId === workspace?.workspaceId ? retryNavigation : null);
  const latestNavigation = useRef(navigation);
  latestNavigation.current = navigation;
  const finishNavigation = useCallback(
    (navigationId: string) => {
      setRetryNavigation((current) => (current?.navigationId === navigationId ? null : current));
      onNavigationComplete(navigationId);
    },
    [onNavigationComplete],
  );
  useEffect(() => {
    if (active && navigation && workspace && navigation.workspaceId === workspace.workspaceId)
      setFilesOpen(true);
  }, [active, navigation, workspace]);
  const [FileWorkspace, setFileWorkspace] = useState<
    (typeof import('./files/file-workspace'))['FileWorkspace'] | null
  >(null);
  useEffect(() => {
    if (!active) return;
    let subscribed = true;
    void loadFiles()
      .then((module) => {
        if (subscribed) {
          setFileWorkspace(() => module.FileWorkspace);
          setLoadError(false);
        }
      })
      .catch(() => {
        if (!subscribed) return;
        setLoadError(true);
        const failed = latestNavigation.current;
        failedNavigation.current = failed;
        if (failed) finishNavigation(failed.navigationId);
      });
    return () => {
      subscribed = false;
    };
  }, [active, loadRevision, finishNavigation]);
  useEffect(() => {
    if (loadError && pendingNavigation) {
      failedNavigation.current = pendingNavigation;
      finishNavigation(pendingNavigation.navigationId);
    }
  }, [loadError, pendingNavigation, finishNavigation]);
  return (
    <aside aria-label={t('chat.rightPanel')} className="workspace-details">
      {filesOpen ? (
        FileWorkspace ? (
          <FileWorkspace
            key={workspace?.workspaceId ?? 'no-workspace'}
            active={active}
            onBack={() => {
              if (navigation) finishNavigation(navigation.navigationId);
              failedNavigation.current = null;
              setFilesOpen(false);
            }}
            pendingNavigation={navigation}
            onNavigationComplete={finishNavigation}
            services={services}
            workspace={workspace}
          />
        ) : (
          <div className="file-workspace">
            <header className="file-workspace-header">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (navigation) finishNavigation(navigation.navigationId);
                  failedNavigation.current = null;
                  setFilesOpen(false);
                }}
              >
                {t('files.back')}
              </Button>
            </header>
            <div className="file-workspace-loading" role="status">
              {loadError ? (
                <>
                  <span>{t('files.error')}</span>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      const failed = failedNavigation.current;
                      if (failed && failed.workspaceId === workspace?.workspaceId)
                        setRetryNavigation({ ...failed, navigationId: crypto.randomUUID() });
                      setLoadError(false);
                      setLoadRevision((revision) => revision + 1);
                    }}
                  >
                    {t('files.retry')}
                  </Button>
                </>
              ) : (
                t('files.loading')
              )}
            </div>
          </div>
        )
      ) : (
        <div className="details-launcher">
          <div className="details-launcher-content">
            <h2 className="details-launcher-heading">{t('chat.workspaceLauncher.start')}</h2>
            {active ? <WorkspaceEntries onOpenFiles={() => setFilesOpen(true)} /> : null}
          </div>
        </div>
      )}
    </aside>
  );
}

function WorkspaceEntries({ onOpenFiles }: { onOpenFiles: () => void }) {
  const { t } = useTranslation('shell');
  const [selected, setSelected] = useState<WorkspaceEntry | null>(null);
  const statusId = useId();

  return (
    <nav aria-label={t('chat.workspaceLauncher.label')} className="details-launcher-entries">
      <span className="sr-only" id={statusId}>
        {t('chat.workspaceLauncher.entryHint')}
      </span>
      {WORKSPACE_ENTRIES.map((entry) =>
        entry.id === 'files' ? (
          <Button
            className="details-launcher-entry"
            key={entry.id}
            onClick={onOpenFiles}
            onPointerEnter={() => {
              void loadFiles().catch(() => {});
            }}
            onFocus={() => {
              void loadFiles().catch(() => {});
            }}
            type="button"
            variant="ghost"
          >
            <entry.icon aria-hidden="true" className="size-icon-md" />
            <span className="details-launcher-entry-label">
              {t('chat.workspaceLauncher.files.title')}
            </span>
          </Button>
        ) : (
          <Popover
            key={entry.id}
            open={selected === entry.id}
            onOpenChange={(open) => setSelected(open ? entry.id : null)}
          >
            <PopoverTrigger asChild>
              <Button
                aria-describedby={statusId}
                className="details-launcher-entry"
                type="button"
                variant="ghost"
              >
                <entry.icon aria-hidden="true" className="size-icon-md" />
                <span className="details-launcher-entry-label">
                  {t(`chat.workspaceLauncher.${entry.id}.title`)}
                </span>
              </Button>
            </PopoverTrigger>
            <PopoverContent
              aria-label={t(`chat.workspaceLauncher.${entry.id}.title`)}
              className="details-launcher-popover"
              side="bottom"
            >
              <div className="details-launcher-popover-header">
                <span className="details-launcher-popover-title">
                  {t(`chat.workspaceLauncher.${entry.id}.title`)}
                </span>
                <PopoverPrimitive.Close asChild>
                  <Button
                    aria-label={t('chat.workspaceLauncher.close')}
                    className="details-launcher-popover-close"
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <X aria-hidden="true" className="size-icon-sm" />
                  </Button>
                </PopoverPrimitive.Close>
              </div>
              <p className="details-launcher-popover-status">{t('chat.notConnected')}</p>
              <p className="details-launcher-popover-description">
                {t(`chat.workspaceLauncher.${entry.id}.description`)}
              </p>
            </PopoverContent>
          </Popover>
        ),
      )}
    </nav>
  );
}
