import React, { ReactNode } from 'react';
import Panel from '../../../shared/ui/surface/Panel';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import { Skeleton } from '../../../shared/ui/surface/Skeleton';
import { ENTER_CLASS, enterDelay, type SectionOwner } from './recordFormat';

/**
 * One card of the member file (pass [#1d]: the counts sit on the section headers). A calm card, one hairline frame on
 * the panel, no tinted frame or wash, and one accent title; the module owner word is off the head. Three bodies: the
 * content, a skeleton while the record loads, and one line with Try again when the server could not read this section
 * (never an empty list for "could not tell").
 */
export interface RecordSectionProps {
    /** Anchor id; also names the region for assistive tech through the heading. */
    id: string;
    title: string;
    owner: SectionOwner;
    /** Who can read this section, when it is not everyone who can open the record (Conduct). */
    audience?: string;
    /** Shown on the header only when the section has data. */
    count?: number;
    state?: 'ok' | 'loading' | 'unavailable';
    onRetry?: () => void;
    /** Header actions (a self "Edit", an "Add"). */
    actions?: ReactNode;
    /** A line under the body: a Provenance line, the history's honesty line. */
    footer?: ReactNode;
    className?: string;
    children?: ReactNode;
    /** Kept for the mounts that pass one: w6 draws no mark on the head (one accent title). */
    icon?: string;
    /** Kept for the mounts that pass one: w6 draws every card alike (no tinted frame). */
    tone?: RecordSectionTone;
    /** The card's place in the record's staggered entrance (0 first); absent: no entrance. */
    enterIndex?: number;
}

export type RecordSectionTone = 'default' | 'gold' | 'ok' | 'risk' | 'info' | 'accent';

/** readFailedWords('this section'), written out so the file exports a constant. */
export const UNAVAILABLE_LINE = "Couldn't read this section.";
export const TRY_AGAIN = 'Try again';

/** A skeleton line: the kit's bar at the record's line height. */
export function SkeletonLine({ className = '' }: { className?: string }) {
    return <Skeleton className={`h-3 ${className}`} />;
}

export default function RecordSection({ id, title, audience, count, state = 'ok', onRetry, actions, footer, className = '', children, enterIndex }: RecordSectionProps) {
    const headingId = `${id}-title`;
    return (
        // The kit's card (Panel): one hairline frame on the panel fill, nothing clipped (a menu inside may leave it).
        <Panel
            as="section"
            padding="none"
            clip={false}
            id={id}
            aria-labelledby={headingId}
            aria-busy={state === 'loading' || undefined}
            className={`min-w-0 ${enterIndex !== undefined ? ENTER_CLASS : ''} ${className}`}
            style={enterIndex !== undefined ? enterDelay(enterIndex) : undefined}
            data-record-section={id}
        >
            <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-[18px] pt-[14px] pb-[10px] min-w-0">
                <h3 id={headingId} className="min-w-0 truncate text-[15px] leading-[22px] font-semibold text-accent">{title}</h3>
                {state === 'ok' && count !== undefined && (
                    <span className="font-mono text-[12px] text-mute tabular-nums" aria-label={`${count}`}>{count}</span>
                )}
                <span className="flex-1" />
                {state === 'ok' && actions}
                {/* Who reads it, quiet at the header's end: a lock and the words (w6: no pill). */}
                {audience && (
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-mute">
                        <i aria-hidden="true" className="fa-solid fa-lock text-[10px] text-dim" />
                        <span data-audience="">{audience}</span>
                    </span>
                )}
            </header>
            <div className="px-[18px] pt-1 pb-[16px] min-w-0">
                {state === 'loading' ? (
                    <div className="flex flex-col gap-2.5" aria-hidden="true">
                        <SkeletonLine className="w-2/3" />
                        <SkeletonLine className="w-1/2" />
                        <SkeletonLine className="w-3/5" />
                    </div>
                ) : state === 'unavailable' ? (
                    <ReadFailed words={UNAVAILABLE_LINE} onRetry={onRetry} />
                ) : children}
            </div>
            {state === 'ok' && footer != null && (
                <div className="px-[18px] pb-3 -mt-1">{footer}</div>
            )}
        </Panel>
    );
}

/** A section's one-line empty (an empty state gets one short line). */
export function EmptyLine({ children }: { children: ReactNode }) {
    return <p className="text-[13px] text-mute">{children}</p>;
}
