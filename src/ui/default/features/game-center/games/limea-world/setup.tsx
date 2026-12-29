import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react';
import type { GameModelSelection } from '../../../../../../shared/contracts/game-center';
import { monthDays } from '../../../../../../shared/games/limea-world/calendar';
import {
  initialCash,
  openingIdeas,
  openings,
  overhead,
  staff,
  type Assignment,
  type Opening,
  type Role,
  type WorldSummary,
} from '../../../../../../shared/games/limea-world/world';
import type { Client } from './client';
import {
  CallLimitField,
  parseCallLimit,
  SpeechCallLimitField,
  useSpeechCallLimit,
  WorldModelPicker,
} from './director';
import { picture } from './pack';
import { Brand, money, needsPack, SaveLabel, Saves, useWords } from './panels';
import './setup.css';

const choices = {
  mixed: {
    name: 'openMixed',
    pitch: 'mixedPitch',
    cover: 'deepseek',
    icon: 'city',
  },
  software: {
    name: 'openSoftware',
    pitch: 'softwarePitch',
    cover: 'claude',
    icon: 'tools',
  },
  media: {
    name: 'openMedia',
    pitch: 'mediaPitch',
    cover: 'qwen',
    icon: 'camera',
  },
} as const;

const previews = {
  photo: ['starterPhoto', 'market'],
  sunset: ['starterSunset', 'market'],
  friday: ['starterFriday', 'video'],
  radio: ['starterRadio', 'audio'],
} as const;

type Screen = 'menu' | 'archive' | Opening;
type Props = { client: Client; managePack: () => void };

function Recent({ client, save }: { client: Client; save: WorldSummary }) {
  const t = useWords();
  return (
    <button
      className="lw-recent"
      data-action="recent"
      disabled={client.busy || needsPack(save)}
      onClick={() => void client.resume(save.id)}
    >
      <Brand name={save.company} />
      <span className="lw-recent-name">
        <small>{t('recentCompany')}</small>
        <b>{save.company}</b>
      </span>
      <SaveLabel save={save} />
      <span>
        {t('day', { n: save.roundIndex + 1 })} · {money(save.cash)}
      </span>
      <strong>
        {t(save.status === 'finished' ? 'review' : 'load')} <ArrowRight size={17} />
      </strong>
    </button>
  );
}

function Menu({ client, managePack, select }: Props & { select: (screen: Screen) => void }) {
  const t = useWords();
  const recent = client.saves[0];
  return (
    <>
      <header className="lw-start-header">
        <img
          className="lw-wordmark"
          src={picture('icons/wordmark.svg')}
          alt="LimeA 世界"
          draggable={false}
        />
        <img className="lw-group" src={picture('meeting-team.webp')} alt="" draggable={false} />
        <button data-action="archive" disabled={client.busy} onClick={() => select('archive')}>
          <img src={picture('icons/saves.svg')} alt="" width="22" />
          {t('saveList')}
        </button>
        <button data-action="manage-pack" disabled={client.busy} onClick={managePack}>
          <img src={picture('icons/project-folder.svg')} alt="" width="22" />
          {t('packManage')}
        </button>
      </header>
      <div className="lw-opening-heading">
        <h2>{t('openings')}</h2>
        <span>{t('openingHint')}</span>
      </div>
      <div className="lw-openings">
        {openings.map((id) => {
          const choice = choices[id];
          return (
            <button key={id} data-opening={id} disabled={client.busy} onClick={() => select(id)}>
              <img
                className="lw-opening-art"
                src={picture('internet/assets/' + choice.cover + '.webp')}
                alt=""
                draggable={false}
              />
              <span className="lw-opening-name">
                <img src={picture('icons/' + choice.icon + '.svg')} width="34" alt="" />
                {t(choice.name)}
                <ArrowUpRight size={21} />
              </span>
              <span className="lw-opening-copy">{t(choice.pitch)}</span>
              <span className="lw-opening-ideas">
                {openingIdeas[id].map((key) => {
                  const [title, icon] = previews[key];
                  return (
                    <span key={key}>
                      <img width="18" alt="" src={picture('icons/' + icon + '.svg')} />
                      {t(title)}
                    </span>
                  );
                })}
              </span>
            </button>
          );
        })}
      </div>
      {recent ? (
        <Recent client={client} save={recent} />
      ) : (
        <div className="lw-opening-facts">
          <span>
            {t('initial')} <b>{money(initialCash)}</b>
          </span>
          <span>
            {t('period')} <b>{t('periodLength', { n: monthDays })}</b>
          </span>
          <span>
            {t('fixedCosts')} <b>{money(overhead)}</b>
          </span>
        </div>
      )}
    </>
  );
}

