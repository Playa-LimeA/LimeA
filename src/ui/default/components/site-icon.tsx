import { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { loadSiteIcon, siteOrigin } from './site-icon-cache';

export function SiteIcon({ className = 'site-icon', url }: { className?: string; url: string }) {
  const [icon, setIcon] = useState<string | null>(null);
  const external = siteOrigin(url) !== null;

  useEffect(() => {
    if (!external) return;
    let active = true;
    void loadSiteIcon(url).then((value) => {
      if (active) setIcon(value);
    });
    return () => {
      active = false;
    };
  }, [external, url]);

  if (!external) return null;
  if (!icon) return <Globe aria-hidden="true" className={className} size={14} strokeWidth={1.8} />;
  return (
    <img alt="" aria-hidden="true" className={className} onError={() => setIcon(null)} src={icon} />
  );
}
