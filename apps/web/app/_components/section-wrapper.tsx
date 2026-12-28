import { ArrowRight, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { DitherImage } from '@/components/globals/dither-image';
import { CornerMarks } from './corner-marks';

type Props = {
    src: string;
    title: string;
    subtitle: string;
    description: string;
    link: string;
    icon: LucideIcon;
};

export const SectionWrapper = ({ src, title, subtitle, description, link, icon: Icon }: Props) => {
    return (
        <div className="flex h-dvh items-center w-full">
            <div className="grid flex-1 relative gap-2 grid-cols-1 grid-rows-[2fr_3fr] md:grid-cols-2 md:grid-rows-1 border-y border-border bg-background h-137.5">
                <CornerMarks />

                <div className="overflow-hidden relative p-1 group">
                    <DitherImage src="/images/section.png" pixelation={3} quantization={5} grayscale />
                    <img
                        src={src}
                        alt={`${subtitle} page`}
                        className="absolute bottom-0 right-0 w-[90%] translate-y-1 translate-x-1 rounded-tl-lg h-[88%] object-cover object-top-left z-20 shadow-2xl"
                    />
                </div>
                <div className="bg-card flex flex-col justify-center p-6 gap-4 md:p-16 md:gap-6">
                    <div className="flex items-center gap-1 text-brand text-xs">
                        <Icon size={12} />
                        <span className="text-brand text-xs uppercase font-medium">{subtitle}</span>
                    </div>
                    <h1 className="text-foreground text-3xl md:text-5xl font-medium text-balance">{title}</h1>
                    <p className="text-muted-foreground text-base font-medium">{description}</p>
                    <Link
                        href={link}
                        className="flex w-fit items-center gap-2 rounded-lg bg-foreground px-3.5 py-2 text-sm font-semibold text-background transition-opacity hover:opacity-85"
                    >
                        Get Started Now
                        <ArrowRight size={14} />
                    </Link>
                </div>
            </div>
        </div>
    );
};
