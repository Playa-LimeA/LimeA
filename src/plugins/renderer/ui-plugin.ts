import type { DesktopApi } from '../../shared/contracts/app';
import type { i18n } from 'i18next';

export interface UiPlugin {
  id: string;
  mount(options: { container: HTMLElement; services: DesktopApi; i18n: i18n }): () => void;
}
