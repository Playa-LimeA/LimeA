import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react';
import { Ellipsis, Sparkle } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { Button } from '../../components/ui/button';

export function TeamSkillLibrary({
  services,
  characterId,
  sessionId,
}: {
  services: DesktopApi;
  characterId: string;
  sessionId: string | undefined;
}) {
  const { t } = useTranslation('shell');
  const [names, setNames] = useState<string[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [removeFailed, setRemoveFailed] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [revision, nextRevision] = useReducer((value: number) => value + 1, 0);
  const requestGeneration = useRef(0);
  const container = useRef<HTMLElement>(null);
  const headingId = useId();
  const refresh = useCallback(() => {
    requestGeneration.current++;
    nextRevision();
  }, []);

  useEffect(() => {
    if (removing) return;
    let current = true;
    const generation = requestGeneration.current;
    void services.listTeamSkills(characterId).then(
      (items) => {
        if (!current || generation !== requestGeneration.current) return;
        setNames(items);
        setLoadFailed(false);
      },
      () => {
        if (!current || generation !== requestGeneration.current) return;
        setLoadFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [characterId, services, sessionId, revision, removing]);

  useEffect(() => {
    return services.onChatEvent((event) => {
      if (
        (event.type === 'team-skills-changed' && event.characterId === characterId) ||
        ((event.type === 'run-finished' || event.type === 'run-unconfirmed') &&
          event.sessionId === sessionId)
      )
        refresh();
    });
  }, [characterId, services, sessionId, refresh]);

  async function remove(name: string) {
    requestGeneration.current++;
    setRemoving(true);
    setRemoveFailed(null);
    try {
      const items = await services.removeTeamSkill({ characterId, name });
      const holder = container.current;
      const focused = holder?.ownerDocument.activeElement;
      if (focused?.getAttribute('data-skill-action') === name && holder?.contains(focused))
        holder.focus();
      setNames(items);
      setLoadFailed(false);
    } catch {
      setRemoveFailed(name);
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section ref={container} tabIndex={-1} aria-labelledby={headingId} className="team-skills">
      <h2 id={headingId}>{t('chat.team.installedSkills')}</h2>
      {names === null && !loadFailed && (
        <p className="team-library-empty" role="status">
          {t('chat.team.loadingSkills')}
        </p>
      )}
      {names?.length === 0 && !loadFailed && (
        <div className="team-library-empty team-skill-empty">
          <ScrapbookIcon name="skill" fallback={Sparkle} aria-hidden="true" />
          <span>{t('chat.team.emptySkills')}</span>
          <span>{t('chat.team.emptySkillsHint')}</span>
        </div>
      )}
      {names && names.length > 0 && (
        <ul className="team-skill-list">
          {names.map((name) => (
            <li key={name}>
              <ScrapbookIcon name="skill" fallback={Sparkle} aria-hidden="true" />
              <span className="team-roster-name">{name}</span>
              <DropdownMenu.Root modal={false}>
                <DropdownMenu.Trigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="team-skill-action"
                    aria-label={t('chat.team.skillActions', { name })}
                    data-skill-action={name}
                  >
                    <Ellipsis aria-hidden="true" />
                  </Button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content className="sidebar-menu-content" align="end" sideOffset={5}>
                    <DropdownMenu.Item
                      className="sidebar-menu-item"
                      disabled={removing}
                      onSelect={() => void remove(name)}
                    >
                      {t('chat.team.removeSkill')}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </li>
          ))}
        </ul>
      )}
      {loadFailed && (
        <Button variant="ghost" size="sm" type="button" onClick={refresh}>
          {t('chat.team.retrySkills')}
        </Button>
      )}
      {removeFailed && (
        <p className="team-company-error" role="alert">
          {t('chat.team.removeSkillFailed', { name: removeFailed })}
        </p>
      )}
    </section>
  );
}
