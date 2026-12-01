// 必须在组件样式前建立 Tailwind 层级顺序（base -> components -> utilities），避免组件样式先把 components 注册在 base 之前。
import './theme/base.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createTheme, MantineProvider } from '@mantine/core';
import { I18nextProvider } from 'react-i18next';
import type { UiPlugin } from '../../plugins/renderer/ui-plugin';
import { PluginToolPresentationProvider } from '../../plugins/renderer/tool-presentation';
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

/** 主进程以 `?surface=first-launch` 打开首次配置引导窗口，其余入口为工作区主窗口。 */
function isFirstLaunchSurface(): boolean {
  return new URLSearchParams(window.location.search).get('surface') === 'first-launch';
}

export const defaultUi: UiPlugin = {
  id: 'limea.default-ui',
  mount({ container, services, i18n }) {
    const root = createRoot(container);
    root.render(
      <StrictMode>
        <I18nextProvider i18n={i18n}>
          <AppearanceSettingsProvider services={services}>
            <ThemeProvider>
              {isFirstLaunchSurface() ? (
                // 引导窗口只能调用首次配置所需的接口，不挂载依赖插件通道的工具展示。
                <FirstLaunchWizard services={services} />
              ) : (
                <PluginToolPresentationProvider services={services}>
                  <WorkspacePage services={services} />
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
