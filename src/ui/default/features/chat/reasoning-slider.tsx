import { ScrapbookIcon } from '../../components/scrapbook-icon';
// Adapted from ZCode ComposerModelMenu.tsx and composer-thought-slider.css.
// Copyright 2026 Z.AI Co., Ltd. Licensed under Apache-2.0; see LICENSES/ZCode-LICENSE.txt.
// Changes: LimeA popover, explicit model-supported levels and theme tokens.
import { useId, useRef, type CSSProperties } from 'react';
import { Brain, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import './reasoning-slider.css';

const bubbles = Array.from({ length: 24 }, (_, index) => ({
  top: `${12 + ((index * 19) % 72)}%`,
  size: `${2 + (index % 3)}px`,
  duration: `${2.1 + (index % 4) * 0.24}s`,
  delay: `${-index * 0.37}s`,
  drift: `${(index % 2 === 0 ? -1 : 1) * (4 + ((index * 3) % 5))}px`,
}));
const speedLines = Array.from({ length: 4 }, (_, index) => ({
  top: `${24 + index * 17}%`,
  width: `${10 + (index % 2) * 6}px`,
  duration: `${1.25 + (index % 3) * 0.18}s`,
  delay: `${-index * 0.43}s`,
}));
const isOff = (level: string) => level === 'off' || level === 'none';

export function ReasoningSlider({
  levels,
  value,
  disabled,
  labelFor,
  triggerLabel,
  hint,
  onChange,
}: {
  levels: readonly string[];
  value: string;
  disabled: boolean;
  labelFor: (level: string) => string;
  triggerLabel?: string;
  hint: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation('shell');
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  // 关闭在最左端，其余档位保持模型声明的顺序，不推导额外强度或关闭能力。
  const stops = [...levels.filter(isOff), ...levels.filter((level) => !isOff(level))];
  const index = stops.indexOf(value);
  const progress = stops.length > 1 ? Math.max(0, index) / (stops.length - 1) : 0;
  const filled = index >= 0 && !isOff(value);
  const maximum = filled && index === stops.length - 1;
  const selectIndex = (position: number) => {
    const level = stops[position];
    if (!disabled && level && level !== value) onChange(level);
  };

  return (
    <div className="chat-composer-select chat-composer-reasoning-select cy-composer__thinking">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="ui-select-trigger chat-composer-select-trigger"
            aria-label={`${t('chat.reasoningStrength')}: ${labelFor(value)}`}
            title={`${labelFor(value)} · ${hint}`}
            disabled={disabled}
          >
            <span aria-hidden="true" className="ui-select-leading-icon">
              <ScrapbookIcon name="reasoning-still" fallback={Brain} className="size-icon-md" />
            </span>
            <span className="ui-select-value">
              {triggerLabel && triggerLabel + ' '}
              {labelFor(value)}
            </span>
            <ChevronDown aria-hidden="true" className="ui-select-chevron" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          className="reasoning-slider-popover"
          aria-label={t('chat.reasoningStrength')}
          onOpenAutoFocus={(event) => {
            if (input.current) {
              event.preventDefault();
              input.current.focus();
            }
          }}
        >
          <div className="reasoning-slider-heading">
            <span>{t('chat.reasoningStrength')}</span>
            <strong>{labelFor(value)}</strong>
          </div>
          <span id={hintId} className="sr-only">
            {hint}
          </span>
          {stops.length > 1 && (
            <div className="reasoning-slider" data-disabled={disabled}>
              <div className="reasoning-slider-art" aria-hidden="true">
                <div className="reasoning-slider-track">
                  <div
                    className="reasoning-slider-fill"
                    data-max={maximum}
                    style={{ width: filled ? `calc(14px + (100% - 28px) * ${progress})` : 0 }}
                  >
                    {maximum &&
                      !disabled &&
                      bubbles.map((bubble, number) => (
                        <span
                          className="reasoning-slider-bubble"
                          key={number}
                          style={
                            {
                              '--bubble-top': bubble.top,
                              '--bubble-size': bubble.size,
                              '--bubble-duration': bubble.duration,
                              '--bubble-delay': bubble.delay,
                              '--bubble-drift': bubble.drift,
                            } as CSSProperties
                          }
                        >
                          <span />
                        </span>
                      ))}
                    {maximum &&
                      !disabled &&
                      speedLines.map((line, number) => (
                        <span
                          className="reasoning-slider-speed-line"
                          key={number}
                          style={
                            {
                              '--line-top': line.top,
                              '--line-width': line.width,
                              '--line-duration': line.duration,
                              '--line-delay': line.delay,
                            } as CSSProperties
                          }
                        >
                          <span />
                        </span>
                      ))}
                  </div>
                </div>
                <div className="reasoning-slider-stops" data-max={maximum}>
                  {stops.map((level, position) => (
                    <span
                      key={level}
                      data-filled={filled && position <= index}
                      title={labelFor(level)}
                    />
                  ))}
                </div>
                <div
                  className="reasoning-slider-thumb"
                  style={{ left: `calc((100% - 28px) * ${progress})` }}
                />
              </div>
              <input
                ref={input}
                type="range"
                className="reasoning-slider-input"
                min={0}
                max={stops.length - 1}
                step={1}
                value={Math.max(0, index)}
                disabled={disabled}
                aria-label={t('chat.reasoningStrength')}
                aria-valuetext={labelFor(value)}
                aria-describedby={hintId}
                data-levels={JSON.stringify(stops)}
                onChange={(event) => selectIndex(Number(event.currentTarget.value))}
              />
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
