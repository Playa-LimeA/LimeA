import { useState } from 'react';
import { Blocks } from 'lucide-react';

export function InstalledPluginIcon({
  url,
  label,
  className = 'plugin-market-icon',
}: {
  url: string | null | undefined;
  label?: string;
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <span
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
    >
      {url && url !== failedUrl ? (
        <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailedUrl(url)} />
      ) : (
        <Blocks aria-hidden="true" />
      )}
    </span>
  );
}
