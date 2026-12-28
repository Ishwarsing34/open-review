import { useCallback, useEffect, useRef } from 'react';

/** Keeps the reveal below the headline, so the text stays readable. Fraction of the section height. */
const MIN_Y = 0.74;

/** Reveals the overlay in a soft circle that follows the pointer across the lower part of the section. */
export function useHoverReveal(
    sectionRef: React.RefObject<HTMLDivElement | null>,
    overlayRef: React.RefObject<HTMLDivElement | null>,
) {
    const isHover = useRef(false);
    const revealRef = useRef(0);
    const rafId = useRef<number | null>(null);
    const mouseRef = useRef({ x: 0, y: 0 });
    const maskYRef = useRef(0);
    const initializedRef = useRef(false);
    /** Starts the animation loop if it is not running. Set by the effect. */
    const startRef = useRef<() => void>(() => {});

    useEffect(() => {
        const el = sectionRef.current;
        if (!el) return;

        const observer = new ResizeObserver((entries) => {
            const rect = entries[0]?.contentRect;
            if (rect && rect.height > 0 && !isHover.current) {
                maskYRef.current = rect.height * MIN_Y;
                initializedRef.current = true;
            }
        });
        observer.observe(el);

        const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
        // The loop runs only while there is something to animate: on hover (the mask follows the pointer) and
        // while the reveal fades out after the pointer leaves. Once it is fully hidden, it stops until the next hover.
        const tick = () => {
            revealRef.current = lerp(revealRef.current, isHover.current ? 1 : 0, 0.055);
            const idle = !isHover.current && revealRef.current < 0.002;
            if (idle) revealRef.current = 0;
            const overlay = overlayRef.current;
            if (overlay) {
                const { x } = mouseRef.current;
                const mask = `radial-gradient(ellipse 34% 36% at ${x}px ${maskYRef.current}px, black 0%, black 40%, transparent 100%)`;
                overlay.style.opacity = String(revealRef.current);
                overlay.style.webkitMaskImage = mask;
                overlay.style.maskImage = mask;
            }
            rafId.current = idle ? null : requestAnimationFrame(tick);
        };
        startRef.current = () => {
            if (rafId.current === null) rafId.current = requestAnimationFrame(tick);
        };
        tick(); // paint the initial (hidden) state once

        return () => {
            observer.disconnect();
            if (rafId.current !== null) cancelAnimationFrame(rafId.current);
            rafId.current = null;
            startRef.current = () => {};
        };
    }, [overlayRef, sectionRef]);

    const onMouseMove = useCallback(
        (e: React.MouseEvent<HTMLDivElement>) => {
            const r = sectionRef.current?.getBoundingClientRect();
            if (!r) return;
            const y = e.clientY - r.top;
            const minY = r.height * MIN_Y;

            if (!initializedRef.current) {
                maskYRef.current = minY;
                initializedRef.current = true;
            }

            maskYRef.current = Math.max(y, minY);

            mouseRef.current = { x: e.clientX - r.left, y };
            startRef.current();
        },
        [sectionRef],
    );
    const onMouseEnter = useCallback(() => {
        isHover.current = true;
        startRef.current();
    }, []);
    const onMouseLeave = useCallback(() => {
        isHover.current = false;
        startRef.current(); // fade out, then the loop stops itself
    }, []);

    return { onMouseMove, onMouseEnter, onMouseLeave };
}
