import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

const PEEK_MS = 4000;

/**
 * 你的词卡：平时背面朝上。按住翻开、松开盖上；也可以点一下翻开 4 秒再自动盖上，
 * 方便一边看词一边打字。界面上任何地方都不写“你是卧底”。
 */
export function WordCard({ word }: { word: string }) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const timer = useRef(0);
  const held = useRef(false);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const peek = () => {
    window.clearTimeout(timer.current);
    setOpen(true);
    timer.current = window.setTimeout(() => setOpen(false), PEEK_MS);
  };
  return (
    <button
      aria-label={
        open
          ? t('gameCenter.undercover.wordShown', { word })
          : t('gameCenter.undercover.wordHidden')
      }
      aria-pressed={open}
      className="uc-word-card"
      data-open={open || undefined}
      onClick={() => {
        if (held.current) {
          held.current = false;
          return;
        }
        peek();
      }}
      onKeyDown={(event) => {
        if (event.key === ' ' && !event.repeat) {
          event.preventDefault();
          setOpen(true);
        }
      }}
      onKeyUp={(event) => {
        if (event.key === ' ') setOpen(false);
      }}
      onPointerDown={() => {
        timer.current = window.setTimeout(() => {
          held.current = true;
          setOpen(true);
        }, 180);
      }}
      onPointerLeave={() => {
        if (held.current) {
          held.current = false;
          setOpen(false);
        }
      }}
      onPointerUp={() => {
        if (held.current) setOpen(false);
        else window.clearTimeout(timer.current);
      }}
      type="button"
    >
      <span className="uc-word-card-inner">
        <span className="uc-word-card-back">
          <span className="uc-word-card-mark">?</span>
          <span>{t('gameCenter.undercover.peekHint')}</span>
        </span>
        <span className="uc-word-card-front">
          <span className="uc-word-card-label">{t('gameCenter.undercover.yourWord')}</span>
          <strong>{word}</strong>
        </span>
      </span>
    </button>
  );
}
