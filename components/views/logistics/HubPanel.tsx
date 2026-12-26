import React, { ReactNode, useId } from 'react';
import { MonoLabel, StatusChip } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import ReadFailed from '../../shared/ui/surface/ReadFailed';
import { SkeletonRows } from '../../shared/ui/surface/Skeleton';
import { formatUserTime, type FormatPrefs } from '../../../lib/time';

export type HubPanelTone = 'default' | 'warn' | 'risk' | 'ok';

const FRAME: Record<HubPanelTone, string> = {
    default: 'border-line',
    warn: 'border-warn/40',
    risk: 'border-risk/40',
    ok: 'border-ok/30',
};

/**
 * One panel of a Logistics page (1b / 1c): a 44px head (an icon, the panel's name in mono, one figure or note on the
 * right) over its rows. Panels rise in staggered on first paint (`index`), and fold still under reduced motion.
 * The frame takes a status tone only when the panel's content is that status (signed-out kit, a loss).
 */
export default function HubPanel({
    title, icon, right, tone = 'default', index = 0, footer, children, className = '', area, busy = false,
}: {
    title: string;
    icon?: string;
    right?: ReactNode;
    tone?: HubPanelTone;
    /** Its place in the first-paint stagger. */
    index?: number;
    footer?: ReactNode;
    children: ReactNode;
    className?: string;
    /** The narrow layout's order (the columns dissolve into one list under 56rem). */
    area?: number;
    /** Its rows are the last answer and its read is out. */
    busy?: boolean;
}) {
    const id = useId();
    return (
        <section
            aria-labelledby={id}
            aria-busy={busy || undefined}
            className={cx('@container lg-panel rounded-[13px] border bg-panel overflow-hidden min-w-0', FRAME[tone], className)}
            style={{ '--i': index, order: area } as React.CSSProperties}
        >
            <div className="flex items-center gap-2.5 px-4 min-h-11 py-2 border-b border-line-2">
                {icon && <i aria-hidden="true" className={cx('fa-solid', icon, 'text-[12px]', tone === 'warn' ? 'text-warn' : tone === 'risk' ? 'text-risk' : 'text-accent')} />}
                <MonoLabel as="h2" size="xs" tone={tone === 'warn' ? 'warn' : 'accent'} weight="semibold" id={id} className="tracking-[0.16em]">{title}</MonoLabel>
                {right != null && <div className="ml-auto flex items-center gap-2 min-w-0">{right}</div>}
            </div>
            {children}
            {footer != null && <div className="border-t border-line-2 px-4 py-3 text-[12px] text-dim">{footer}</div>}
        </section>
    );
}

/** The "could not load" line a panel shows in place of its rows (never an empty list, never a zero). */
export function PanelUnavailable({ what, onRetry }: { what: string; onRetry?: () => void }) {
    return <ReadFailed density="band" what={what} onRetry={onRetry} />;
}

/** A panel's loading rows: shapes where the rows will be, never a figure. */
export function PanelLoading({ rows = 3, label }: { rows?: number; label: string }) {
    return <SkeletonRows rows={rows} label={label} ragged className="px-4 py-4" />;
}

/**
 * The hub's freshness for a panel: the Live chip (a realtime source feeds it), or a plain faint "As of 21:15" (it was
 * read then). Only Live is a state; the time is a fact, so it is not drawn as a chip.
 */
export function PanelFreshness({ live, at, prefs }: { live: boolean; at: number | null; prefs?: FormatPrefs }) {
    if (live) return <StatusChip word="Live" dot live size="sm" />;
    if (at === null) return null;
    const iso = new Date(at).toISOString();
    return (
        <span className="font-mono text-[11px] text-faint tabular-nums whitespace-nowrap">
            As of <time dateTime={iso}>{formatUserTime(iso, prefs)}</time>
        </span>
    );
}

/**
 * Every read on the page failed: one notice and one Try again in place of a stack of panels that each say the same
 * (nothing is drawn as a zero or an empty list).
 */
export function PageUnavailable({ what, onRetry }: { what: string; onRetry: () => void }) {
    return <ReadFailed density="page" what={what} onRetry={onRetry} />;
}
