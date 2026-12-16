import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** 对局页的弹窗：点遮罩或按 Esc 关闭，打开时焦点落在关闭按钮上，关闭后还给原来的元素。 */
export function Modal({
  label,
  className,
  onClose,
  children,
}: {
  label: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const close = useRef<HTMLButtonElement>(null);
  const done = useRef(onClose);
  done.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    // 捕获阶段处理并标记已处理：游戏中心外壳收到未处理的 Esc 会退出游戏。
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      done.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, []);
  return (
    <div
      className="ms-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        aria-label={label}
        aria-modal="true"
        className={`ms-modal ${className ?? ''}`}
        role="dialog"
      >
        <header className="ms-modal-head">
          <h2>{label}</h2>
          <button
            aria-label={t('gameCenter.mysteryScript.close')}
            className="ms-icon-button"
            onClick={onClose}
            ref={close}
            type="button"
          >
            <X aria-hidden="true" size={18} />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
