import { useEffect, useId, useState } from 'react';
import { Folder, FolderPlus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ActiveConversationMode } from '../../../../shared/conversation-modes';
import {
  projectNameSchema,
  workspaceName,
  type Workspace,
} from '../../../../shared/contracts/workspaces';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import './project-editor-dialog.css';

type EditorServices = Pick<
  DesktopApi,
  'openProjectEditor' | 'closeProjectEditor' | 'pickProjectFolders' | 'saveProject'
>;

function pathKey(path: string) {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[a-z]:/i.test(normalized) || normalized.startsWith('//')
    ? normalized.toLowerCase()
    : normalized;
}

export function ProjectEditorDialog({
  project,
  services,
  mode,
  returnFocus,
  onClose,
  onSaved,
}: {
  project: Workspace | null;
  services: EditorServices;
  mode: ActiveConversationMode;
  returnFocus: HTMLElement | null;
  onClose: () => void;
  onSaved: (workspace: Workspace) => void;
}) {
  const { t } = useTranslation('shell', { keyPrefix: 'chat.projectEditor' });
  const nameId = useId();
  const [formId, setFormId] = useState('');
  const [name, setName] = useState(project ? workspaceName(project) : '');
  const [folders, setFolders] = useState<NonNullable<Workspace['folders']>>(
    project?.folders ??
      (project ? [{ path: project.root, available: project.available !== false }] : []),
  );
  const [primary, setPrimary] = useState(project?.root ?? '');
  const [busy, setBusy] = useState<'pick' | 'save' | null>(null);
  const [error, setError] = useState('');
  const [confirmOverlap, setConfirmOverlap] = useState(false);
  const [existingProject, setExistingProject] = useState<Workspace | null>(null);
  const existingPaths = project?.folders?.map(({ path }) => path) ?? [];
  const covered = existingPaths.some(
    (path) =>
      !folders.some((folder) => folder.path === path) &&
      folders.some((folder) => pathKey(path).startsWith(pathKey(folder.path) + '/')),
  );
  const canSave =
    formId &&
    !busy &&
    projectNameSchema.safeParse(name).success &&
    folders.some(({ path, available }) => path === primary && available !== false);

  useEffect(() => {
    const id = crypto.randomUUID();
    let mounted = true;
    const opened = services.openProjectEditor(id);
    void opened.then(
      () => {
        if (mounted) setFormId(id);
      },
      () => {
        if (mounted) setError(t('openError'));
      },
    );
    return () => {
      mounted = false;
      void opened.then(() => services.closeProjectEditor(id)).catch(() => {});
    };
  }, [services, t]);

  async function pick() {
    if (!formId || busy) return;
    setError('');
    setBusy('pick');
    try {
      const selected = await services.pickProjectFolders(formId);
      const known = new Set(folders.map(({ path }) => pathKey(path)));
      const added = selected.filter((path) => {
        const key = pathKey(path);
        if (known.has(key)) return false;
        known.add(key);
        return true;
      });
      const first = added[0];
      if (!first) return;
      setConfirmOverlap(false);
      setExistingProject(null);
      setFolders([...folders, ...added.map((path) => ({ path, available: true }))]);
      if (!folders.length) setPrimary(first);
      if (!name.trim()) setName(workspaceName({ root: first }));
    } catch {
      setError(t('pickError'));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!canSave) return;
    if (covered && !confirmOverlap) {
      setConfirmOverlap(true);
      return;
    }
    setError('');
    setBusy('save');
    try {
      const result = await services.saveProject(
        formId,
        existingProject
          ? {
              projectId: existingProject.workspaceId,
              revision: existingProject.revision,
              restore: true,
              name: workspaceName(existingProject),
              primary: existingProject.root,
              folders: existingProject.folders?.map(({ path }) => path) ?? [existingProject.root],
            }
          : {
              ...(project ? { projectId: project.workspaceId, revision: project.revision } : {}),
              name,
              primary,
              folders: folders.map(({ path }) => path),
            },
        mode,
      );
      if (result.status === 'existing') setExistingProject(result.workspace);
      else onSaved(result.workspace);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message.replace(/^Error invoking remote method .*?: Error: /, '')
          : t('saveError'),
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && busy !== 'save') onClose();
      }}
    >
      <DialogContent
        className="project-editor-dialog"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (returnFocus?.isConnected) {
            event.preventDefault();
            returnFocus.focus({ preventScroll: true });
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t(project ? 'edit' : 'create')}</DialogTitle>
          <DialogDescription className="sr-only">{t('help')}</DialogDescription>
        </DialogHeader>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="project-editor-close"
          aria-label={t('close')}
          disabled={busy === 'save'}
          onClick={onClose}
        >
          <X />
        </Button>
        <form
          className="project-editor-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="project-editor-field">
            <label htmlFor={nameId}>{t('name')}</label>
            <Input
              id={nameId}
              value={name}
              maxLength={120}
              placeholder={t('namePlaceholder')}
              disabled={busy === 'save'}
              onChange={(event) => {
                setExistingProject(null);
                setName(event.currentTarget.value);
              }}
            />
          </div>
          <div className="project-editor-field">
            <div className="project-editor-field-heading">
              <span>{t('folders')}</span>
            </div>
            <div className="project-editor-folder-box">
              {folders.length ? (
                <ul className="project-editor-folders">
                  {folders.map(({ path, available }) => (
                    <li key={path} className="project-editor-folder">
                      <Folder aria-hidden="true" className="size-icon-sm" />
                      <span className="project-editor-path" title={path}>
                        <span className="project-editor-folder-name">
                          {workspaceName({ root: path })}
                        </span>
                        <span className="project-editor-folder-parent" aria-hidden="true">
                          {path.replace(/[\\/][^\\/]+$/, '')}
                        </span>
                      </span>
                      {available === false && (
                        <span className="project-editor-unavailable">{t('unavailable')}</span>
                      )}
                      {path === primary ? (
                        <span className="project-editor-primary">{t('primary')}</span>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            setExistingProject(null);
                            setPrimary(path);
                          }}
                          disabled={Boolean(busy) || available === false}
                        >
                          {t('makePrimary')}
                        </Button>
                      )}
                      <Button
                        aria-label={t('remove', { path })}
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={Boolean(busy)}
                        onClick={() => {
                          setConfirmOverlap(false);
                          setExistingProject(null);
                          setFolders(folders.filter((folder) => folder.path !== path));
                          if (path === primary) setPrimary('');
                        }}
                      >
                        <X />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="project-editor-empty">
                  <Folder aria-hidden="true" className="size-icon-md" />
                  <p>{t('empty')}</p>
                  <span>{t('help')}</span>
                </div>
              )}
              <Button
                type="button"
                variant={folders.length ? 'ghost' : 'secondary'}
                size={folders.length ? 'default' : 'sm'}
                className="project-editor-add"
                disabled={!formId || Boolean(busy)}
                onClick={() => void pick()}
              >
                {folders.length > 0 && <FolderPlus aria-hidden="true" className="size-icon-sm" />}
                {t('add')}
              </Button>
            </div>
            {folders.length > 0 && !primary && (
              <p className="project-editor-note">{t('needPrimary')}</p>
            )}
            {covered && confirmOverlap && (
              <p className="project-editor-note" role="status">
                {t('overlap')}
              </p>
            )}
            {existingProject && (
              <div className="project-editor-note" role="status">
                <p>{t('existing', { name: workspaceName(existingProject) })}</p>
                {existingProject.folders?.map(({ path }) => (
                  <div key={path} className="project-editor-path-detail" title={path}>
                    {path}
                  </div>
                ))}
              </div>
            )}
            {error && (
              <p className="project-editor-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy === 'save'}
              onClick={onClose}
            >
              {t('cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!canSave}>
              {t(
                existingProject
                  ? 'useExisting'
                  : covered && confirmOverlap
                    ? 'confirmSave'
                    : project
                      ? 'save'
                      : 'createAction',
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
