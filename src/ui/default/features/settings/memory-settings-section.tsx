import type { ReactNode } from 'react';
import { ScrapbookIcon, type ScrapbookIconSpec } from '../../components/scrapbook-icon';

export function MemorySettingsSection({
  id,
  title,
  icon,
  description,
  children,
}: {
  id: string;
  title: string;
  icon: ScrapbookIconSpec;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="memory-settings-section" aria-labelledby={id}>
      <div className="memory-settings-section-heading">
        <h2 id={id} className="settings-preference-heading">
          <ScrapbookIcon {...icon} />
          {title}
        </h2>
        {description && <p className="memory-settings-note">{description}</p>}
      </div>
      {children}
    </section>
  );
}
