import type { JsonValue } from './index.d.ts';
import type { PublicSpeechConfiguration } from './speech.d.ts';
export interface SpeechPanelContext {
  language: string;
  configuration: PublicSpeechConfiguration;
  overlayContainer: HTMLElement;
  updateOptions(values: Record<string, JsonValue>): void;
  setSecret(name: string, value: string | null): void;
  chooseFile(): Promise<string | null>;
  preview(text: string): Promise<void>;
  stopPlayback(): Promise<void>;
  action(
    name: string,
    input: JsonValue,
    onProgress?: (value: { fraction?: number; message?: string }) => void,
  ): Promise<JsonValue>;
  signal: AbortSignal;
}
export interface SpeechPanelModule {
  mount(
    container: HTMLElement,
    context: SpeechPanelContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}
export interface BackgroundContext {
  /** 宿主撤销背景时触发；插件应停止动画并释放资源。 */
  signal: AbortSignal;
}
export interface BackgroundModule {
  mount(
    container: HTMLElement,
    context: BackgroundContext,
  ): void | (() => void) | Promise<void | (() => void)>;
}
