import { cn } from '@/lib/utils';

export const Logo = ({ className }: { className?: string }) => (
    <span className={cn('flex items-center gap-1 text-base font-semibold tracking-tight text-foreground', className)}>
        Review
        <span className="rounded bg-orange-500 px-1.5 font-bold text-black">Pilot</span>
    </span>
);
