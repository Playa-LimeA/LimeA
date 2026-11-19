import { cn } from 'cn';
import './text-shimmer.css';

export function TextShimmer({
  children,
  active,
  className,
}: {
  children: string;
  active: boolean;
  className?: string;
}) {
  if (!active) return <span className={className}>{children}</span>;

  return (
    <span className={cn('text-shimmer', className)}>
      <span className="text-shimmer-label">{children}</span>
      <span className="text-shimmer-highlight" aria-hidden="true" data-label={children} />
    </span>
  );
}
