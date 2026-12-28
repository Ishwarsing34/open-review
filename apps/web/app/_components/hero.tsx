import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useRef } from 'react';
import { useHoverReveal } from '@/hooks/useHoverReveal';
import { CornerMarks } from './corner-marks';

const NIGHT = "bg-[url('/images/hero-night.webp')]";
const DAWN = "bg-[url('/images/hero-dawn.webp')]";
const NIGHT_IN_DARK = "dark:bg-[url('/images/hero-night.webp')]";
const DAWN_IN_DARK = "dark:bg-[url('/images/hero-dawn.webp')]";

export const HeroSection = () => {
    const sectionRef = useRef<HTMLDivElement>(null);
    const overlayRef = useRef<HTMLDivElement>(null);
    const reveal = useHoverReveal(sectionRef, overlayRef);

    return (
        <div ref={sectionRef} className="relative h-dvh overflow-hidden" {...reveal}>
            <div className={`absolute inset-0 bg-cover bg-bottom bg-no-repeat ${DAWN} ${NIGHT_IN_DARK}`} />

            {/* The same lake at the other time of day, revealed around the pointer. */}
            <div
                ref={overlayRef}
                className={`absolute inset-0 bg-cover bg-bottom bg-no-repeat pointer-events-none ${NIGHT} ${DAWN_IN_DARK}`}
                style={{ opacity: 0 }}
            />

            <div className="relative z-10 flex flex-col items-center gap-6 px-6 pt-32 text-center">
                <span className="rounded-full border border-foreground/15 bg-background/40 px-3 py-1 text-xs font-medium text-foreground backdrop-blur-sm">
                    Automated code review
                </span>
                <div className="flex flex-col items-center gap-4">
                    <h1 className="max-w-2xl text-balance text-4xl font-semibold tracking-tight text-foreground md:text-6xl">
                        Review smarter. Ship faster with AI.
                    </h1>
                    <p className="max-w-md text-balance text-base text-foreground/75">
                        Automate code reviews with AI. Get instant feedback on pull requests.
                    </p>
                </div>
                <div className="flex items-center justify-center gap-3">
                    <Link
                        href="/repositories"
                        className="flex items-center gap-1.5 bg-orange-500 px-4 py-2 text-sm font-semibold text-black transition-colors hover:bg-orange-400"
                    >
                        Start Free
                        <ArrowRight size={14} />
                    </Link>
                    <a
                        href="#features"
                        className="relative bg-background/40 px-4 py-2 text-sm font-medium text-foreground backdrop-blur-sm transition-colors hover:bg-background/70"
                    >
                        <CornerMarks />
                        See how it works
                    </a>
                </div>
            </div>
        </div>
    );
};
