import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { I18nextProvider } from 'react-i18next';
import type { UiPlugin } from '../../plugins/renderer/ui-plugin';
import { PluginToolPresentationProvider } from '../../plugins/renderer/tool-presentation';
import { WorkspacePage } from './features/chat/workspace-page';
import { applyAccentColor } from './theme/accent-color';
import { applyMarkdownTypography } from './theme/markdown-typography';
import { applyThemeColors } from './theme/theme-colors';
import './theme/base.css';

export const defaultUi: UiPlugin = {
  id: 'limea.default-ui',
  mount({ container, services, i18n }) {
    // 尽早恢复上次选择的外观设置；读取失败静默保留 tokens.css 默认值。
    void services
      .getAppearanceSettings()
      .then((settings) => {
        applyAccentColor(settings);
        applyThemeColors(settings);
        applyMarkdownTypography(settings.markdownTypography);
      })
      .catch(() => {});
    const root = createRoot(container);
    root.render(
      <StrictMode>
        <I18nextProvider i18n={i18n}>
          <MantineProvider forceColorScheme="dark">
            <PluginToolPresentationProvider services={services}>
              <WorkspacePage services={services} />
            </PluginToolPresentationProvider>
          </MantineProvider>
        </I18nextProvider>
      </StrictMode>,
    );
    return () => root.unmount();
  },
};
