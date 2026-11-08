import type { i18n } from 'i18next';

export function showRecovery(container: HTMLElement, error: unknown, i18n?: i18n): void {
  const message = document.createElement('p');
  message.textContent = error instanceof Error ? error.message : String(error);
  const title = document.createElement('h1');
  title.textContent = i18n?.t('recovery.title') ?? 'Interface failed to load';
  const retry = document.createElement('button');
  retry.textContent = i18n?.t('recovery.reload') ?? 'Reload';
  retry.onclick = () => window.location.reload();
  const panel = document.createElement('main');
  panel.style.cssText =
    'padding:48px;font-family:system-ui;color:var(--foreground,CanvasText);background:var(--background,Canvas);min-height:100vh;box-sizing:border-box';
  panel.append(title, message, retry);
  container.replaceChildren(panel);
}