export function Setup({ client, managePack }: Props) {
  const t = useWords();
  const [screen, select] = useState<Screen>('menu');
  const [company, setCompany] = useState<string>(t('defaultName'));
  const [picks, setPicks] = useState<Partial<Record<Role, Assignment>>>({});
  const [worldModel, setWorldModel] = useState<GameModelSelection | null>(null);
  const [budget, setBudget] = useState('');
  const callLimit = parseCallLimit(budget);
  const speech = useSpeechCallLimit();
  const assignments = Object.values(picks).filter((a) => a?.characterId);
  const scroll = useRef<HTMLElement>(null);
  const previous = useRef<Screen>('menu');
  useLayoutEffect(() => {
    const el = scroll.current!;
    el.scrollTop = 0;
    const from = previous.current;
    previous.current = screen;
    if (from === screen) return;
    const target =
      screen !== 'menu'
        ? 'h2'
        : from === 'archive'
          ? '[data-action=archive]'
          : '[data-opening="' + from + '"]';
    el.querySelector<HTMLElement>(target)?.focus();
  }, [screen]);

  return (
    <section
      className="lw-start"
      data-start={screen}
      ref={scroll}
      onKeyDown={(event) => {
        if (
          screen !== 'menu' &&
          !client.busy &&
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing
        ) {
          event.stopPropagation();
          select('menu');
        }
      }}
    >
      <div className="lw-start-sheet">
        {screen === 'menu' ? (
          <Menu client={client} managePack={managePack} select={select} />
        ) : (
          <>
            <header className="lw-start-header">
              <button
                data-action="back-to-menu"
                disabled={client.busy}
                onClick={() => select('menu')}
              >
                <ArrowLeft size={16} />
                {t('openingBack')}
              </button>
              <h2 tabIndex={-1}>
                <img
                  width="32"
                  src={picture(
                    'icons/' + (screen === 'archive' ? 'saves' : choices[screen].icon) + '.svg',
                  )}
                  alt=""
                />
                {screen === 'archive' ? t('saveList') : t(choices[screen].name)}
              </h2>
              <img className="lw-wordmark" src={picture('icons/wordmark.svg')} alt="LimeA 世界" />
            </header>
            {screen === 'archive' ? (
              <div className="lw-setup-paper">
                {!client.saves.length && <h3>{t('noCompanies')}</h3>}
                <Saves client={client} />
              </div>
            ) : (
              <div className="lw-setup-paper lw-stack">
                <div className="lw-setup-columns">
                  <div className="lw-stack">
                    <h3>
                      <img src={picture('icons/home.svg')} width="29" alt="" />
                      {t('setup')}
                    </h3>
                    <label className="lw-start-company">
                      {t('newName')}
                      <span>
                        <Brand name={company} />
                        <input
                          data-company=""
                          value={company}
                          disabled={client.busy}
                          onChange={(e) => setCompany(e.target.value)}
                          maxLength={24}
                        />
                      </span>
                    </label>
                    <WorldModelPicker client={client} model={worldModel} change={setWorldModel} />
                    <CallLimitField value={budget} change={setBudget} disabled={client.busy} />
                    {Number.isNaN(callLimit) && <small role="alert">{t('directorInvalid')}</small>}
                    <small>{t('directorHint')}</small>
                    <SpeechCallLimitField speech={speech} disabled={client.busy} />
                  </div>
                  <div className="lw-stack">
                    <h3>
                      <img src={picture('icons/staff.svg')} width="29" alt="" />
                      {t('choose')}
                      <small>
                        {assignments.length ? t('aiCount', { n: assignments.length }) : t('local')}
                      </small>
                    </h3>
                    <div className="lw-role-list">
                      {staff.map((r) => {
                        const a = picks[r];
                        const update = (patch: Partial<Assignment>) =>
                          setPicks({ ...picks, [r]: { role: r, instruction: '', ...a, ...patch } });
                        return (
                          <div key={r}>
                            <label>
                              {t(r)}
                              <select
                                aria-label={t(r)}
                                disabled={client.busy}
                                value={a?.characterId ?? ''}
                                onChange={(e) => update({ characterId: e.target.value })}
                              >
                                <option value="">{t('emptyCard')}</option>
                                {client.cards.map((c) => (
                                  <option key={c.characterId} value={c.characterId}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {a?.characterId && (
                              <input
                                placeholder={t('optional')}
                                aria-label={t(r) + ' · ' + t('prompt')}
                                maxLength={240}
                                disabled={client.busy}
                                value={a.instruction}
                                onChange={(e) => update({ instruction: e.target.value })}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <small>{t(assignments.length ? 'costHint' : 'setupLocal')}</small>
                  </div>
                </div>
                <footer>
                  <p>{t('marketGoal')}</p>
                  <button
                    data-action="create"
                    disabled={
                      !company.trim() || client.busy || Number.isNaN(callLimit) || !speech.valid
                    }
                    className="lw-primary"
                    onClick={() =>
                      void client.create(
                        company.trim(),
                        assignments,
                        worldModel,
                        callLimit,
                        speech.limit,
                        screen,
                      )
                    }
                  >
                    {t('start')}
                    <ArrowRight size={18} />
                  </button>
                </footer>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
