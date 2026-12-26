import React, { useMemo, useRef } from 'react';
import type { DutyCoverSlot } from '../../../../types';
import type { CoverRead } from '../../../../contexts/MembersContext';
import { formatUserTime, type FormatPrefs } from '../../../../lib/time';
import { weekGrid } from '../../../../lib/dutyWatch';
import { ActionButton, CoverGrid, MemberChip, MonoLabel, Pager, type CoverLine } from '../../../shared/ui';
import { COVER_PAGES, coverCellOf, coverLines, gapWords, pageOfWeek, shortDay, weekOfPage, weekTitle, weekWhere } from './coverModel';

/**
 * Personnel's Cover tab, in Watches mode, for every member who may read the cover and the rota's keeper. The kit CoverGrid
 * over the `duty_cover` read: Monday to Sunday in the viewer's zone (named in the grid's head), one line per capability and
 * window, each cell Covered (the holder's chip, You for the viewer, dropped in one tap with no reason asked), Nobody yet
 * (the gap, the loudest thing here, Take one tap away; a running slot whose holder is not on duty reads Nobody yet and is
 * offered 15 minutes in) or Not run. The weeks page by the kit Pager, four back and four ahead. A read that failed or is
 * not complete says Unavailable, never "no gaps". No count of who turned up, no percentage, nobody assigned (2e's tone
 * rules are behaviour here).
 */
export interface CoverTabProps {
    offset: number;
    zone: string;
    now: number;
    prefs: FormatPrefs;
    /** The read of this week, or null before the first answer. */
    read: CoverRead | null;
    /** user:toggle_duty: Take and Drop are this viewer's to use. */
    canClaim: boolean;
    onTake: (slot: DutyCoverSlot, day: number) => void;
    onDrop: (slot: DutyCoverSlot, day: number) => void;
    onWeek: (offset: number) => void;
    onRetry: () => void;
}

export default function CoverTab({ offset, zone, now, prefs, read, canClaim, onTake, onDrop, onWeek, onRetry }: CoverTabProps) {
    const headRef = useRef<HTMLHeadingElement>(null);
    const cover = read?.cover ?? null;
    const loading = read === null || read.state === 'loading' || read.state === 'idle';
    const ready = cover !== null && cover.mode === 'watches' && cover.unavailable !== true ? cover : null;
    const unavailable = !loading && (read?.state === 'failed' || cover === null || (cover.mode === 'watches' && cover.unavailable === true));
    const notRun = cover !== null && cover.mode !== 'watches';

    // The week as the server read it (its zone and its Monday), so a day is the column it was counted in.
    const grid = useMemo(() => (ready ? weekGrid(Date.parse(ready.startsAt) + 12 * 60 * 60 * 1000, ready.timeZone, 0) : weekGrid(now, zone, offset)), [ready, now, zone, offset]);
    const monday = grid?.days[0]?.day ?? '';
    const title = weekTitle(offset, monday, shortDay);

    const lines = useMemo<CoverLine[]>(() => {
        if (!ready || !grid) return [];
        const time = (iso: string) => formatUserTime(iso, { timezone: ready.timeZone, dateFormat: prefs.dateFormat });
        return coverLines(ready.slots, grid, ready.timeZone, time).map((line) => ({
            key: line.key,
            label: line.label,
            window: line.window,
            cells: line.slots.map((slot, day) => {
                const c = coverCellOf(slot, now, canClaim);
                if (c.kind === 'not-run' || !slot) return { state: 'not-run' as const };
                if (c.kind === 'gap') return { state: 'gap' as const, onTake: c.take ? () => onTake(slot, day) : undefined };
                if (c.kind === 'you') return { state: 'covered' as const, you: true, onDrop: c.drop ? () => onDrop(slot, day) : undefined };
                const holder = slot.holder;
                return {
                    state: 'covered' as const,
                    holder: holder && 'id' in holder
                        ? <MemberChip userId={holder.id} density="inline" now={now} />
                        : <span className="text-mute">{holder?.former ?? ''}</span>,
                };
            }),
        }));
    }, [ready, grid, prefs.dateFormat, now, canClaim, onTake, onDrop]);

    return (
        <div className="flex min-w-0 flex-col">
        <section aria-labelledby="cover-head" data-testid="cover-tab" className="overflow-hidden rounded-[12px] border border-line bg-panel">
            <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line bg-panel-2 px-4 py-2.5">
                <h2 ref={headRef} tabIndex={-1} id="cover-head" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-accent outline-hidden">{title}</h2>
                {ready && ready.gaps !== null && lines.length > 0 && (
                    <MonoLabel size="xs" tone={ready.gaps > 0 ? 'risk' : 'mute'} weight="semibold" className="tracking-[0.1em] tabular-nums" data-testid="cover-gaps">{gapWords(ready.gaps)}</MonoLabel>
                )}
            </header>
            <div className="p-4">
                {loading && !ready ? (
                    <div role="status" className="flex flex-col gap-1.5" data-testid="cover-loading">
                        <span className="sr-only">Reading the cover</span>
                        {[0, 1, 2].map((i) => <span key={i} aria-hidden="true" className="h-[38px] animate-pulse rounded-[7px] bg-well" />)}
                    </div>
                ) : notRun ? (
                    <p className="text-[12.5px] text-mute">This org does not run a watch rota.</p>
                ) : unavailable || !ready ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <CoverGrid days={[]} zone={zone} lines={[]} caption={`Cover, week of ${shortDay(monday)}`} unavailable />
                        <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
                    </div>
                ) : (
                    <CoverGrid
                        days={grid ? grid.days.map((d) => d.day) : []}
                        zone={ready.timeZone}
                        lines={lines}
                        caption={`Cover, week of ${shortDay(monday)}`}
                    />
                )}
            </div>
        </section>
            <Pager
                className="mt-3"
                page={pageOfWeek(offset)}
                pages={COVER_PAGES}
                total={null}
                noun="weeks"
                nounOne="week"
                words="weeks"
                where={weekWhere(offset)}
                onPage={(p) => onWeek(weekOfPage(p))}
                busy={loading}
                focusRef={headRef}
                label="Cover weeks"
            />
        </div>
    );
}
