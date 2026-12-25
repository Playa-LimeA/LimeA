import { useEffect, useRef, useState } from 'react';
import type { JourneyAudio } from './journey-audio';
import { SoundPage } from './sound-page';
import { useGameAudioSettings } from '../../audio/audio-context';
import type { Valley } from './pack';
import { roleColors } from './role-colors';
import {
  roles,
  credits,
  lengths,
  speeds,
  newTrip,
  drawSeats,
  loadSlot,
  deleteSlot,
  type JourneyRecord,
} from './journey-save.js';
import type { GamePageProps } from '../../game-registry';
import { Crew, useSeatModels } from './crew';
import {
  createTable,
  modeNames,
  requestLimit,
  perRound,
  type SeatMode,
  type SeatModel,
} from './journey-save.js';
import './launcher.css';
import './crew.css';

type Page = 'cover' | 'setup' | 'saves' | 'sound' | 'crew';
interface Prompt {
  title: string;
  body: string;
  accept: string;
  run: () => void;
  offline?: () => void;
}
const format = (n: number) => n.toLocaleString('en-US');

export function Launcher({
  audio,
  content,
  manage,
  launch,
  setup,
  services,
}: {
  audio: JourneyAudio;
  services: GamePageProps['services'];
  content: Valley;
  manage: () => void;
  launch: (trip: JourneyRecord) => void;
  setup: boolean;
}) {
  const { settings } = useGameAudioSettings();
  const [page, setPage] = useState<Page>(setup ? 'setup' : 'cover');
  const [names, setNames] = useState(() => drawSeats('DeepSeek'));
  const roster = useSeatModels(services);
  const [models, setModels] = useState<(SeatModel | null)[]>([null, null, null]);
  const [modes, setModes] = useState<SeatMode[]>(['local', 'local', 'local']);
  const [talk, setTalk] = useState(true);
  const count = models.filter(Boolean).length;
  const [limit, setLimit] = useState(30);
  const budget = requestLimit(modes, talk, limit);
  const missing = modes.some((mode, i) => mode !== 'local' && !models[i]);
  const [initial, setInitial] = useState(2400);
  const [pace, setPace] = useState(1);
  const read = () => [0, 1, 2, 3].map((i) => loadSlot(content.route, i));
  const [slots, setSlots] = useState(read);
  const [prompt, ask] = useState<Prompt>();
  const [warning, warn] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const role = roles.find((g) => g.avatar === names[0])!;
  const last = slots[0];
  const art = content.images;
  const img = (key: string, cls = '') =>
    art[key] ? <img className={cls} draggable={false} src={art[key]} alt="" /> : null;
  function turn(next: Page) {
    audio.play(next === 'cover' ? 'close' : 'page');
    setPage(next);
    warn('');
    root.current?.scrollTo(0, 0);
  }
  useEffect(() => {
    if (prompt) confirm.current?.showModal();
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || root.current?.parentElement?.inert || (!prompt && page === 'cover'))
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (prompt) ask(undefined);
      else setPage(page === 'crew' ? 'setup' : 'cover');
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [page, prompt]);
  function startGame(auto: boolean) {
    const record = newTrip(names, limit, initial, pace, auto);
    if (missing) return turn('crew');
    if (count) record.table = createTable(models, talk, modes);
    begin(record);
  }
  function begin(record: JourneyRecord, resume = false, finished = false) {
    const run = (next = record) => {
      audio.play(resume ? 'tap' : 'ready');
      launch(next);
    };
    const replace =
      !resume && last && 'record' in last && !last.finished
        ? last.record.names[0] +
          ' 娘的第 ' +
          last.round +
          ' 轮将被新的自动存档覆盖。手动存档会保留。'
        : '';
    const table = record.table;
    const remaining = table
      ? requestLimit(table.modes, table.talk, record.limit) - table.calls.reduce((a, b) => a + b, 0)
      : 0;
    if (!finished && table && !table.offline && remaining > 0) {
      const seats = table.models
        .map((m, i) => {
          const mode = table.modes[i]!;
          return (
            record.names[i + 1] +
            ' · ' +
            modeNames[mode] +
            (m && perRound(mode, table.talk) ? ' · ' + roster.label(m) : ' · 不调用模型')
          );
        })
        .filter(Boolean)
        .join('\n');
      ask({
        title: '启用同桌模型？',
        body:
          seats +
          '\n\n' +
          (table.talk && table.modes.includes('chat')
            ? '陪玩只看公开局势和行动结果，异步接话。'
            : '') +
          (table.modes.includes('auto') ? '自主对战会收到公开局势和可选动作，需等待决策。' : '') +
          (table.talk ? '发言时附最近 6 句桌聊。' : '') +
          '最多再请求 ' +
          remaining +
          ' 次，服务商可能计费。' +
          (replace ? '\n' + replace : ''),
        accept: '启用并出发',
        run: () => run(),
        offline: () => run({ ...record, table: { ...table, offline: true } }),
      });
    } else if (replace)
      ask({ title: '替换当前旅程？', body: replace, accept: '替换并出发', run: () => run() });
    else run();
  }
  function choice(
    title: string,
    values: number[],
    active: number,
    select: (n: number) => void,
    label: (n: number) => string,
  ) {
    return (
      <div className="jl-choice" role="group" aria-label={title}>
        <b>{title}</b>
        {values.map((n) => (
          <button
            key={n}
            aria-pressed={active === n}
            onClick={() => {
              select(n);
              audio.play('key');
            }}
          >
            {label(n)}
          </button>
        ))}
      </div>
    );
  }
  const cover = (
    <div className="jl-postcard">
      <div className="jl-photo">
        {img(art['trip-cover'] ? 'trip-cover' : 'card-scape-mint', 'jl-view')}
        {img('wordmark', 'jl-title')}
        <div className="jl-party">
          {['Claude', 'DeepSeek', 'GPT'].map((name) => (
            <span key={name}>{img(name)}</span>
          ))}
        </div>
      </div>
      {img('tape-rose', 'jl-tape')}
      <div className="jl-caption">
        {img('icon-map')} 硅谷街区 <i /> 88 格 <i /> 15 家公司 {img('stars')}
      </div>
    </div>
  );
  return (
    <div className="jl-desk" ref={root}>
      <main className={'jl-book jl-' + page}>
        <div className="jl-coils" aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => (
            <i key={i} />
          ))}
        </div>
        {page === 'cover' ? (
          <>
            {cover}
            <section className="jl-menu">
              <div className="jl-heading">
                {img('chip')}
                <h1>旅行手账</h1>
                {img('rays')}
              </div>
              {last && 'record' in last && (
                <button
                  className="jl-action jl-yellow"
                  id="resumeTrip"
                  onClick={() => begin(last.record, true, last.finished)}
                >
                  {img(last.record.names[0]!)}
                  <span>
                    {last.finished ? '查看上局结算' : '继续旅行'}
                    <small>
                      {last.record.names[0]} · 第 {last.round} / {last.record.limit} 轮
                    </small>
                  </span>
                  <b>›</b>
                </button>
              )}
              <button
                className={'jl-action ' + (last && 'record' in last ? '' : 'jl-yellow')}
                id="newTrip"
                onClick={() => turn('setup')}
              >
                {img('car')}
                <span>开始新旅程</span>
                <b>›</b>
              </button>
              <button className="jl-action" id="loadTrips" onClick={() => turn('saves')}>
                {img('card-library')}
                <span>存档册</span>
                <b>›</b>
              </button>
              <button className="jl-action" id="soundSettings" onClick={() => turn('sound')}>
                {img(art['trip-speech-synthesis'] ? 'trip-speech-synthesis' : 'card-tools')}
                <span>声音设置</span>
                <small>
                  {settings.sfx && settings.sfxVolume
                    ? Math.round(settings.sfxVolume * 100) + '%'
                    : '已静音'}
                </small>
              </button>
              {last && 'error' in last && <small role="alert">{last.error}</small>}
              <button id="lobbyPack" className="jl-link" onClick={manage}>
                管理游戏包
              </button>
            </section>
          </>
        ) : (
          <>
            <header className="jl-top">
              <button className="jl-back" onClick={() => turn(page === 'crew' ? 'setup' : 'cover')}>
                {img('book-home')} {page === 'crew' ? '返回准备' : '返回封面'}
              </button>
              <h1>
                {page === 'crew'
                  ? '同桌安排'
                  : page === 'setup'
                    ? '出发准备'
                    : page === 'sound'
                      ? '声音设置'
                      : '存档册'}
              </h1>
              {img('wordmark')}
            </header>
            {page === 'crew' ? (
              <Crew
                images={art}
                names={names}
                setNames={setNames}
                models={models}
                setModels={setModels}
                modes={modes}
                setModes={setModes}
                talk={talk}
                setTalk={setTalk}
                roster={roster}
                limit={limit}
                done={() => turn('setup')}
              />
            ) : page === 'setup' ? (
              <div className="jl-spread">
                <section className="jl-cast">
                  <h2>{img('chip')} 选择你的 AI 娘</h2>
                  <div className="mt-list">
                    {roles.map((g) => (
                      <button
                        key={g.key}
                        data-role={g.avatar}
                        aria-pressed={role === g}
                        onClick={() => {
                          if (role !== g) {
                            setNames(
                              names.map((name, i) =>
                                i === 0 ? g.avatar : name === g.avatar ? role.avatar : name,
                              ),
                            );
                            audio.play('pick');
                          }
                        }}
                      >
                        <i
                          className="jl-ink"
                          style={{ backgroundColor: roleColors(g.avatar).ink }}
                        />
                        {img(g.avatar)}
                        <b>{g.avatar}</b>
                      </button>
                    ))}
                  </div>
                  <div className="jl-home">
                    {img(role.key + '-mark')}
                    <b>
                      {role.name} · 第 {role.number} 格
                    </b>
                    <span>主场翻三选一</span>
                  </div>
                </section>
                <section className="jl-rules">
                  <h2>{img('card-schedule')} 对局设置</h2>
                  <div className="jl-map">
                    {img(art['trip-cover'] ? 'trip-cover' : 'card-scape-mint')}
                    <div>
                      <small>旅行地图</small>
                      <strong>硅谷街区</strong>
                    </div>
                    <span>88 格 · 15 家公司</span>
                  </div>
                  <div className="jl-seats">
                    <div>
                      <button id="chooseCrew" onClick={() => turn('crew')}>
                        {img(art['table-new-chat'] ? 'table-new-chat' : 'card-branch-chat')}
                        {missing ? '请补选模型' : '同桌安排 · 选择模式'} ›
                      </button>
                      <button
                        className="jl-link"
                        id="reshuffle"
                        onClick={() => {
                          setNames(drawSeats(role.avatar));
                          audio.play('fan');
                        }}
                      >
                        换一组
                      </button>
                    </div>
                    <div>
                      {names.slice(1).map((n, i) => (
                        <span key={n} title={roster.label(models[i] ?? null)}>
                          {img(n)}
                          {n}
                          {models[i] ? <em>{modes[i] === 'chat' ? '陪玩' : '自主'}</em> : null}
                        </span>
                      ))}
                    </div>
                  </div>
                  {choice('对局轮数', lengths, limit, setLimit, (n) => n + ' 轮')}
                  {choice('初始额度', credits, initial, setInitial, (n) => format(n) + ' T')}
                  {choice('电脑速度', speeds, pace, setPace, (n) => (n === 12 ? '快进' : n + '×'))}
                  <small>
                    {missing
                      ? '请在同桌安排里选模型，或改用本地电脑'
                      : budget
                        ? '本局最多请求 ' +
                          budget +
                          ' 次 · ' +
                          (talk ? '桌聊已开启' : '安静决策') +
                          ' · 可能计费'
                        : count
                          ? '桌聊已关闭 · 本局不调用模型'
                          : '本地电脑 · 常驻算力最高者获胜'}
                  </small>
                  <footer>
                    <button id="autoStart" onClick={() => startGame(true)}>
                      托管观战
                    </button>
                    <button className="jl-yellow" id="matchStart" onClick={() => startGame(false)}>
                      开始对局 ›
                    </button>
                  </footer>
                </section>
              </div>
            ) : page === 'saves' ? (
              <section className="jl-slots">
                <h2>
                  {img('card-saved')} 本机存档{' '}
                  <small>每次行动自动保存，手动存档可在对局中写入。</small>
                </h2>
                {slots.map((slot, i) => (
                  <div className="jl-slot" key={i}>
                    <b>{i ? '手动 0' + i : '自动保存'}</b>
                    {slot && 'record' in slot ? (
                      <>
                        {img(slot.record.names[0]!)}
                        <div>
                          <strong>
                            {slot.record.names[0]} 娘 ·{' '}
                            {slot.finished
                              ? '已完赛'
                              : '第 ' + slot.round + ' / ' + slot.record.limit + ' 轮'}
                          </strong>
                          <small>
                            硅谷街区 ·{' '}
                            {new Date(slot.record.time).toLocaleString('zh-CN', { hour12: false })}
                          </small>
                        </div>
                        <button
                          className="jl-yellow"
                          data-load={i}
                          onClick={() => begin(slot.record, !i, slot.finished)}
                        >
                          {slot.finished ? '结算' : '读档'}
                        </button>
                      </>
                    ) : (
                      <span>{slot?.error ?? '还没有留下足迹'}</span>
                    )}
                    {slot && (
                      <button
                        className="jl-link"
                        data-delete={i}
                        onClick={() =>
                          ask({
                            title: '删除这份存档？',
                            body: '删除后无法恢复。其他档位会保留。',
                            accept: '确认删除',
                            run: () => {
                              if (deleteSlot(i)) {
                                setSlots(read());
                                audio.play('close');
                              } else warn('删除失败，请检查本机存储。');
                            },
                          })
                        }
                      >
                        删除
                      </button>
                    )}
                  </div>
                ))}
                {warning && <p role="alert">{warning}</p>}
              </section>
            ) : (
              <SoundPage audio={audio} images={art} />
            )}
          </>
        )}
        {prompt && (
          <dialog
            ref={confirm}
            className="jl-prompt"
            aria-labelledby="jl-question"
            onCancel={() => ask(undefined)}
          >
            <h2 id="jl-question">{prompt.title}</h2>
            <p>{prompt.body}</p>
            <footer>
              <button onClick={() => ask(undefined)}>取消</button>
              {prompt.offline && (
                <button
                  id="offlineTrip"
                  onClick={() => {
                    ask(undefined);
                    prompt.offline?.();
                  }}
                >
                  仅本地
                </button>
              )}
              <button
                className="jl-yellow"
                id="confirmTrip"
                onClick={() => {
                  ask(undefined);
                  prompt.run();
                }}
              >
                {prompt.accept}
              </button>
            </footer>
          </dialog>
        )}
      </main>
    </div>
  );
}
