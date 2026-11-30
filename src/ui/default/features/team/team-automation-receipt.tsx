import type { ReactNode } from 'react';

export function TeamAutomationReceipt({
  automationId,
  onOpenAutomation,
  children,
}: {
  automationId: string;
  onOpenAutomation: (id: string) => void;
  children: ReactNode;
}) {
  return (
    <div className="team-letter-receipt">
      <button
        type="button"
        className="team-member-mention"
        onClick={() => onOpenAutomation(automationId)}
      >
        {children}
      </button>
    </div>
  );
}
