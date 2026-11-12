import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export function MemorySettingsSection({
  id,
  title,
  icon: Icon,
  description,
  children,
}: {
  id: string;
  title: string;
  icon: LucideIcon;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="memory-settings-section" aria-labelledby={id}>
      <div className="memory-settings-section-heading">
        <h2 id={id} className="settings-preference-heading">
          <Icon aria-hidden="true" />
          {title}
        </h2>
        {description && <p className="memory-settings-note">{description}</p>}
      </div>
      {children}
    </section>
  );
}
