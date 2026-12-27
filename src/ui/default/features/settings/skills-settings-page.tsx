import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useState, type ReactNode } from 'react';
import {
  BadgeCheck,
  ChevronRight,
  FolderOpen,
  Puzzle,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  UserRound,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SkillSettingsView, SkillView, SkillsApi } from '../../../../shared/contracts/skills';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Switch } from '../../components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip';
import './skills-settings-page.css';

export function SkillsSettingsPage({ services }: { services: SkillsApi }) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<SkillSettingsView | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState<SkillView | null>(null);
  const [detail, setDetail] = useState<SkillView | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    let current = true;
    void services
      .getSkills()
      .then((value) => {
        if (current) setSettings(value);
      })
      .catch(() => {
        if (current) {
          setFailed(true);
          setMessage(t('skills.loadFailed'));
        }
      });
    return () => {
      current = false;
    };
  }, [services, t]);

  async function update(action: () => Promise<SkillSettingsView | null>, key: string) {
    setPending(key);
    setMessage('');
    setFailed(false);
    try {
      const result = await action();
      if (result) {
        setSettings(result);
        setMessage(t('skills.saved'));
      }
    } catch {
      setFailed(true);
      setMessage(t('skills.saveFailed'));
    } finally {
      setPending(null);
    }
  }

  async function importSkill() {
    setPending('import');
    setMessage('');
    setFailed(false);
    try {
      const result = await services.importSkill();
      if (result) {
        setSettings(result);
        setMessage(t('skills.saved'));
      }
    } catch {
      setFailed(true);
      setMessage(t('skills.importFailed'));
    } finally {
      setPending(null);
    }
  }

  async function removeSkill(skill: SkillView) {
    setPending(`remove:${skill.name}`);
    setMessage('');
    setFailed(false);
    try {
      const result = await services.removeSkill({ name: skill.name });
      setSettings(result);
      setMessage(t('skills.saved'));
      setRemoving(null);
    } catch {
      setFailed(true);
      setMessage(t('skills.removeFailed'));
      setRemoving(null);
    } finally {
      setPending(null);
    }
  }

  async function openFolder() {
    setPending('open');
    setMessage('');
    setFailed(false);
    try {
      await services.openSkillsFolder();
    } catch {
      setFailed(true);
      setMessage(t('skills.openFailed'));
    } finally {
      setPending(null);
    }
  }

  const busy = pending !== null;
  const query = search.trim().toLowerCase();
  const filteredSkills = (settings?.skills ?? []).filter(
    (skill) =>
      query === '' ||
      skill.name.toLowerCase().includes(query) ||
      skill.description.toLowerCase().includes(query),
  );
  const officialSkills = filteredSkills.filter((skill) => skill.source === 'official');
  const pluginSkills = filteredSkills.filter((skill) => skill.source === 'plugin');
  const userSkills = filteredSkills.filter((skill) => skill.source === 'user');

  function renderSkillRows(list: SkillView[]) {
    return list.map((skill) => (
      <div className="skill-setting-row" data-enabled={skill.enabled} key={skill.name}>
        <button
          aria-label={t('skills.detail', { name: skill.name })}
          className="skill-row-open"
          onClick={() => setDetail(skill)}
          title={t('skills.detail', { name: skill.name })}
          type="button"
        >
          <span aria-hidden="true" className="skill-row-icon">
            <ScrapbookIcon name="skill" fallback={Puzzle} className="size-icon-level-3" />
          </span>
          <span className="skill-row-copy">
            <span className="skill-row-heading">
              <span className="skill-row-name">{skill.displayName ?? skill.name}</span>
              {skill.pluginName && <span className="skill-row-version">{skill.pluginName}</span>}
              {skill.version ? <span className="skill-row-version">v{skill.version}</span> : null}
              {!skill.modelInvocable ? (
                <span className="skill-row-version">{t('skills.modelHidden')}</span>
              ) : null}
            </span>
            <span className="skill-row-description">{skill.description}</span>
          </span>
          <ChevronRight aria-hidden="true" className="skill-row-chevron size-icon-sm" />
        </button>
        <div className="skill-row-actions">
          <Switch
            aria-label={t(skill.enabled ? 'skills.disable' : 'skills.enable', {
              name: skill.name,
            })}
            checked={skill.enabled}
            disabled={busy}
            onCheckedChange={(enabled) =>
              void update(
                () => services.setSkillEnabled({ name: skill.name, enabled }),
                `toggle:${skill.name}`,
              )
            }
          />
          {skill.source === 'user' ? (
            <Button
              aria-label={t('skills.remove', { name: skill.name })}
              disabled={busy}
              onClick={() => setRemoving(skill)}
              size="sm"
              title={t('skills.remove', { name: skill.name })}
              variant="ghost"
            >
              <ScrapbookIcon name="delete-file" fallback={Trash2} className="size-icon-sm" />
            </Button>
          ) : null}
        </div>
      </div>
    ));
  }

  function renderSkillSection(heading: string, icon: ReactNode, skills: SkillView[]) {
    return (
      <section className="skills-settings-section" aria-label={heading}>
        <h2 className="settings-preference-heading">
          {icon}
          {heading}
          <span className="skills-settings-count">{skills.length}</span>
        </h2>
        {skills.length === 0 ? (
          <div className="settings-preference-group">
            <div className="command-setting-row">
              <div>
                <h3>{t('skills.emptySection')}</h3>
              </div>
            </div>
          </div>
        ) : (
          <div className="settings-preference-group settings-skill-list">
            {renderSkillRows(skills)}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="settings-page skills-settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header skills-settings-header">
          <div>
            <h1>{t('settings.skills')}</h1>
            <p>{t('skills.subtitle')}</p>
          </div>
          <Button
            className="skills-settings-import"
            disabled={busy}
            onClick={() => void importSkill()}
            size="sm"
            variant="outline"
          >
            <ScrapbookIcon name="upload-file" fallback={Upload} className="size-icon-sm" />
            {t('skills.import')}
          </Button>
        </header>
        <div className="settings-skill-toolbar">
          <div className="settings-skill-search">
            <ScrapbookIcon name="search-content" fallback={Search} className="size-icon-sm" />
            <Input
              aria-label={t('skills.searchPlaceholder')}
              onChange={(event) => setSearch(event.currentTarget.value)}
              placeholder={t('skills.searchPlaceholder')}
              value={search}
              type="search"
            />
            {search && (
              <Button
                aria-label={t('skills.clearSearch')}
                className="skills-search-clear"
                onClick={() => setSearch('')}
                size="icon-xs"
                variant="ghost"
              >
                <X aria-hidden="true" className="size-icon-xs" />
              </Button>
            )}
          </div>
          <div className="settings-skill-toolbar-controls">
            {settings && (
              <span className="skills-settings-total">
                {t('skills.installedCount', { count: settings.skills.length })}
              </span>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  aria-label={t('skills.rescan')}
                  disabled={busy}
                  onClick={() => void update(() => services.rescanSkills(), 'rescan')}
                  size="icon-sm"
                  variant="ghost"
                >
                  <ScrapbookIcon name="retry-reply" fallback={RefreshCw} className="size-icon-sm" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('skills.rescan')}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  aria-label={t('skills.openFolder')}
                  disabled={busy}
                  onClick={() => void openFolder()}
                  size="icon-sm"
                  variant="ghost"
                >
                  <FolderOpen aria-hidden="true" className="size-icon-sm" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('skills.openFolder')}</TooltipContent>
            </Tooltip>
          </div>
        </div>
        <p
          aria-live={failed ? 'assertive' : 'polite'}
          className={
            message
              ? failed
                ? 'command-setting-note text-destructive'
                : 'command-setting-note'
              : 'sr-only'
          }
          role="status"
        >
          {message}
        </p>
        {!settings ? (
          failed ? (
            <div className="skills-settings-empty">
              <Button
                disabled={busy}
                onClick={() => void update(() => services.getSkills(), 'load')}
                size="sm"
                variant="outline"
              >
                <ScrapbookIcon name="retry-reply" fallback={RefreshCw} className="size-icon-sm" />
                {t('skills.rescan')}
              </Button>
            </div>
          ) : (
            <div aria-busy="true" className="skills-settings-loading" role="status">
              <span className="sr-only">{t('skills.loading')}</span>
              {[0, 1, 2].map((index) => (
                <div aria-hidden="true" className="skills-settings-loading-row" key={index}>
                  <span />
                  <div>
                    <span />
                    <span />
                  </div>
                </div>
              ))}
            </div>
          )
        ) : query !== '' && filteredSkills.length === 0 ? (
          <div className="skills-settings-empty">
            <ScrapbookIcon name="search-content" fallback={Search} className="size-icon-lg" />
            <h2>{t('skills.searchNoMatch')}</h2>
            <p>{t('skills.searchHint')}</p>
            <Button onClick={() => setSearch('')} size="sm" variant="outline">
              {t('skills.clearSearch')}
            </Button>
          </div>
        ) : (
          <>
            {(officialSkills.length > 0 || filteredSkills.length === 0) &&
              renderSkillSection(
                t('skills.officialSection'),
                <ScrapbookIcon name="task-done" fallback={BadgeCheck} />,
                officialSkills,
              )}
            {pluginSkills.length > 0 &&
              renderSkillSection(
                t('skills.pluginSection'),
                <ScrapbookIcon name="plugins" fallback={Puzzle} aria-hidden="true" />,
                pluginSkills,
              )}
            {userSkills.length > 0 &&
              renderSkillSection(
                t('skills.userSection'),
                <ScrapbookIcon name="profile" fallback={UserRound} />,
                userSkills,
              )}
          </>
        )}
        {settings && settings.warnings.length > 0 ? (
          <div className="settings-preference-group" style={{ marginTop: 'var(--ui-gap-section)' }}>
            <div className="command-setting-row">
              <div>
                <h3>{t('skills.warnings')}</h3>
                {settings.warnings.map((warning, index) => (
                  <p className="command-setting-note" key={`${warning.code}:${index}`}>
                    {warning.message}
                  </p>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </div>
      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('skills.removeTitle')}</DialogTitle>
            <DialogDescription>
              {t('skills.removeConfirm', { name: removing?.name ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t('skills.cancel')}
              </Button>
            </DialogClose>
            <Button
              disabled={busy}
              onClick={() => {
                if (removing) void removeSkill(removing);
              }}
              type="button"
              variant="destructive"
            >
              {t('skills.remove', { name: removing?.name ?? '' })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={detail !== null}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        <DialogContent aria-describedby={undefined} className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{detail?.name ?? ''}</DialogTitle>
          </DialogHeader>
          <div className="skill-detail-grid">
            <div className="skill-detail-item skill-detail-item-full">
              <p className="skill-detail-label">{t('skills.detailDescription')}</p>
              <DialogDescription className="text-foreground">
                {detail?.description ?? ''}
              </DialogDescription>
            </div>
            <div className="skill-detail-item">
              <p className="skill-detail-label">{t('skills.detailSource')}</p>
              <p className="skill-detail-value">
                {detail?.source === 'plugin'
                  ? detail.pluginName
                  : detail?.source === 'official'
                    ? t('skills.sourceOfficial')
                    : t('skills.sourceUser')}
              </p>
            </div>
            <div className="skill-detail-item">
              <p className="skill-detail-label">{t('skills.detailStatus')}</p>
              <p className="skill-detail-value">
                {detail?.enabled ? t('skills.statusEnabled') : t('skills.statusDisabled')}
              </p>
            </div>
            {detail?.version ? (
              <div className="skill-detail-item">
                <p className="skill-detail-label">{t('skills.detailVersion')}</p>
                <p className="skill-detail-value">v{detail.version}</p>
              </div>
            ) : null}
            <div className="skill-detail-item">
              <p className="skill-detail-label">{t('skills.detailModel')}</p>
              <p className="skill-detail-value">
                {detail?.modelInvocable ? t('skills.modelOpen') : t('skills.modelHidden')}
              </p>
            </div>
            <div className="skill-detail-item skill-detail-item-full">
              <p className="skill-detail-label">{t('skills.detailStats')}</p>
              <p className="skill-detail-value">
                {t('skills.referenceCount', { count: detail?.referenceCount ?? 0 })} ·{' '}
                {t('skills.scriptCount', { count: detail?.scriptCount ?? 0 })} ·{' '}
                {t('skills.assetCount', { count: detail?.assetCount ?? 0 })}
              </p>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
