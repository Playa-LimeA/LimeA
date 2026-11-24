import { Skeleton as HeroSkeleton, type SkeletonProps } from '@heroui/react/skeleton';
import { cn } from 'cn';
import './skeleton.css';

function Skeleton({
  className,
  ...props
}: React.ComponentProps<'div'> & Pick<SkeletonProps, 'render'>) {
  return (
    <HeroSkeleton
      animationType="pulse"
      data-slot="skeleton"
      className={cn('rounded-md motion-reduce:animate-none', className)}
      {...props}
    />
  );
}

export { Skeleton };
