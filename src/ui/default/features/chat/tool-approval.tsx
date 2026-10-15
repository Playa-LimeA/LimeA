import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ToolApproval } from '../../../../shared/contracts/approvals';

export function ToolApprovalPrompt({
  services,
  sessionId,
  running,
}: {
  services: DesktopApi;
  sessionId: string | null;
  running: boolean;
}) {
  const { t } = useTranslation('shell');
  const [items, setItems] = useState<ToolApproval[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    if (!sessionId || !running) return;
    const poll = async () => {
      try {
        const result = await services.listApprovals(sessionId);
        if (!disposed) setItems(result);
      } catch {
        /* 下一次读取已保存请求，不重发工具 */
      }
      if (!disposed) timer = setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [services, sessionId, running]);
  const decide = async (approvalId: string, approved: boolean) => {
    if (pending) return;
    setPending(approvalId);
    setFailed(false);
    try {
      await services.decideApproval({ approvalId, approved });
      setItems((previous) => previous.filter((item) => item.request.approvalId !== approvalId));
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  };
  const visible = running ? items.filter((item) => item.sessionId === sessionId) : [];
  if (!visible.length) return null;
  return (
    <div className="tool-approval-prompt" role="region" aria-label={t('chat.approvalTitle')}>
      {visible.map((item) => (
        <div key={item.request.approvalId}>
          <strong>{t('chat.approvalTitle')}</strong>
          <code title={item.path}>{item.path}</code>
          <p>{t('chat.approvalReadScope')}</p>
          <div className="tool-approval-actions">
            <button
              type="button"
              disabled={pending !== null}
              onClick={() => void decide(item.request.approvalId, true)}
            >
              {t('chat.approvalApprove')}
            </button>
            <button
              type="button"
              disabled={pending !== null}
              onClick={() => void decide(item.request.approvalId, false)}
            >
              {t('chat.approvalReject')}
            </button>
          </div>
        </div>
      ))}
      {failed && <p role="alert">{t('chat.approvalFailed')}</p>}
    </div>
  );
}
