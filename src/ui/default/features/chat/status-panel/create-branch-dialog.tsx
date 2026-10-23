import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { gitErrorMessage } from './git-error';
import type { GitBranchActions } from './git-actions-types';

/**
 * 创建并检出新分支。
 *
 * 用固定在工作区里的弹窗而不是浮层内的内联输入：分支名通常带 `feature/xxx` 这种前缀，
 * 挤在 16rem 宽的浮层里只能看到几个字，输入体验很差。
 *
 * 弹窗 portal 到工作区容器（与「我的信息」同一套口径），不会被后续浏览器 webview 盖住。
 */
export function CreateBranchDialog({
  actions,
  container,
  onClose,
  open,
  workspaceRoot,
}: {
  actions: GitBranchActions;
  container: HTMLElement | null | undefined;
  onClose: () => void;
  open: boolean;
  workspaceRoot: string;
}) {
  const { t } = useTranslation('shell');
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName('');
    setError(null);
    setPending(false);
  }, [open]);

  if (!open || !container) return null;

  const submit = async () => {
    const branch = name.trim();
    if (!branch || pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await actions.switch({ workspaceRoot, branch, create: true });
      actions.onStatus(result.status);
      if (!result.ok) {
        setError(gitErrorMessage(t, result));
        return;
      }
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <DialogPrimitive.Root open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Overlay className="session-status-dialog-overlay" />
        <DialogPrimitive.Content
          aria-describedby="session-status-create-branch-desc"
          className="session-status-dialog"
        >
          <header className="session-status-dialog-header">
            <DialogPrimitive.Title className="session-status-dialog-title">
              {t('chat.statusPanel.createBranchTitle')}
            </DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <button
                aria-label={t('chat.statusPanel.cancel')}
                className="session-status-icon-button"
                type="button"
              >
                <X className="size-icon-md" aria-hidden="true" />
              </button>
            </DialogPrimitive.Close>
          </header>

          <DialogPrimitive.Description
            className="session-status-dialog-description"
            id="session-status-create-branch-desc"
          >
            {t('chat.statusPanel.createBranchDesc')}
          </DialogPrimitive.Description>

          <form
            className="session-status-dialog-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="session-status-dialog-label" htmlFor="session-status-branch-name">
              {t('chat.statusPanel.branchNameLabel')}
            </label>
            <input
              autoFocus
              className="session-status-dialog-input"
              id="session-status-branch-name"
              onChange={(event) => setName(event.target.value)}
              placeholder={t('chat.statusPanel.branchNamePlaceholder')}
              value={name}
            />
            <p className="session-status-dialog-hint">{t('chat.statusPanel.createBranchHint')}</p>
            {error && (
              <p className="session-status-commit-error" role="alert">
                {error}
              </p>
            )}

            <div className="session-status-dialog-actions">
              <button className="session-status-dialog-button" onClick={onClose} type="button">
                {t('chat.statusPanel.cancel')}
              </button>
              <button
                className="session-status-dialog-button"
                data-variant="primary"
                disabled={pending || !name.trim()}
                type="submit"
              >
                {t('chat.statusPanel.createAndSwitch')}
              </button>
            </div>
          </form>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
