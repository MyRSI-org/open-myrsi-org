import React from 'react';
import { ActionButton, WindowRail } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { timeLeftWords } from '../../shared/ui/surface/intelMeasure';
import { useNow } from '../../../hooks/useNow';
import type { IntelBulletinRow } from '../../../lib/intelReads';
import { markingOf, type LevelName } from './intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from './intelStates';
import { BULLETIN_SEVERITY, LIVE_READ, useLiveBulletins } from './hub/liveBulletins';

/**
 * The live bulletins at the head of the Index (1a's strip) and in the watch board's Moving now. It reads the bulletins
 * this reader clears and draws each with its window on the kit WindowRail (the one scan while it runs). The Bulletins
 * page owns every act on a bulletin; this strip only shows them and opens that page.
 */
export const LIVE_SHOWN = LIVE_READ;

function BulletinTile({ b, now, levels }: { b: IntelBulletinRow; now: number; levels: readonly LevelName[] }) {
    const sev = BULLETIN_SEVERITY[b.severity] ?? BULLETIN_SEVERITY.watch;
    const start = b.lastRenewedAt ?? b.createdAt;
    const left = timeLeftWords(b.expiresAt, now);
    const marking = markingOf(b.level, b.markers, levels);
    const byline = b.fromAlly ? `Via ${b.fromAlly.orgName ?? 'an ally'}` : b.author ? `Raised by ${b.author.name}` : 'Raised by a partner feed';
    return (
        <article data-bulletin={b.id} data-severity={b.severity} className="flex min-w-0 flex-col gap-2 rounded-[10px] border border-line bg-panel px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-1.5">
                <span className={cx('rounded-[4px] border px-1.5 py-px font-mono text-[9.5px] font-bold uppercase tracking-[0.1em]', sev.chip)}>{sev.word}</span>
                <span className="rounded-[4px] border border-line px-1.5 py-px font-mono text-[9.5px] uppercase tracking-[0.08em] text-mute">{marking}</span>
            </div>
            <h4 className="text-[13.5px] font-semibold leading-snug text-ink">{b.title}</h4>
            {b.body && <p className="line-clamp-2 text-[12px] leading-snug text-mute">{b.body}</p>}
            {b.durationMinutes > 0 ? (
                <WindowRail
                    startsAt={start}
                    segments={[{ key: 'live', label: 'Live', endsAt: b.expiresAt, tone: sev.tone }]}
                    now={now}
                    live
                    label={left ? `Goes dark in ${left}` : 'Went dark'}
                    remaining={left ? `${left} left` : undefined}
                />
            ) : (
                <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-warn">No end set</p>
            )}
            <p className="mt-auto truncate font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint">{byline}</p>
        </article>
    );
}

export interface BulletinStripProps {
    layout: 'strip' | 'column';
    levels: readonly LevelName[];
    /** Opens the Bulletins page; absent where this reader has no Bulletins page. */
    onAll?: () => void;
    /** At most this many are drawn (the strip shows three; the rest are a link away). */
    shown?: number;
}

export default function BulletinStrip({ layout, levels, onAll, shown = 3 }: BulletinStripProps) {
    const now = useNow(30_000).getTime();
    const read = useLiveBulletins();
    const state = { status: read.status, rows: read.data?.rows ?? [], more: read.data?.more ?? false };

    const rows = state.rows.slice(0, shown);
    const count = read.data ? `${state.rows.length}${state.more ? '+' : ''} live` : null;
    return (
        <section aria-labelledby={`bulletins-${layout}-head`} data-bulletin-strip={layout} className="flex min-w-0 flex-col gap-2.5">
            <div className="flex items-center gap-2.5">
                {/* In a column the column names it (Moving now): the strip's own title is for the screen reader only. */}
                {layout === 'strip' && <span aria-hidden="true" className="size-[7px] rounded-full bg-warn" />}
                <h3 id={`bulletins-${layout}-head`} className={layout === 'strip' ? 'font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-accent' : 'sr-only'}>Live bulletins</h3>
                <span aria-hidden="true" className={layout === 'strip' ? 'h-px flex-1 bg-line-2' : 'flex-1'} />
                {count && <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-faint">{count}</span>}
                {onAll && state.status === 'ready' && state.rows.length > 0 && (
                    <ActionButton variant="link" size="sm" onClick={onAll}>All bulletins</ActionButton>
                )}
            </div>
            {state.status === 'loading' && <IntelSkeleton rows={1} label="Loading the live bulletins" />}
            {state.status === 'error' && <IntelUnavailable what="the live bulletins" onRetry={read.retry} />}
            {state.status === 'ready' && rows.length === 0 && (
                <p className="text-[12.5px] text-mute" data-testid="bulletins-none">No bulletin is live.</p>
            )}
            {rows.length > 0 && state.status !== 'loading' && (
                <div className={cx('sf-stagger', layout === 'strip' ? 'grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3' : 'flex flex-col gap-2.5')}>
                    {rows.map((b) => <BulletinTile key={b.id} b={b} now={now} levels={levels} />)}
                </div>
            )}
        </section>
    );
}
