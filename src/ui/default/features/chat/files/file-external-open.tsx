import { useEffect, useState, useSyncExternalStore } from 'react';
import { Check, ChevronDown, FolderOpen, SquareCode } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type {
  ExternalFileApplication,
  FileExternalOpenIcons,
} from '../../../../../shared/contracts/files';
import { Button } from '../../../components/ui/button';

const STORAGE_KEY = 'limea.files.external-open-app';
const listeners = new Set<() => void>();
let preferredApplication: ExternalFileApplication | undefined;
let nextOpen = 0;
let lastSuccessfulOpen = 0;

function getPreferredApplication(): ExternalFileApplication {
  if (!preferredApplication) {
    try {
      preferredApplication =
        localStorage.getItem(STORAGE_KEY) === 'vscode' ? 'vscode' : 'file-manager';
    } catch {
      preferredApplication = 'file-manager';
    }
  }
  return preferredApplication;
}

function subscribePreference(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function rememberApplication(application: ExternalFileApplication) {
  preferredApplication = application;
  try {
    localStorage.setItem(STORAGE_KEY, application);
  } catch {
    // 存储不可用时仍在本窗口保留本次选择。
  }
  for (const listener of listeners) listener();
}

const choices = ['file-manager', 'vscode'] as const;

export function FileExternalOpen({
  directory,
  ready,
  pending,
  errorId,
  getExternalOpenIcons,
  open,
}: {
  directory: boolean;
  ready: boolean;
  pending: boolean;
  errorId?: string | undefined;
  getExternalOpenIcons?: (() => Promise<FileExternalOpenIcons>) | undefined;
  open: (application: ExternalFileApplication) => Promise<boolean>;
}) {
  const { t } = useTranslation('shell');
  const selection = useSyncExternalStore(subscribePreference, getPreferredApplication);
  const [icons, setIcons] = useState<FileExternalOpenIcons>({});
  useEffect(() => {
    if (!getExternalOpenIcons) return;
    let active = true;
    void getExternalOpenIcons()
      .then((result) => {
        if (active) setIcons(result);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [getExternalOpenIcons]);
  const platform = navigator.userAgent;
  const mac = platform.includes('Macintosh');
  const manager = t(
    platform.includes('Windows')
      ? 'files.externalOpen.explorer'
      : mac
        ? 'files.externalOpen.finder'
        : 'files.externalOpen.fileManager',
  );
  const applicationNames = { 'file-manager': manager, vscode: t('files.externalOpen.vscode') };
  const folderAction = mac ? 'files.externalOpen.revealFolder' : 'files.externalOpen.managerFolder';
  const labels = {
    'file-manager': t(directory ? folderAction : 'files.externalOpen.managerFile', {
      manager,
    }),
    vscode: t(directory ? 'files.externalOpen.vscodeFolder' : 'files.externalOpen.vscodeFile'),
  };
  const menuLabel = t(directory ? 'files.externalOpen.menuFolder' : 'files.externalOpen.menuFile');
  const SelectedIcon = selection === 'vscode' ? SquareCode : FolderOpen;
  const selectedIcon = icons[selection];
  async function select(application: ExternalFileApplication) {
    if (!ready || pending) return;
    const sequence = ++nextOpen;
    if ((await open(application)) && sequence > lastSuccessfulOpen) {
      lastSuccessfulOpen = sequence;
      rememberApplication(application);
    }
  }
  return (
    <div className="file-external-open" aria-busy={pending || undefined}>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="file-external-open-primary"
        aria-label={labels[selection]}
        aria-describedby={errorId}
        aria-disabled={pending || undefined}
        title={labels[selection]}
        disabled={!ready}
        onClick={() => void select(selection)}
      >
        {selectedIcon ? (
          <img src={selectedIcon} alt="" className="size-icon-sm object-contain" />
        ) : (
          <SelectedIcon aria-hidden="true" className="size-icon-sm" />
        )}
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            className="file-external-open-trigger"
            aria-label={menuLabel}
            title={menuLabel}
            disabled={!ready}
          >
            <ChevronDown aria-hidden="true" className="size-icon-xs" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="file-external-open-menu"
            align="end"
            sideOffset={5}
            collisionPadding={8}
          >
            <DropdownMenu.RadioGroup value={selection}>
              {choices.map((application) => (
                <DropdownMenu.RadioItem
                  key={application}
                  className="file-external-open-option"
                  value={application}
                  disabled={!ready || pending}
                  onSelect={() => void select(application)}
                >
                  {icons[application] ? (
                    <img src={icons[application]} alt="" className="size-icon-sm object-contain" />
                  ) : (
                    <span aria-hidden="true" className="size-icon-sm" />
                  )}
                  <span>{applicationNames[application]}</span>
                  <DropdownMenu.ItemIndicator>
                    <Check aria-hidden="true" className="size-icon-xs" />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}
