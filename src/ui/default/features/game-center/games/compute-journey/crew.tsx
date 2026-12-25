import { useEffect, useState } from 'react';
import type { GamePageProps } from '../../game-registry';
import type { GameModelProfileOption } from '../../../../../../shared/contracts/game-center';
import {
  roles,
  modeNames,
  strategyLabel,
  requestLimit,
  type SeatMode,
  type SeatModel,
} from './journey-save.js';

export function useSeatModels(services: GamePageProps['services']) {
  const [profiles, setProfiles] = useState<GameModelProfileOption[]>([]);
  const [status, setStatus] = useState('正在读取 LimeA 模型…');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let valid = true;
    setStatus('正在读取 LimeA 模型…');
    void services
      .gameCenterRequest({ op: 'character-models' })
      .then((result) => {
        if (!valid || result.op !== 'character-models') return;
        setProfiles(result.profiles);
        setStatus(
          result.profiles.length
            ? ''
            : '还没有可用模型。请在同一 LimeA 的模型设置中添加档案，再点刷新。',
        );
      })
      .catch(() => {
        if (valid) {
          setProfiles([]);
          setStatus('暂时读不到模型，可刷新或使用本地电脑。');
        }
      });
    return () => {
      valid = false;
    };
  }, [services, revision]);
  function label(model: SeatModel | null) {
    if (!model) return '本地电脑';
    const profile = profiles.find((p) => p.profileId === model.profileId);
    const option = profile?.models.find((m) => m.offeringId === model.offeringId);
    return option ? profile?.name + ' · ' + option.label : '模型不可用';
  }
  return { profiles, status, label, refresh: () => setRevision((i) => i + 1) };
}

