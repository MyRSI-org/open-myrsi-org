import React, { ReactNode, useId, useState } from 'react';
import { ActionButton } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { ALLIANCE_GONE_WORDS } from '../../../../lib/allianceReads';
import { DECLINE_LINE_MAX } from '../../../../lib/alliances';
import CursorPager from '../../../shared/CursorPager';
import type { Paged } from './usePaged';

/**
 * The Alliances screens' shared parts: the card (its header in the accent), the honest states (a read that failed is
 * Unavailable in words with Try again; the ONE 404 in its words; a skeleton while it reads) and the decline's one line
 * (optional, at most DECLINE_LINE_MAX, sent back to them).
 */

export function AllianceCard({ title, icon, aside, children, className, 'data-testid': testId }: {
    title: ReactNode;
    icon: string;
    aside?: ReactNode;
    children: ReactNode;
    className?: string;
    'data-testid'?: string;
}) {
    const id = useId();
    return (
        <section aria-labelledby={id} className={cx('min-w-0 overflow-hidden rounded-[11px] border border-line bg-panel', className)} data-testid={testId}>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line-2 px-4 py-3">
                <i className={`fa-solid ${icon} text-[11px] text-accent`} aria-hidden="true" />
                <h2 id={id} className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-accent">{title}</h2>
                {aside != null && <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.06em] text-faint">{aside}</span>}
            </div>
            {children}
        </section>
    );
}

export function AllianceUnavailable({ what, onRetry, className, 'data-testid': testId }: { what: string; onRetry?: () => void; className?: string; 'data-testid'?: string }) {
    return <ReadFailed density="band" what={what} onRetry={onRetry} className={className} data-testid={testId} data-alliance-unavailable="" />;
}

export function AllianceGone({ className }: { className?: string }) {
    return <p role="status" data-testid="alliance-gone" className={cx('px-4 py-3.5 text-[13px] text-mute', className)}>{ALLIANCE_GONE_WORDS}</p>;
}

export function AllianceSkeleton({ rows = 3, label, className }: { rows?: number; label: string; className?: string }) {
    return <SkeletonRows rows={rows} label={label} bar="h-3.5" ragged className={cx('px-4 py-4', className)} />;
}

/**
 * The decline: the first press opens its one line, and only Decline under it sends, with the line when one was typed
 * (it goes back to them and on both timelines). Keep it closes the line and sends nothing.
 */
export function DeclineLine({ onDecline, busy, className, compact = false }: {
    onDecline: (line: string | null) => void;
    busy: boolean;
    className?: string;
    /** On a board row: the button only until it is opened. */
    compact?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [line, setLine] = useState('');
    const id = useId();
    const left = DECLINE_LINE_MAX - line.length;
    if (!open) {
        return (
            <ActionButton variant="ghost" size="sm" className={cx('max-md:min-h-11', className)} onClick={() => setOpen(true)} data-decline="open">
                Decline
            </ActionButton>
        );
    }
    return (
        <div className={cx('flex w-full min-w-0 flex-col gap-2', compact && 'max-w-[320px]', className)} data-decline="line">
            <label htmlFor={id} className="text-[11.5px] font-medium text-ink-2">Note to them</label>
            <input
                id={id}
                type="text"
                value={line}
                maxLength={DECLINE_LINE_MAX}
                onChange={(e) => setLine(e.target.value)}
                placeholder="Not right now. Ask again after the Halo contract ends."
                className="min-h-[34px] w-full rounded-lg border border-line bg-ground px-3 text-[12.5px] text-ink placeholder:text-mute max-md:min-h-11"
                aria-describedby={`${id}-left`}
            />
            <span id={`${id}-left`} className="font-mono text-[10px] text-faint">{left <= 40 ? `${left.toLocaleString('en-GB')} characters left` : 'Optional'}</span>
            <div className="flex flex-wrap items-center gap-2">
                <ActionButton variant="danger" size="sm" loading={busy} className="max-md:min-h-11" onClick={() => onDecline(line.trim() === '' ? null : line.trim())} data-decline="send">
                    Decline
                </ActionButton>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => { setOpen(false); setLine(''); }}>Cancel</ActionButton>
            </div>
        </div>
    );
}

/** A yes-or-no in place (Withdraw a request): the first press asks, the second acts, Keep it goes back. Never a pop-up. */
export function ConfirmInPlace({ label, ask, onConfirm, busy, variant = 'ghost', className }: {
    label: string;
    ask: string;
    onConfirm: () => void;
    busy: boolean;
    variant?: 'ghost' | 'danger' | 'primary';
    className?: string;
}) {
    const [asking, setAsking] = useState(false);
    if (!asking) return <ActionButton variant={variant} size="sm" className={cx('max-md:min-h-11', className)} onClick={() => setAsking(true)}>{label}</ActionButton>;
    return (
        <span className={cx('inline-flex flex-wrap items-center gap-2', className)} data-confirm-in-place="">
            <span className="text-[11.5px] text-ink-2">{ask}</span>
            <ActionButton variant={variant === 'primary' ? 'primary' : 'danger'} size="sm" loading={busy} className="max-md:min-h-11" onClick={onConfirm}>{label}</ActionButton>
            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setAsking(false)}>Cancel</ActionButton>
        </span>
    );
}

// ── A keyset list's kit Pager, and the boxed word ───────────────────────

/**
 * A keyset list's foot: the kit Pager on its server pages; a page that could not be read says so, with Try again. A list
 * whose pager stands at its foot hands it the list (`focusRef`): a new page takes the focus at its top, so the reader starts
 * reading there, never at the foot of a page they have not read.
 */
export function ListPager({ what, whatOne, paged, words = 'time', focusRef, className }: { what: string; whatOne: string; paged: Paged<unknown>; words?: 'time' | 'pages'; focusRef?: React.RefObject<HTMLElement | null>; className?: string }) {
    if (paged.status === 'error') return <AllianceUnavailable what={`more ${what}`} onRetry={paged.retry} className={cx('border-t border-line-2', className)} />;
    return <CursorPager docked pages={paged} noun={what} nounOne={whatOne} words={words} label={`${whatOne[0].toUpperCase()}${whatOne.slice(1)} pages`} focusRef={focusRef} className={cx('border-t border-line-2', className)} />;
}

export type MarkTone = 'accent' | 'ok' | 'risk' | 'warn' | 'quiet';

