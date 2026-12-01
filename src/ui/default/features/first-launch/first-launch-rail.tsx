import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { FIRST_LAUNCH_STEPS } from './first-launch-draft';

/**
 * `current` 为 -1 表示出发，配置步骤之后是抵达。
 */
export function FirstLaunchRail({ current }: { current: number }) {
  const { t } = useTranslation('shell');
  const stations = ['departure', ...FIRST_LAUNCH_STEPS, 'arrival'] as const;
  // 轨道上的已行驶比例：出发站在 0%，终点站在 100%。
  const progress = ((current + 1) / (stations.length - 1)) * 100;
  return (
    <nav
      aria-label={
        current < 0
          ? t('firstLaunch.steps.departure')
          : current === FIRST_LAUNCH_STEPS.length
            ? t('firstLaunch.steps.arrival')
            : t('firstLaunch.stepLabel', { current: current + 1, total: FIRST_LAUNCH_STEPS.length })
      }
      className="first-launch-rail"
      style={{ '--first-launch-rail-progress': `${progress}%` } as CSSProperties}
    >
      <span aria-hidden="true" className="first-launch-rail-track" />
      <ol>
        {stations.map((station, index) => {
          const position = index - 1;
          const state = position < current ? 'done' : position === current ? 'current' : 'todo';
          return (
            <li
              aria-current={state === 'current' ? 'step' : undefined}
              data-state={state}
              key={station}
            >
              <span aria-hidden="true" className="first-launch-rail-stop" />
              <span className="first-launch-rail-label">{t(`firstLaunch.steps.${station}`)}</span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