export function Crew({
  models,
  modes,
  setModes,
  roster,
  names,
  setNames,
  setModels,
  talk,
  setTalk,
  images,
  limit,
  done,
}: {
  models: (SeatModel | null)[];
  modes: SeatMode[];
  setModes: (modes: SeatMode[]) => void;
  roster: ReturnType<typeof useSeatModels>;
  names: string[];
  setNames: (names: string[]) => void;
  setModels: (models: (SeatModel | null)[]) => void;
  talk: boolean;
  setTalk: (talk: boolean) => void;
  images: Record<string, string>;
  limit: number;
  done: () => void;
}) {
  const budget = requestLimit(modes, talk, limit);
  const missing = modes.some((mode, i) => mode !== 'local' && !models[i]);
  const change = (index: number, mode: SeatMode, selection: SeatModel | null) => {
    setModes(modes.map((m, i) => (i === index ? mode : m)));
    setModels(models.map((m, i) => (i === index ? selection : m)));
  };
  return (
    <section className="jl-crew">
      <header>
        <h2>
          <img alt="" src={images['table-new-chat'] || images['card-branch-chat']} />
          三位同桌
        </h2>
        <small>每席可选不同模式，推荐 AI 陪玩</small>
        <button className="jl-link" id="refreshModels" onClick={roster.refresh}>
          刷新模型
        </button>
      </header>
      <div className="jl-portraits">
        {models.map((model, i) => {
          const mode = modes[i]!;
          const avatar = names[i + 1]!;
          const role = roles.find((g) => g.avatar === avatar)!;
          return (
            <article key={i} data-mode={mode}>
              <div className="jl-polaroid">
                <img
                  alt=""
                  src={images[['card-scape-lemon', 'card-scape-lilac', 'card-scape-mint'][i]!]}
                />
                <img alt="" src={images[avatar]} />
                <b>0{i + 1}</b>
              </div>
              <select
                aria-label={'同桌 ' + (i + 1) + ' 角色'}
                data-rival={i + 1}
                value={avatar}
                onChange={(e) => {
                  setNames(names.map((name, j) => (j === i + 1 ? e.target.value : name)));
                }}
              >
                {roles.map((r) => (
                  <option
                    key={r.key}
                    value={r.avatar}
                    disabled={r.avatar !== avatar && names.includes(r.avatar)}
                  >
                    {r.avatar} 娘
                  </option>
                ))}
              </select>
              <span>
                <img src={images[role.key + '-mark']} alt="" />
                {role.name} · 第 {role.number} 格
              </span>
              <div className="jl-control">
                <select
                  data-seat-mode={i + 1}
                  aria-label={avatar + ' 同桌模式'}
                  value={mode}
                  onChange={(e) => {
                    const next = e.target.value as SeatMode;
                    change(i, next, next === 'local' ? null : model);
                  }}
                >
                  {(['local', 'chat', 'auto'] as const).map((m) => (
                    <option key={m} value={m}>
                      {modeNames[m]}
                    </option>
                  ))}
                </select>
                <small>
                  {mode === 'local'
                    ? strategyLabel(avatar) + ' · 离线行动'
                    : mode === 'chat'
                      ? talk
                        ? strategyLabel(avatar) + ' · 每轮最多接话 1 次'
                        : strategyLabel(avatar) + ' · 已关闭桌聊'
                      : '等待 AI 决策 · 每轮最多 3 次'}
                </small>
                <select
                  title={model ? roster.label(model) : '选择 LimeA 模型'}
                  disabled={mode === 'local' && !roster.profiles.length}
                  aria-invalid={mode !== 'local' && !model}
                  data-model={i + 1}
                  aria-label={avatar + ' 同桌模型'}
                  value={model ? JSON.stringify([model.profileId, model.offeringId]) : ''}
                  onChange={(e) => {
                    const pair = e.target.value
                      ? (JSON.parse(e.target.value) as [string, string])
                      : null;
                    if (pair)
                      change(i, mode === 'local' ? 'chat' : mode, {
                        profileId: pair[0],
                        offeringId: pair[1],
                      });
                    else change(i, 'local', null);
                  }}
                >
                  <option value="">
                    {mode === 'local'
                      ? roster.profiles.length
                        ? '选模型开启陪玩'
                        : '不使用模型'
                      : model
                        ? '切换到本地电脑'
                        : '请选择模型'}
                  </option>
                  {model && roster.label(model) === '模型不可用' && (
                    <option disabled value={JSON.stringify([model.profileId, model.offeringId])}>
                      模型不可用
                    </option>
                  )}
                  {roster.profiles.map((p) => (
                    <optgroup label={p.name} key={p.profileId}>
                      {p.models.map((m) => (
                        <option
                          key={m.offeringId}
                          value={JSON.stringify([p.profileId, m.offeringId])}
                        >
                          {m.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <small className="jl-profile">
                  {model
                    ? (roster.profiles.find((p) => p.profileId === model.profileId)?.name ??
                      '模型不可用')
                    : mode === 'local'
                      ? '无需模型'
                      : '请从上方列表选择'}
                </small>
              </div>
            </article>
          );
        })}
      </div>
      <div className="jl-talk">
        <button id="tableTalk" aria-pressed={talk} onClick={() => setTalk(!talk)}>
          桌边聊天 {talk ? '开' : '关'}
        </button>
        <div>
          {missing
            ? '请给 AI 席位选择模型'
            : budget
              ? '本局最多请求 ' + budget + ' 次 · 服务商可能计费'
              : '本局不调用模型'}
          <small>
            {roster.status ||
              (!talk
                ? modes.includes('auto')
                  ? '已关闭发言，自主对战仍会请求模型决策。'
                  : '桌聊已关闭，全部由电脑行动。'
                : modes.includes('chat')
                  ? '陪玩由电脑决策，AI 负责接话，不用等回复就能走格。'
                  : modes.includes('auto')
                    ? '自主对战由 AI 选择行动，台词随决策返回。'
                    : '选一个模型，试试让 AI 娘边玩边聊。')}
          </small>
        </div>
        <button id="crewDone" disabled={missing} className="jl-yellow" onClick={done}>
          回到准备页 ›
        </button>
      </div>
    </section>
  );
}
