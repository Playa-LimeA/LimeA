import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Minus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  resolveLanguage,
  type InterfaceLanguage,
} from '../../../../shared/contracts/interface-language';
import bannerUrl from '../../assets/first-launch/twilight-train.webp?url';
import limeaLightLogo from '../../assets/limea-logo-light.png?url';
import limeaLogo from '../../assets/limea-logo.png?url';
import { useColorScheme } from '../../theme/use-theme';
import { Button } from '../../components/ui/button';
import {
  FIRST_LAUNCH_STEPS,
  buildFirstLaunchInput,
  canSubmitFirstLaunch,
  classifyFirstLaunchFailure,
  stepForFailure,
  type FirstLaunchDraft,
  type FirstLaunchFailure,
} from './first-launch-draft';
import { FirstLaunchRail } from './first-launch-rail';
import { InterfaceStep, MemoryStep, ProfileStep, WorkStep } from './first-launch-steps';
import { useFirstLaunchInitialValues } from './use-first-launch-initial-values';
import './first-launch.css';

const FAILURE_MESSAGES = {
  'invalid-input': 'firstLaunch.invalidInput',
  'reread-state': 'firstLaunch.rereadState',
  closed: 'firstLaunch.closed',
  'state-write': 'firstLaunch.stateWriteFailed',
  save: 'firstLaunch.saveFailed',
} as const;

type PageNotice = keyof typeof FAILURE_MESSAGES;
/** -1 为欢迎页，0 起为配置步骤。 */
type StepIndex = -1 | 0 | 1 | 2 | 3;

/** 引导窗口固定尺寸，只提供拖动区、最小化和关闭（关闭即退出应用）。 */
function WizardWindowBar({ services }: { services: DesktopApi }) {
  const { t } = useTranslation('shell');
  return (
    <header className="first-launch-windowbar">
      <div aria-label={t('windowControls.label')} className="app-titlebar-controls" role="group">
        <Button
          aria-label={t('windowControls.minimize')}
          className="app-window-control"
          onClick={() => void services.minimizeWindow().catch(() => undefined)}
          title={t('windowControls.minimize')}
          variant="ghost"
        >
          <Minus aria-hidden="true" className="size-icon-md" strokeWidth={1.6} />
        </Button>
        <Button
          aria-label={t('windowControls.close')}
          className="app-window-control app-window-control-close"
          onClick={() => void services.closeWindow().catch(() => undefined)}
          title={t('windowControls.close')}
          variant="ghost"
        >
          <X aria-hidden="true" className="size-icon-md" strokeWidth={1.6} />
        </Button>
      </div>
    </header>
  );
}

function ActionBar({
  notice,
  error,
  children,
}: {
  notice: string;
  error: boolean;
  children: ReactNode;
}) {
  return (
    <footer className="first-launch-actions">
      <p className="first-launch-notice" data-error={error} role="status" aria-live="polite">
        {notice}
      </p>
      {children}
    </footer>
  );
}

