import type { TranslationShape, zhCN } from './zh-CN';

export const enUS = {
  startup: {
    stage: 'Stage one · Startup foundation',
    ready: 'Desktop host is ready',
    connecting: 'Connecting to the desktop host…',
    quitting: 'Shutting down…',
    quittingDescription: 'Cleaning up resources. Please wait.',
    connectionFailed: 'Desktop connection failed',
    description: 'The window, process bridge, and default interface are connected. Workspace UI and backend capabilities will be added next.',
    footnote: 'This is a startup verification page. The workspace interface comes next.',
    application: 'Application',
  },
  recovery: {
    title: 'Interface failed to load',
    reload: 'Reload',
  },
  errors: {
    startupTitle: 'LimeA failed to start',
    userDataPath: 'LIMEA_USER_DATA_DIR must be an absolute path',
    requestSource: 'The request did not originate from the main application interface',
    bridgeMissing: 'The desktop bridge is unavailable. Restart LimeA.',
    hostDisposed: 'The interface host has been disposed',
    containerMissing: 'The interface mount element is missing',
  },
  language: {
    label: 'Interface language',
  },
} satisfies TranslationShape<typeof zhCN>;
