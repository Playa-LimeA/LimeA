import { speechOptions } from '../../shared/contracts/speech-channels';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SpeechPanelModule, SpeechPanelContext } from '@limea/plugin-api/browser';
import type { JsonValue } from '@limea/plugin-api';
import type { SpeechChannelView } from '../../shared/contracts/speech-channels';
import { speechError, speechErrorCode } from '../../shared/contracts/speech-error';
import { Button } from '../../ui/default/components/ui/button';
import { speechFeedback } from '../../ui/default/features/speech/speech-feedback';

export function SpeechPanel(props: {
  disabled: boolean;
  channel: SpeechChannelView;
  language: string;
  onOptions: (options: Record<string, JsonValue>) => void;
  onSecret: (slot: string, value: string | null) => void;
  chooseFile: () => Promise<string | null>;
  preview: (text: string) => Promise<void>;
  stopPlayback: () => Promise<void>;
  action: (
    name: string,
    input: JsonValue,
    signal: AbortSignal,
    onProgress?: Parameters<SpeechPanelContext['action']>[2],
  ) => Promise<JsonValue>;
  fallback: () => void;
}) {
  const { t } = useTranslation('shell');
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const { channel, language } = props;
  useEffect(() => {
    const parent = container.current!;
    const shadow = parent.shadowRoot ?? parent.attachShadow({ mode: 'open' });
    const content = document.createElement('div'),
      overlay = document.createElement('div'),
      style = document.createElement('style');
    style.textContent =
      ':host{display:block;color:inherit;font:inherit}*,*::before,*::after{box-sizing:border-box}button,input,textarea,select{font:inherit}';
    shadow.replaceChildren(style, content, overlay);
    const controller = new AbortController();
    const active = () =>
      !controller.signal.aborted &&
      latest.current.channel.descriptor.id === channel.descriptor.id &&
      latest.current.channel.configuration.revision === channel.configuration.revision &&
      latest.current.channel.digest === channel.digest;
    const assertActive = () => {
      if (!active()) throw speechError('speech-cancelled');
      if (latest.current.disabled) throw speechError('speech-busy');
    };
    let cleanup: (() => void) | undefined;
    setError('');
    const run = async () => {
      let stage: 'load' | 'mount' = 'load';
      try {
        if (!channel.resourceBase || !channel.descriptor.panel)
          throw speechError('speech-panel-load-failed');
        const entry = new URL(channel.descriptor.panel, channel.resourceBase);
        if (retry) entry.hash = 'retry-' + retry;
        const url = entry.href;
        const module = (await import(/* @vite-ignore */ url)) as SpeechPanelModule;
        if (controller.signal.aborted) return;
        if (typeof module.mount !== 'function') throw speechError('speech-panel-load-failed');
        stage = 'mount';
        const result = await module.mount(content, {
          language,
          configuration: structuredClone(channel.configuration),
          overlayContainer: overlay,
          signal: controller.signal,
          updateOptions: (v) => {
            if (!active() || latest.current.disabled) return;
            try {
              const value = speechOptions.parse(v);
              if (
                Object.keys(value).some(
                  (key) =>
                    !channel.descriptor.fields.some((f) => f.key === key && f.type !== 'secret'),
                )
              )
                throw new Error();
              latest.current.onOptions(value);
              setError('');
            } catch {
              setError('speech-config-invalid');
            }
          },
          setSecret: (name, value) => {
            if (!active() || latest.current.disabled) return;
            if (
              !channel.descriptor.fields.some((f) => f.key === name && f.type === 'secret') ||
              (value !== null && (typeof value !== 'string' || value.length > 8192))
            ) {
              setError('speech-config-invalid');
              return;
            }
            latest.current.onSecret(name, value);
            setError('');
          },
          chooseFile: () => {
            assertActive();
            return latest.current.chooseFile();
          },
          preview: (text) => {
            assertActive();
            return latest.current.preview(text);
          },
          stopPlayback: () => {
            assertActive();
            return latest.current.stopPlayback();
          },
          action: (name, input, onProgress) => {
            assertActive();
            return latest.current.action(name, input, controller.signal, onProgress);
          },
        });
        if (typeof result === 'function') {
          if (controller.signal.aborted) result();
          else cleanup = result;
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          controller.abort();
          shadow.replaceChildren();
          setError(
            stage === 'load' || speechErrorCode(error) === 'speech-panel-load-failed'
              ? 'speech-panel-load-failed'
              : 'speech-panel-mount-failed',
          );
        }
      }
    };
    void run();
    return () => {
      controller.abort();
      try {
        cleanup?.();
      } catch {
        // 插件清理失败不能使宿主设置页崩溃。
      } finally {
        shadow.replaceChildren();
      }
    };
  }, [
    channel.resourceBase,
    channel.descriptor.panel,
    channel.configuration.configurationId,
    channel.configuration.revision,
    language,
    retry,
  ]);
  return (
    <div className="speech-plugin-panel" inert={props.disabled} aria-busy={props.disabled}>
      <div ref={container} />
      {error && (
        <div role="alert">
          <p>{speechFeedback(t, error)}</p>
          <div className="search-settings-actions">
            <Button type="button" variant="outline" onClick={() => setRetry((v) => v + 1)}>
              {t('speechPlugins.retry')}
            </Button>
            {channel.descriptor.fields.length > 0 && (
              <Button type="button" variant="ghost" onClick={props.fallback}>
                {t('speechPlugins.basicForm')}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
