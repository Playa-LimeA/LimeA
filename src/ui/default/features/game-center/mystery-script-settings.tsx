import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { request } from './games/mystery-script/match-client';

/** 剧本杀设置：旁白音色。选择保存在主进程，开局时填进对局；不选就不朗读旁白。 */
export function MysteryScriptSettingsSection({ services }: { services: DesktopApi }) {
  const { t } = useTranslation('shell');
  const [state, setState] = useState<{
    enabled: boolean;
    profiles: { profileId: string; name: string }[];
    selected: string | null;
  }>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    void request(services, { op: 'narrator-voices' })
      .then((response) => {
        if (alive && response.op === 'narrator-voices') setState(response);
      })
      .catch(() => alive && setState({ enabled: false, profiles: [], selected: null }));
    return () => {
      alive = false;
    };
  }, [services]);

  const choose = async (profileId: string | null) => {
    if (!state) return;
    setSaving(true);
    try {
      await services.gameCenterRequest({ op: 'set-narrator-voice', profileId });
      setState({ ...state, selected: profileId });
    } finally {
      setSaving(false);
    }
  };

  const options = [
    { profileId: null, name: t('gameCenter.mysteryScript.narratorNone') },
    ...(state?.profiles ?? []),
  ];
  return (
    <>
      <h3 className="gc-settings-section" id="gc-ms-narrator-label">
        {t('gameCenter.mysteryScript.narratorSetting')}
      </h3>
      {state === undefined ? (
        <p className="gc-model-empty">{t('gameCenter.settings.loading')}</p>
      ) : (
        <div
          aria-labelledby="gc-ms-narrator-label"
          className="gc-settings-card gc-dg-bank-list"
          role="radiogroup"
        >
          {options.map((option) => {
            const selected = state.selected === option.profileId;
            return (
              <div
                className="gc-dg-bank-row"
                data-selected={selected || undefined}
                key={option.profileId ?? 'none'}
              >
                <button
                  aria-checked={selected}
                  className="gc-dg-bank-pick"
                  disabled={saving || (!state.enabled && option.profileId !== null)}
                  onClick={() => void choose(option.profileId)}
                  role="radio"
                  type="button"
                >
                  <span className="gc-dg-bank-title">{option.name}</span>
                </button>
                {selected ? (
                  <span className="gc-dg-bank-check" aria-hidden="true">
                    <Check size={16} />
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      <p className="gc-settings-footnote">
        {state && !state.enabled
          ? t('gameCenter.mysteryScript.speechDisabled')
          : t('gameCenter.mysteryScript.narratorDesc')}
      </p>
    </>
  );
}
