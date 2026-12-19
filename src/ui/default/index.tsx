// 必须在组件样式前建立 Tailwind 层级顺序（base -> components -> utilities），避免组件样式先把 components 注册在 base 之前。
import './theme/base.css';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { createTheme, MantineProvider } from '@mantine/core';
import { I18nextProvider } from 'react-i18next';
import type { UiPlugin } from '../../plugins/renderer/ui-plugin';
import { PluginToolPresentationProvider } from '../../plugins/renderer/tool-presentation';
import { ExternalFileIconLoader } from './components/external-file-icon';
import { WorkspacePage } from './features/chat/workspace-page';
import { FirstLaunchWizard } from './features/first-launch/first-launch-wizard';
import { AppearanceSettingsProvider } from './theme/appearance-settings-context';
import { useColorScheme } from './theme/use-theme';
import type { ReactNode } from 'react';

const theme = createTheme({ focusRing: 'never' });

function ThemeProvider({ children }: { children: ReactNode }) {
  const colorScheme = useColorScheme();
  return (
    <MantineProvider theme={theme} forceColorScheme={colorScheme}>
      {children}
    </MantineProvider>
  );
}

// 游戏中心只在独立窗口按需加载，不进入主窗口首屏。
const GameCenterApp = lazy(() =>
  import('./features/game-center/game-center-app').then((module) => ({
    default: module.GameCenterApp,
  })),
);

/** 主进程以 `?surface=` 打开首次配置引导窗口和游戏中心窗口，其余入口为工作区主窗口。 */
function readSurface(): 'workspace' | 'first-launch' | 'game-center' {
  const surface = new URLSearchParams(window.location.search).get('surface');
  return surface === 'first-launch' || surface === 'game-center' ? surface : 'workspace';
}

export const defaultUi: UiPlugin = {
  id: 'limea.default-ui',
  mount({ container, services, i18n }) {
    const root = createRoot(container);
    const surface = readSurface();
    root.render(
      <StrictMode>
        <I18nextProvider i18n={i18n}>
          <AppearanceSettingsProvider services={services}>
            <ThemeProvider>
              {surface === 'first-launch' ? (
                // 引导窗口只能调用首次配置所需的接口，不挂载依赖插件通道的工具展示。
                <FirstLaunchWizard services={services} />
              ) : surface === 'game-center' ? (
                <Suspense fallback={null}>
                  <GameCenterApp services={services} />
                </Suspense>
              ) : (
                <PluginToolPresentationProvider services={services}>
                  <ExternalFileIconLoader.Provider value={services.files.getExternalOpenIcons}>
                    <WorkspacePage services={services} />
                  </ExternalFileIconLoader.Provider>
                </PluginToolPresentationProvider>
              )}
            </ThemeProvider>
          </AppearanceSettingsProvider>
        </I18nextProvider>
      </StrictMode>,
    );
    return () => root.unmount();
  },
};
