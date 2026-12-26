import React, { ReactNode } from 'react';
import { MemberChip, OrgActorMark } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import type { TraderFace } from '../../../../lib/marketplaceReads';
import { guestLabelText } from '../../../../lib/guestLabel';
import { nameMark } from '../../../../lib/capture/marks';

/**
 * The Marketplace screens' shared parts: a card, a band that could not be read (Unavailable in words, Try again), the
 * skeleton, and a trader as the read gives one (lib/marketplaceReads.ts TraderFace): a member of our org through
 * MemberChip, the org acting as itself through the kit OrgActorMark, a member of another org as the guest label only, an
 * org that has left by the name the contract froze.
 */

export function MarketCard({ title, icon, aside, children, className, 'data-testid': testId }: {
    title: string;
    icon: string;
    aside?: ReactNode;
    children: ReactNode;
    className?: string;
    'data-testid'?: string;
}) {
    const id = `market-card-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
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

/** A read that failed: the word, one sentence naming what, and Try again where the read can be repeated. */
export function MarketUnavailable({ what, onRetry, className, 'data-testid': testId }: { what: string; onRetry?: () => void; className?: string; 'data-testid'?: string }) {
    return <ReadFailed density="band" what={what} onRetry={onRetry} className={className} data-testid={testId} data-market-unavailable="" />;
}

export function MarketSkeleton({ rows = 3, label, className }: { rows?: number; label: string; className?: string }) {
    return <SkeletonRows rows={rows} label={label} bar="h-3.5" ragged className={cx('px-4 py-4', className)} />;
}

/**
 * One trader, drawn the one way each kind is shown. `link` is MemberChip's (a row whose own click opens something passes
 * `none`). Our own org is named by the caller (the read says `own`, never our name).
 */
export function TraderMark({ face, ownOrgName, link = 'record', className }: { face: TraderFace; ownOrgName: string; link?: 'record' | 'none'; className?: string }) {
    switch (face.kind) {
        case 'member':
            return face.memberId !== null
                ? <MemberChip userId={face.memberId} density="inline" link={link} peek={link === 'record'} className={className} />
                : <span className={cx('text-[12px] text-mute', className)} data-trader="former">A former member</span>;
        case 'org':
            return <OrgActorMark name={face.own ? ownOrgName : face.name} className={className} />;
        case 'guest':
            return (
                <span className={cx('inline-flex min-w-0 items-center gap-2', className)} data-trader="guest">
                    <i aria-hidden="true" className="fa-solid fa-user shrink-0 text-[10px] text-dim" />
                    <span className="min-w-0 truncate text-[12px] font-medium text-ink-2" {...nameMark()}>{guestLabelText(face.label)}</span>
                </span>
            );
        case 'gone':
            return <span className={cx('text-[12px] text-mute', className)} data-trader="gone">{face.name ?? 'An org that has left'}</span>;
        default:
            return null;
    }
}
