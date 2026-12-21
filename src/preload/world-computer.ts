import { ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  computerControl,
  computerMaximized,
  computerSearch,
  type ComputerControls,
} from '../shared/games/limea-world/computer';

export function createComputerControls(): ComputerControls {
  return {
    search: (request) => ipcRenderer.invoke(computerSearch, request),
    minimize: () => ipcRenderer.send(computerControl, 'minimize'),
    toggleMaximize: () => ipcRenderer.send(computerControl, 'toggle-maximize'),
    onMaximizedChange(listener) {
      const changed = (_event: IpcRendererEvent, maximized: boolean) => listener(maximized);
      ipcRenderer.on(computerMaximized, changed);
      ipcRenderer.send(computerControl, 'sync');
      return () => {
        ipcRenderer.removeListener(computerMaximized, changed);
      };
    },
  };
}
