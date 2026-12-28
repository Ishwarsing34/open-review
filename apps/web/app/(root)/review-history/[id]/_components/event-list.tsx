'use client';

import { Terminal } from 'lucide-react';
import { memo } from 'react';
import { eventLabel, type ProcessedEvent, statusClasses } from './constants';

type EventListProps = {
    events: ProcessedEvent[];
    isLoading: boolean;
    selectedSeq?: number | null;
    onEventSelect: (event: ProcessedEvent) => void;
};

export const EventList = memo(({ events, isLoading, selectedSeq, onEventSelect }: EventListProps) => {
    if (isLoading && events.length === 0) {
        return <div className="py-4 text-center text-xs text-muted-foreground">Initializing stream...</div>;
    }

    if (events.length === 0) {
        return <div className="py-4 text-center text-xs text-muted-foreground">No events for this run yet</div>;
    }

    return (
        <div className="flex flex-col gap-2 py-2 px-3 max-h-100 overflow-y-auto">
            {events.map((event) => (
                <div
                    key={event.seq}
                    onClick={() => onEventSelect(event)}
                    className={`flex items-center gap-2 hover:bg-muted rounded-lg w-full p-1 transition-colors ease-in-out duration-200 group cursor-pointer ${selectedSeq === event.seq ? 'bg-muted' : ''}`}
                >
                    <div className="text-foreground rounded-md flex w-52 items-center gap-1 p-1.5 bg-background border border-border shrink-0">
                        <Terminal size={12} />
                        <span className="text-xs font-medium truncate" title={event.message}>
                            {eventLabel(event.type)}
                        </span>
                    </div>
                    <div className="flex-1 min-w-0 h-7 relative">
                        <div
                            className={`h-full border transition-all duration-500 ease-out ${statusClasses[event.status]}`}
                            style={{
                                width: `${event.width}%`,
                                marginLeft: `${event.startOffset}%`,
                            }}
                        />
                    </div>
                </div>
            ))}
        </div>
    );
});

EventList.displayName = 'EventList';
