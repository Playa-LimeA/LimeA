import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  GameCenterErrorCode,
  GameCharacterOption,
} from '../../../../../../shared/contracts/game-center';
import type {
  MysteryMatchView,
  MysteryScriptSummary,
} from '../../../../../../shared/games/mystery-script/view';
import type { GamePageProps } from '../../game-registry';
import { Library } from './library';
import { errorCode, errorText, request } from './match-client';
import { MatchScreen } from './match';
import { Setup } from './setup';
import './mystery-script.css';

/**
 * 剧本杀：首页（继续对局、已安装、剧本库、导入）→ 剧本详情与选角 → 对局 → 复盘。
 * 流程和视角裁剪都在后台；界面只显示后台推送的视图。设计见 docs/games/mystery-script-design.md。
 */
export default function MysteryScript({ services, resumeMatchId }: GamePageProps) {
  const { t } = useTranslation();
  const [characters, setCharacters] = useState<GameCharacterOption[]>();
  const [speechEnabled, setSpeechEnabled] = useState(false);
  const [script, setScript] = useState<MysteryScriptSummary | null>(null);
  const [match, setMatch] = useState<MysteryMatchView | null>(null);
  const [error, setError] = useState<GameCenterErrorCode>();
  const [libraryKey, setLibraryKey] = useState(0);

  useEffect(() => {
    let alive = true;
    void Promise.all([
      services.gameCenterRequest({ op: 'list-characters' }),
      services.gameCenterRequest({ op: 'speech-voices' }).catch(() => null),
    ])
      .then(([list, voices]) => {
        if (!alive) return;
        setCharacters(
          list.op === 'list-characters'
            ? [...list.characters].sort((a, b) => a.name.localeCompare(b.name))
            : [],
        );
        setSpeechEnabled(voices?.op === 'speech-voices' && voices.enabled);
      })
      .catch(() => alive && setCharacters([]));
    return () => {
      alive = false;
    };
  }, [services]);

  const resume = useCallback(
    async (matchId: string) => {
      setError(undefined);
      try {
        const opened = await request(services, { op: 'get-match', matchId });
        if (opened.op !== 'match' || opened.game !== 'mystery-script') return;
        if (opened.view.status === 'paused' && !opened.view.unavailable) {
          const resumed = await request(services, { op: 'resume', matchId });
          if (resumed.op === 'match' && resumed.game === 'mystery-script') {
            setMatch(resumed.view);
            return;
          }
        }
        setMatch(opened.view);
      } catch (failure) {
        setError(errorCode(failure));
      }
    },
    [services],
  );

  const resumed = useRef(false);
  useEffect(() => {
    if (!resumeMatchId || resumed.current) return;
    resumed.current = true;
    void resume(resumeMatchId);
  }, [resume, resumeMatchId]);

  const home = () => {
    setMatch(null);
    setScript(null);
    setLibraryKey((value) => value + 1);
  };

  return (
    <div className="mystery-script">
      {match ? (
        <MatchScreen
          characters={characters ?? []}
          initial={match}
          key={match.id}
          onExit={home}
          readAloud={speechEnabled}
          services={services}
        />
      ) : script ? (
        <Setup
          characters={characters}
          onBack={() => setScript(null)}
          onStarted={setMatch}
          services={services}
          summary={script}
        />
      ) : (
        <Library
          key={libraryKey}
          onOpenScript={setScript}
          onResume={(id) => void resume(id)}
          services={services}
        />
      )}
      {error && !match ? (
        <p className="ms-toast" role="alert">
          {errorText(t, error)}
        </p>
      ) : null}
    </div>
  );
}