export function FirstLaunchWizard({ services }: { services: DesktopApi }) {
  const { t, i18n } = useTranslation('shell');
  const colorScheme = useColorScheme();
  const [draft, setDraftState] = useState<FirstLaunchDraft>(() => ({
    interfaceLanguage: resolveLanguage(i18n.resolvedLanguage ?? i18n.language),
    interfaceLanguageChosen: false,
    profile: null,
    avatar: { action: 'keep' },
    processDensity: null,
    processAnimation: null,
    permissionMode: null,
    marketSource: null,
    memory: null,
  }));
  const setDraft = useCallback(
    (change: (current: FirstLaunchDraft) => FirstLaunchDraft) => setDraftState(change),
    [],
  );
  const { backend, memoryModels, savedAvatar, loadModels, loadMemory } =
    useFirstLaunchInitialValues(services, setDraft);
  const [step, setStep] = useState<StepIndex>(-1);
  const [submitting, setSubmitting] = useState<'complete' | 'skip' | null>(null);
  // 成功后由主进程打开工作区并关闭本窗口；在此期间保持禁用，避免重复提交。
  const [finished, setFinished] = useState(false);
  const [closed, setClosed] = useState(false);
  const [notice, setNotice] = useState<PageNotice | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarNotice, setAvatarNotice] = useState<string | null>(null);
  const [memoryNotice, setMemoryNotice] = useState<'changed' | 'conflict' | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // 切换步骤后把焦点移到标题，读屏和键盘用户能感知页面变化。
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const disabled = submitting !== null || finished || closed;
  const avatarUrl =
    draft.avatar.action === 'use'
      ? draft.avatar.url
      : draft.avatar.action === 'clear'
        ? null
        : savedAvatar;

  const changeInterfaceLanguage = (language: InterfaceLanguage): void => {
    setDraft((current) => ({
      ...current,
      interfaceLanguage: language,
      interfaceLanguageChosen: true,
    }));
    // 本窗口立即换成所选语言；完成时再随提交原子保存。
    void i18n.changeLanguage(language);
  };

  const chooseAvatar = async (): Promise<void> => {
    setAvatarBusy(true);
    setAvatarNotice(null);
    try {
      const result = await services.chooseFirstLaunchAvatar();
      if (result.status === 'selected')
        setDraft((current) => ({
          ...current,
          avatar: { action: 'use', token: result.avatarToken, url: result.avatarUrl },
        }));
      else if (result.status === 'too-large')
        setAvatarNotice(t('settings.userProfile.avatarTooLarge'));
      else if (result.status === 'unsupported')
        setAvatarNotice(t('settings.userProfile.avatarUnsupported'));
    } catch {
      setAvatarNotice(t('settings.userProfile.avatarFailed'));
    } finally {
      setAvatarBusy(false);
    }
  };

  const removeAvatar = (): void => {
    setAvatarNotice(null);
    setDraft((current) => ({
      ...current,
      avatar: savedAvatar ? { action: 'clear' } : { action: 'keep' },
    }));
  };

  const handleFailure = async (code: string): Promise<void> => {
    const failure: FirstLaunchFailure = classifyFirstLaunchFailure(code);
    const target = stepForFailure(failure);
    if (target) setStep(FIRST_LAUNCH_STEPS.indexOf(target) as StepIndex);
    switch (failure) {
      case 'avatar-expired':
        setDraft((current) => ({ ...current, avatar: { action: 'keep' } }));
        setAvatarNotice(t('firstLaunch.avatarExpired'));
        return;
      case 'memory-model': {
        setMemoryNotice('changed');
        const options = await loadModels().catch(() => memoryModels);
        setDraft((current) => {
          if (!current.memory?.modelSelection) return current;
          const selected = JSON.stringify(current.memory.modelSelection);
          return options.some((option) => option.value === selected)
            ? current
            : { ...current, memory: { ...current.memory, modelSelection: null } };
        });
        return;
      }
      case 'memory-conflict':
        setMemoryNotice('conflict');
        await loadMemory(true).catch(() => undefined);
        return;
      case 'reread-state': {
        setNotice('reread-state');
        // 另一操作已结束首次配置时，主进程会自行切换窗口。
        const state = await services.getFirstLaunchState().catch(() => undefined);
        if (state && state.status !== 'pending') setFinished(true);
        return;
      }
      case 'closed':
        setClosed(true);
        setNotice('closed');
        return;
      default:
        setNotice(failure);
    }
  };

  const submit = async (kind: 'complete' | 'skip'): Promise<void> => {
    if (disabled || (kind === 'complete' && !canSubmitFirstLaunch(draft))) return;
    setSubmitting(kind);
    setNotice(null);
    setMemoryNotice(null);
    if (kind === 'complete') setAvatarNotice(null);
    try {
      const result =
        kind === 'complete'
          ? await services.completeFirstLaunch(buildFirstLaunchInput(draft))
          : await services.skipFirstLaunch();
      if (!result.ok) await handleFailure(result.code);
      else if (result.value.status === 'pending') setNotice('save');
      else setFinished(true);
    } catch {
      setNotice('save');
    } finally {
      setSubmitting(null);
    }
  };

  const noticeText = finished
    ? t('firstLaunch.opening')
    : notice
      ? t(FAILURE_MESSAGES[notice])
      : '';
  const skipButton = (
    <Button disabled={disabled} onClick={() => void submit('skip')} type="button" variant="ghost">
      {t('firstLaunch.skip')}
    </Button>
  );

  if (step === -1)
    return (
      <main className="first-launch-root" data-step="welcome">
        <WizardWindowBar services={services} />
        <div className="first-launch-window-frame">
          <img alt="" className="first-launch-window-view" draggable={false} src={bannerUrl} />
        </div>
        <FirstLaunchRail current={-1} />
        <section className="first-launch-welcome" aria-labelledby="first-launch-title">
          <h1 id="first-launch-title" ref={headingRef} tabIndex={-1}>
            <img
              alt="LimeA"
              className="first-launch-logo"
              draggable={false}
              src={colorScheme === 'light' ? limeaLightLogo : limeaLogo}
            />
          </h1>
          <div className="first-launch-taglines">
            <p className="first-launch-tagline">{t('firstLaunch.welcomeTagline')}</p>
            <p
              className="first-launch-tagline-secondary"
              lang={i18n.resolvedLanguage === 'zh-CN' ? 'en' : 'zh-CN'}
            >
              {t('firstLaunch.welcomeTaglineSecondary')}
            </p>
          </div>
        </section>
        <ActionBar error={!finished && notice !== null} notice={noticeText}>
          {skipButton}
          <Button disabled={disabled} onClick={() => setStep(0)} type="button">
            {t('firstLaunch.start')}
          </Button>
        </ActionBar>
      </main>
    );

  const key = FIRST_LAUNCH_STEPS[step];
  const last = step === FIRST_LAUNCH_STEPS.length - 1;
  return (
    <main className="first-launch-root" data-step={key}>
      <WizardWindowBar services={services} />
      <form
        aria-labelledby="first-launch-step-title"
        className="first-launch-step"
        onSubmit={(event) => {
          event.preventDefault();
          if (last) void submit('complete');
          else setStep((step + 1) as StepIndex);
        }}
      >
        <header className="first-launch-step-header">
          <div aria-hidden="true" className="first-launch-window-frame first-launch-window-strip">
            <img alt="" className="first-launch-window-view" draggable={false} src={bannerUrl} />
          </div>
          <FirstLaunchRail current={step} />
          <h1 id="first-launch-step-title" ref={headingRef} tabIndex={-1}>
            {t(`firstLaunch.steps.${key}`)}
          </h1>
          <p>{t(`firstLaunch.stepHints.${key}`)}</p>
        </header>
        <div className="first-launch-step-content">
          {key === 'profile' && (
            <ProfileStep
              avatarBusy={avatarBusy}
              avatarNotice={avatarNotice}
              avatarUrl={avatarUrl}
              disabled={disabled}
              draft={draft}
              setDraft={setDraft}
              onChooseAvatar={() => void chooseAvatar()}
              onRemoveAvatar={removeAvatar}
            />
          )}
          {key === 'interface' && (
            <InterfaceStep
              disabled={disabled}
              draft={draft}
              setDraft={setDraft}
              onLanguageChange={changeInterfaceLanguage}
            />
          )}
          {key === 'work' && (
            <WorkStep backend={backend} disabled={disabled} draft={draft} setDraft={setDraft} />
          )}
          {key === 'memory' && (
            <MemoryStep
              backend={backend}
              disabled={disabled}
              draft={draft}
              models={memoryModels}
              notice={memoryNotice}
              setDraft={setDraft}
              onNoticeClear={() => setMemoryNotice(null)}
            />
          )}
        </div>
        <ActionBar error={!finished && notice !== null} notice={noticeText}>
          {skipButton}
          <Button
            disabled={disabled}
            onClick={() => setStep((step - 1) as StepIndex)}
            type="button"
            variant="outline"
          >
            {t('firstLaunch.back')}
          </Button>
          <Button disabled={disabled || (last && !canSubmitFirstLaunch(draft))} type="submit">
            {last
              ? submitting === 'complete'
                ? t('firstLaunch.completing')
                : t('firstLaunch.complete')
              : t('firstLaunch.next')}
          </Button>
        </ActionBar>
      </form>
    </main>
  );
}
