import React, { type ReactNode } from 'react';
import { MemberChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import type { AcademyPerson } from '../../../../lib/academyReads';

/**
 * The member screens' shared parts: the card, a band that could not be read (the Unavailable word and one sentence, Try
 * again), the skeleton before a read lands, and a person through MemberChip.
 */
export function AcademyCard({ title, icon, aside, children, className, 'data-testid': testId }: {
    title: string;
    icon: string;
    aside?: ReactNode;
    children: ReactNode;
    className?: string;
    'data-testid'?: string;
}) {
    const id = `academy-card-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    return (
        <section aria-labelledby={id} className={cx('min-w-0 overflow-hidden rounded-[11px] border border-line bg-panel', className)} data-testid={testId}>
            <div className="flex items-center gap-2.5 border-b border-line-2 px-4 py-3">
                <i className={`fa-solid ${icon} text-[11px] text-accent`} aria-hidden="true" />
                <h2 id={id} className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.16em] text-accent">{title}</h2>
                {aside != null && <span className="ml-auto whitespace-nowrap font-mono text-[11px] tabular-nums text-faint">{aside}</span>}
            </div>
            {children}
        </section>
    );
}

/** A band that could not be read: the word, one sentence naming it, and Try again where a read can be repeated. */
export function AcademyUnavailable({ what, onRetry, className, 'data-testid': testId }: { what: string; onRetry?: () => void; className?: string; 'data-testid'?: string }) {
    return <ReadFailed density="band" what={what} onRetry={onRetry} className={className} data-testid={testId} data-academy-unavailable="" />;
}

export function AcademySkeleton({ rows = 3, label, className }: { rows?: number; label: string; className?: string }) {
    return <SkeletonRows rows={rows} label={label} bar="h-3.5" ragged className={cx('px-4 py-4', className)} />;
}

/** A person as MemberChip draws one; a departed member under their label, never a link. */
export function PersonChip({ person, className }: { person: AcademyPerson; className?: string }) {
    return (
        <MemberChip
            person={{ id: person.id, name: person.name, avatarUrl: person.avatarUrl }}
            density="inline"
            link={person.former ? 'none' : 'record'}
            peek={!person.former}
            className={className}
        />
    );
}
