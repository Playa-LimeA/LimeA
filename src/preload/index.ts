import { contextBridge } from 'electron';
import { createDesktopApi } from './desktop-api';

contextBridge.exposeInMainWorld('limea', createDesktopApi());
