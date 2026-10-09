import type { DesktopApi } from '../shared/contracts/app';

declare global {
  interface Window {
    limea?: DesktopApi;
  }
}
