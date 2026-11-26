// 必须在组件样式前建立 Tailwind 层级顺序（base -> components -> utilities），避免组件样式先把 components 注册在 base 之前。
import './theme/base.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createTheme, MantineProvider } from '@mantine/core';
import { I18nextProvider } from 'react-i18next';
import type { UiPlugin } from '../../plugins/renderer/ui-plugin';
import { PluginToolPresentationProvider } from '../../plugins/renderer/tool-presentation';
import { WorkspacePage } from './features/chat/workspace-page';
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

export const defaultUi: UiPlugin = {
  id: 'limea.default-ui',
  mount({ container, services, i18n }) {
    const root = createRoot(container);
    root.render(
      <StrictMode>
        <I18nextProvider i18n={i18n}>
          <AppearanceSettingsProvider services={services}>
            <ThemeProvider>
              <PluginToolPresentationProvider services={services}>
                <WorkspacePage services={services} />
              </PluginToolPresentationProvider>
            </ThemeProvider>
          </AppearanceSettingsProvider>
        </I18nextProvider>
      </StrictMode>,
    );
    return () => root.unmount();
  },
};
