import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type { UiPlugin } from '../../plugins/renderer/ui-plugin';
import { StartupPage } from './components/startup-page';
import './theme/base.css';

export const defaultUi: UiPlugin = {
  id: 'limea.default-ui',
  mount({ container, services, i18n }) {
    const root = createRoot(container);
    root.render(<StrictMode><I18nextProvider i18n={i18n}><StartupPage services={services} /></I18nextProvider></StrictMode>);
    return () => root.unmount();
  },
};
