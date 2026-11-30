import { useRef, useState, type ReactNode } from 'react';
import { Clock3 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Automation } from '../../../../shared/contracts/automations';
import { Switch } from '../../components/ui/switch';
import { describeAutomationCardSchedule, formatDateTime } from '../automations/automation-format';

export function TeamFollowUpList({
  plans,
  services,
  refresh,
  onOpenAutomation,
  renderAvatar,
  describeAudience,
}: {
  plans: readonly Automation[];
  services: DesktopApi;
  refresh: () => Promise<void>;
  onOpenAutomation: (id: string) => void;
  renderAvatar?: (plan: Automation) => ReactNode;
  describeAudience?: (plan: Automation) => string;
}) {
  const { t } = useTranslation('shell');
  const working = useRef(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  async function toggle(id: string, enabled: boolean) {
    if (working.current) return;
    working.current = true;
    setSaving(true);
    setFailed(null);
    try {
      await services.updateAutomation(id, enabled ? { resume: true } : { pause: true });
    } catch {
      setFailed(id);
    } finally {
      await refresh();
      working.current = false;
      setSaving(false);
    }
  }

  return (
    <ul className="team-follow-up-list">
      {plans.map((plan) => (
        <li key={plan.automationId}>
          {renderAvatar?.(plan) ?? <Clock3 aria-hidden="true" />}
          <div>
            <button type="button" onClick={() => onOpenAutomation(plan.automationId)}>
              {plan.title}
            </button>
            <small>
              {[
                describeAudience?.(plan),
                describeAutomationCardSchedule(plan, t),
                plan.nextRunAt && plan.lifecycleStatus === 'active'
                  ? formatDateTime(plan.nextRunAt)
                  : undefined,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
            {failed === plan.automationId && (
              <small role="alert">{t('chat.automations.actionFailed')}</small>
            )}
          </div>
          <Switch
            aria-label={plan.title}
            checked={plan.lifecycleStatus === 'active'}
            disabled={saving}
            onCheckedChange={(enabled) => void toggle(plan.automationId, enabled)}
          />
        </li>
      ))}
    </ul>
  );
}
