import { ArrowLeft, Check, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../../../shared/contracts/app';
import type {
  GameCenterErrorCode,
  GameCharacterOption,
} from '../../../../../../shared/contracts/game-center';
import type {
  MysteryMatchView,
  MysteryScriptDetail,
  MysteryScriptSummary,
} from '../../../../../../shared/games/mystery-script/view';
import { errorCode, errorText, request } from './match-client';

/** 剧本详情、内容提示与选角：用户选自己扮演的人物，其余人物各配一位资料库角色。 */
export function Setup({
  services,
  summary,
  characters,
  onBack,
  onStarted,
}: {
  services: DesktopApi;
  summary: MysteryScriptSummary;
  characters: GameCharacterOption[] | undefined;
  onBack: () => void;
  onStarted: (view: MysteryMatchView) => void;
}) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<MysteryScriptDetail>();
  const [acknowledged, setAcknowledged] = useState(false);
  const [userRole, setUserRole] = useState<string>();
  const [cast, setCast] = useState<Record<string, string>>({});
  const [narrator, setNarrator] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<GameCenterErrorCode>();

  useEffect(() => {
    let alive = true;
    void request(services, {
      op: 'script-detail',
      scriptId: summary.scriptId,
      digest: summary.digest,
    })
      .then((response) => {
        if (!alive || response.op !== 'mystery-script') return;
        setDetail(response.script);
        setUserRole((current) => current ?? response.script.roles[0]?.id);
      })
      .catch((failure: unknown) => alive && setError(errorCode(failure)));
    void request(services, { op: 'narrator-voices' })
      .then((response) => {
        if (!alive || response.op !== 'narrator-voices') return;
        const chosen = response.profiles.find((item) => item.profileId === response.selected);
        setNarrator(response.enabled && chosen ? chosen.name : null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [services, summary.digest, summary.scriptId]);

  const others = useMemo(
    () => detail?.roles.filter((role) => role.id !== userRole) ?? [],
    [detail, userRole],
  );

  // 换了自己的人物后，补齐或清掉其他人物的演员；默认按角色库顺序填。
  useEffect(() => {
    if (!characters || !detail) return;
    setCast((current) => {
      const next: Record<string, string> = {};
      const used = new Set<string>();
      for (const role of others) {
        const kept = current[role.id];
        if (kept && !used.has(kept) && characters.some((item) => item.characterId === kept)) {
          next[role.id] = kept;
          used.add(kept);
        }
      }
      for (const role of others) {
        if (next[role.id]) continue;
        const free = characters.find((item) => !used.has(item.characterId));
        if (!free) break;
        next[role.id] = free.characterId;
        used.add(free.characterId);
      }
      return next;
    });
  }, [characters, detail, others]);

  if (!detail)
    return (
      <section className="ms-setup">
        <button className="ms-ghost" onClick={onBack} type="button">
          <ArrowLeft aria-hidden="true" size={16} />
          {t('gameCenter.mysteryScript.back')}
        </button>
        <p className="ms-muted">
          {error ? errorText(t, error) : t('gameCenter.mysteryScript.loading')}
        </p>
      </section>
    );

  if (detail.rating === 'adult' && detail.contentWarning && !acknowledged)
    return (
      <section className="ms-setup ms-warning">
        <button className="ms-ghost" onClick={onBack} type="button">
          <ArrowLeft aria-hidden="true" size={16} />
          {t('gameCenter.mysteryScript.back')}
        </button>
        <div className="ms-warning-sheet" role="alertdialog" aria-labelledby="ms-warning-title">
          <TriangleAlert aria-hidden="true" size={28} />
          <h2 id="ms-warning-title">{t('gameCenter.mysteryScript.warningTitle')}</h2>
          <p>{detail.contentWarning}</p>
          <button className="ms-primary" onClick={() => setAcknowledged(true)} type="button">
            {t('gameCenter.mysteryScript.warningConfirm')}
          </button>
        </div>
      </section>
    );

  const needed = detail.roles.length - 1;
  const castComplete = others.every((role) => cast[role.id]);
  const chosen = new Set(Object.values(cast));
  const estimate = detail.estimatedCallsPerCharacter * needed;

  const start = async () => {
    if (!userRole) return;
    setStarting(true);
    setError(undefined);
    try {
      const response = await request(services, {
        op: 'create-match',
        scriptId: detail.scriptId,
        digest: detail.digest,
        userRole,
        cast: Object.fromEntries(others.map((role) => [role.id, cast[role.id]!])),
      });
      if (response.op === 'match' && response.game === 'mystery-script') onStarted(response.view);
    } catch (failure) {
      setError(errorCode(failure));
    } finally {
      setStarting(false);
    }
  };

  return (
    <section className="ms-setup">
      <button className="ms-ghost" onClick={onBack} type="button">
        <ArrowLeft aria-hidden="true" size={16} />
        {t('gameCenter.mysteryScript.back')}
      </button>
      <header className="ms-setup-head">
        <span className="ms-cover ms-cover-large">
          {detail.cover ? <img alt="" draggable={false} src={detail.cover} /> : null}
        </span>
        <div>
          <h1>{detail.title}</h1>
          <p className="ms-card-meta">
            <span className="ms-badge" data-rating={detail.rating}>
              {t(`gameCenter.mysteryScript.rating.${detail.rating}`)}
            </span>
            {t('gameCenter.mysteryScript.players', { count: detail.players })}
            {' · '}
            {t('gameCenter.mysteryScript.duration', {
              min: detail.durationMinutes[0],
              max: detail.durationMinutes[1],
            })}
          </p>
          <p>{detail.summary}</p>
          {detail.credits ? (
            <p className="ms-muted">
              {t('gameCenter.mysteryScript.credits')}：{detail.credits}
            </p>
          ) : null}
        </div>
      </header>

      <h2 className="ms-section">{t('gameCenter.mysteryScript.chooseRole')}</h2>
      <ul className="ms-roles" role="radiogroup">
        {detail.roles.map((role) => {
          const mine = role.id === userRole;
          const actor = characters?.find((item) => item.characterId === cast[role.id]);
          return (
            <li className="ms-role" data-mine={mine || undefined} key={role.id}>
              <button
                aria-checked={mine}
                className="ms-role-pick"
                onClick={() => setUserRole(role.id)}
                role="radio"
                type="button"
              >
                <span className="ms-portrait">
                  {role.portrait ? <img alt="" draggable={false} src={role.portrait} /> : null}
                  {mine ? (
                    <span className="ms-role-you">
                      <Check aria-hidden="true" size={14} />
                      {t('gameCenter.mysteryScript.you')}
                    </span>
                  ) : null}
                </span>
                <span className="ms-role-name">{role.name}</span>
                <span className="ms-role-summary">{role.summary}</span>
              </button>
              {!mine ? (
                <label className="ms-cast">
                  <span className="ms-visually-hidden">
                    {t('gameCenter.mysteryScript.castRole', { role: role.name })}
                  </span>
                  <select
                    onChange={(event) =>
                      setCast((current) => ({ ...current, [role.id]: event.target.value }))
                    }
                    value={actor?.characterId ?? ''}
                  >
                    <option disabled value="">
                      {t('gameCenter.mysteryScript.castPick')}
                    </option>
                    {(characters ?? []).map((item) => (
                      <option
                        disabled={
                          chosen.has(item.characterId) && cast[role.id] !== item.characterId
                        }
                        key={item.characterId}
                        value={item.characterId}
                      >
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </li>
          );
        })}
      </ul>

      <div className="ms-setup-foot">
        <p className="ms-muted">
          {t('gameCenter.mysteryScript.estimate', { count: estimate })}
          {' · '}
          {narrator
            ? t('gameCenter.mysteryScript.narratorOn', { name: narrator })
            : t('gameCenter.mysteryScript.narratorOff')}
        </p>
        {characters && characters.length < needed ? (
          <p className="ms-error-text">
            {t('gameCenter.mysteryScript.noCharacters', { count: needed })}
          </p>
        ) : !castComplete ? (
          <p className="ms-error-text">{t('gameCenter.mysteryScript.castMissing')}</p>
        ) : null}
        {error ? (
          <p className="ms-error-text" role="alert">
            {errorText(t, error)}
          </p>
        ) : null}
        <button
          className="ms-primary"
          disabled={starting || !castComplete || !userRole}
          onClick={() => void start()}
          type="button"
        >
          {t('gameCenter.mysteryScript.start')}
        </button>
      </div>
    </section>
  );
}
