import { useEffect, useRef, useState } from 'react';
import type { DesktopApi, StartupState } from '../../../../shared/contracts/app';
import type { FirstLaunchDraft } from './first-launch-draft';

export type FirstLaunchServices = Pick<
  DesktopApi,
  | 'getUserProfile'
  | 'getUserAvatar'
  | 'getAppearanceSettings'
  | 'getStartupState'
  | 'onStartupStateChanged'
  | 'getCommandSettings'
  | 'getCharacterMarketPreferences'
>;

/** 后台相关设置的读取进度：等待宿主就绪、已读到、或后台不可用。 */
export type BackendFieldState = 'waiting' | 'ready' | 'unavailable';

/**
 * 读取首次配置页的初始值。主进程直接提供的资料与外观立即读取；
 * 权限和下载源要等桌面宿主进入 shell-ready 后才能读。
 * 只在对应字段仍是 null 时写入读到的值，不覆盖用户已改的草稿。
 */
export function useFirstLaunchInitialValues(
  services: FirstLaunchServices,
  setDraft: (change: (draft: FirstLaunchDraft) => FirstLaunchDraft) => void,
) {
  const [backend, setBackend] = useState<BackendFieldState>('waiting');
  const [savedAvatar, setSavedAvatar] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    void services
      .getUserProfile()
      .then((profile) => {
        if (!mounted.current) return;
        setDraft((draft) =>
          draft.profile
            ? draft
            : {
                ...draft,
                profile: {
                  nickname: profile.nickname,
                  callPreference: profile.callPreference,
                  gender: profile.gender,
                  replyLanguage: profile.replyLanguage,
                },
              },
        );
      })
      .catch(() => undefined);
    void services
      .getUserAvatar()
      .then((avatar) => {
        if (mounted.current) setSavedAvatar(avatar);
      })
      .catch(() => undefined);
    void services
      .getAppearanceSettings()
      .then((appearance) => {
        if (!mounted.current) return;
        setDraft((draft) => ({
          ...draft,
          processDensity: draft.processDensity ?? appearance.processDensity,
          processAnimation: draft.processAnimation ?? appearance.processAnimation,
        }));
      })
      .catch(() => undefined);
    return () => {
      mounted.current = false;
    };
  }, [services, setDraft]);

  useEffect(() => {
    let loading = false;
    let loaded = false;
    const loadBackendFields = (): void => {
      if (loading || loaded) return;
      loading = true;
      void Promise.all([
        services.getCommandSettings().then((settings) => {
          if (!mounted.current) return;
          setDraft((draft) => ({
            ...draft,
            permissionMode: draft.permissionMode ?? settings.defaultPermissionMode ?? 'auto',
          }));
        }),
        services.getCharacterMarketPreferences().then((preferences) => {
          if (!mounted.current) return;
          setDraft((draft) => ({
            ...draft,
            marketSource: draft.marketSource ?? preferences.source,
          }));
        }),
      ])
        .then(() => {
          loaded = true;
          if (mounted.current) setBackend('ready');
        })
        .catch(() => {
          if (mounted.current) setBackend('unavailable');
        })
        .finally(() => {
          loading = false;
        });
    };
    const accept = (state: StartupState): void => {
      if (state.phase === 'shell-ready') loadBackendFields();
      else if ((state.phase === 'failed' || state.phase === 'quitting') && !loaded)
        setBackend('unavailable');
    };
    const unsubscribe = services.onStartupStateChanged(accept);
    void services
      .getStartupState()
      .then(accept)
      .catch(() => setBackend('unavailable'));
    return unsubscribe;
  }, [services, setDraft]);

  return { backend, savedAvatar };
}
