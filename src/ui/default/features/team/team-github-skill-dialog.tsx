import { useImperativeHandle, useRef, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  TeamGithubSkillInstall,
  TeamGithubSkillPreview,
} from '../../../../shared/contracts/team-skills';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';

export interface TeamGithubSkillDialogHandle {
  open(url: string, draft: string): void;
}

interface Props {
  ref: Ref<TeamGithubSkillDialogHandle>;
  services: DesktopApi;
  characterId: string;
  name: string;
  onAccepted: (draft: string) => void;
}

type ReadyPreview = Extract<TeamGithubSkillPreview, { status: 'ready' }>;
type DialogState =
  | { phase: 'previewing' }
  | { phase: 'ready'; preview: ReadyPreview; draft: string; busy?: boolean }
  | { phase: 'installing'; preview: ReadyPreview; draft: string }
  | { phase: 'result'; status: TeamGithubSkillInstall };

export function TeamGithubSkillDialog({ ref, services, characterId, name, onAccepted }: Props) {
  const { t } = useTranslation('shell');
  const [state, setState] = useState<DialogState | null>(null);
  const request = useRef<{ installing: boolean } | null>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  async function open(url: string, draft: string) {
    if (request.current) return;
    const current = { installing: false };
    request.current = current;
    if (document.activeElement instanceof HTMLElement)
      restoreFocus.current = document.activeElement;
    setState({ phase: 'previewing' });
    try {
      const preview = await services.previewTeamGithubSkill({ characterId, url });
      if (request.current === current)
        setState(
          preview.status === 'ready'
            ? { phase: 'ready', preview, draft }
            : { phase: 'result', status: preview.status },
        );
    } catch {
      if (request.current === current) setState({ phase: 'result', status: 'unavailable' });
    }
  }

  useImperativeHandle(ref, () => ({ open: (url, draft) => void open(url, draft) }));

  async function confirm() {
    const current = request.current;
    if (state?.phase !== 'ready' || !current || current.installing) return;
    const { preview, draft } = state;
    current.installing = true;
    setState({ phase: 'installing', preview, draft });
    let status: TeamGithubSkillInstall;
    try {
      status = await services.confirmTeamGithubSkill({ approvalId: preview.approvalId });
    } catch {
      status = 'unavailable';
    }
    if (status === 'installed' || status === 'already-installed') onAccepted(draft);
    current.installing = false;
    if (request.current !== current) return;
    setState(
      status === 'busy'
        ? { phase: 'ready', preview, draft, busy: true }
        : { phase: 'result', status },
    );
  }

  function close() {
    if (request.current?.installing) return;
    request.current = null;
    setState(null);
  }

  const preview = state?.phase === 'ready' || state?.phase === 'installing' ? state.preview : null;
  const status = state?.phase === 'result' ? state.status : undefined;
  const installing = state?.phase === 'installing';

  return (
    <Dialog
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus.current?.focus();
          restoreFocus.current = null;
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('chat.team.githubSkill.title')}</DialogTitle>
          <DialogDescription>{t('chat.team.githubSkill.description')}</DialogDescription>
        </DialogHeader>
        {preview && (
          <dl className="grid gap-(--ui-gap-field) text-ui-base">
            {(
              [
                [t('chat.team.githubSkill.skill'), preview.name],
                [t('chat.team.githubSkill.source'), preview.source],
                [t('chat.team.githubSkill.commit'), preview.commit],
                [t('chat.team.githubSkill.member'), name],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="flex gap-3">
                <dt className="shrink-0 text-muted-foreground">{label}</dt>
                <dd className="min-w-0 wrap-anywhere">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {state?.phase === 'previewing' && <p role="status">{t('chat.team.githubSkill.loading')}</p>}
        {state?.phase === 'ready' && state.busy && (
          <p role="status">{t('chat.team.githubSkill.busy')}</p>
        )}
        {status && <p role="status">{t(`chat.team.githubSkill.${status}`)}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={installing} onClick={close}>
            {t(status ? 'chat.team.githubSkill.done' : 'chat.team.githubSkill.cancel')}
          </Button>
          {preview && (
            <Button type="button" disabled={installing} onClick={() => void confirm()}>
              {t(installing ? 'chat.team.githubSkill.installing' : 'chat.team.githubSkill.confirm')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
