export const BROWSER_GUEST_WEBVIEW_ARG = '--limea-browser-webview';

export const BROWSER_GUEST_IPC = {
  command: 'limea:browser:guest:command',
  ready: 'limea:browser:guest:ready',
  inputApplied: 'limea:browser:guest:input-applied',
} as const;

/** The private channel is consumed only in the trusted main-frame preload. */
export type BrowserGuestCommand =
  | { type: 'create'; pageId: string; ticket: string; partition: string }
  | { type: 'remove'; pageId: string; ticket: string }
  | { type: 'show'; pageId: string | null }
  | { type: 'input'; pageId: string; ticket: string; sequence: number; blocked: boolean };
