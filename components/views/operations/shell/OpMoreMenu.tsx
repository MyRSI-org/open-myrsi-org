import React, { useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, MonoLabel, Popover } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { SERIES_WORDS, seriesRuleProblem, viewerSeriesZone } from '../../../../lib/opSeries';
import { announceDetailChanged } from '../debrief/debriefClient';
import { REPEAT_FIRST_TIMES, repeatLineOf, repeatTimesOf, type RepeatEvery } from '../create/createModel';
import RepeatFields from '../RepeatFields';
import { ICON_BUTTON } from './iconButton';
import { mayAddToCalendar, saveOperationCalendarFile } from './addToCalendar';

const ITEM = 'w-full flex items-center gap-2.5 rounded-md px-2.5 min-h-9 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** The menu's Add to calendar: a file made here, no request. */
export function AddToCalendarItem({ operation, onDone }: { operation: HydratedOperation; onDone: () => void }) {
    return (
        <button
            type="button"
            role="menuitem"
            className={ITEM}
            data-testid="op-add-to-calendar"
            onClick={() => { saveOperationCalendarFile(operation); onDone(); }}
        >
            <i className="fa-regular fa-calendar-plus w-3.5 text-center text-[11px] text-dim" aria-hidden="true" />Add to calendar
        </button>
    );
}

/**
 * The header's More: what the staff can still do to the operation as a repeating thing. Make this repeat once Scheduled, its rhythm and count
 * in place; Stop the series on an instance. Hidden, never greyed: with neither there is no menu at all (the caller's rules).
 */
export default function OpMoreMenu({ operation, canRepeat, canStop, timeZone, onGone }: {
    operation: HydratedOperation;
    canRepeat: boolean;
    canStop: boolean;
    timeZone?: string | null;
    /** The stop removed this very operation. */
    onGone: () => void;
}) {
    const { makeSeries, stopSeries } = useOperations();
    const { addToast, confirm } = useNotification();
    const [open, setOpen] = useState(false);
    const [view, setView] = useState<'menu' | 'repeat'>('menu');
    const [every, setEvery] = useState<RepeatEvery>(1);
    const [times, setTimes] = useState(REPEAT_FIRST_TIMES);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const zone = viewerSeriesZone(timeZone);
    const rule = { startIso: operation.scheduledStart ?? null, endIso: operation.scheduledEnd ?? null, timeZone: zone, everyWeeks: every, occurrences: repeatTimesOf(times) };
    const line = repeatLineOf(rule);

    const onOpenChange = (next: boolean) => {
        setOpen(next);
        if (next) {
            setView('menu');
            setError(null);
        }
    };

    const makeIt = async () => {
        const problem = seriesRuleProblem(rule);
        if (problem) {
            setError(problem);
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await makeSeries(operation.id, { everyWeeks: every, occurrences: rule.occurrences, timeZone: zone as string });
            announceDetailChanged(operation.id);
            setOpen(false);
            addToast('This operation repeats now', null, '', { variant: 'success', description: line ?? undefined });
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };

    const stopIt = async () => {
        setOpen(false);
        const ok = await confirm({
            title: 'Stop the series?',
            message: 'Every one still to come is removed, with its seats and its notices. One changed by hand stays.',
            confirmText: 'Stop the series',
            variant: 'warning',
        });
        if (!ok) return;
        try {
            const answer = await stopSeries(operation.id);
            const missed = answer.failed.map((f) => `${f.seq === null ? 'One operation' : `${f.seq} of ${operation.series?.occurrences ?? '?'}`}: ${f.words}`);
            if (missed.length > 0) addToast('Not every one was removed', null, '', { variant: 'warning', description: missed.join(' ') });
            else addToast(SERIES_WORDS.stopped, null, '', { variant: 'success' });
            if (answer.removed.includes(operation.id)) onGone();
            else announceDetailChanged(operation.id);
        } catch (e) {
            addToast('The series was not stopped', null, '', { variant: 'error', description: opRefusalOf(e).message });
        }
    };

    return (
        <Popover
            open={open}
            onOpenChange={onOpenChange}
            role={view === 'menu' ? 'menu' : 'dialog'}
            label={view === 'menu' ? 'More' : 'Make this repeat'}
            placement="bottom-end"
            className="w-[min(304px,calc(100vw-32px))]"
            trigger={(t) => (
                <button {...t} type="button" aria-label="More" title="More" className={ICON_BUTTON} data-testid="op-more">
                    <i className="fa-solid fa-ellipsis text-[13px]" aria-hidden="true" />
                </button>
            )}
        >
            {view === 'menu' ? (
                <div className="flex flex-col" data-testid="op-more-menu">
                    {mayAddToCalendar(operation) && <AddToCalendarItem operation={operation} onDone={() => setOpen(false)} />}
                    {canRepeat && (
                        <button type="button" role="menuitem" className={ITEM} onClick={() => setView('repeat')}>
                            <i className="fa-solid fa-repeat w-3.5 text-center text-[11px] text-dim" aria-hidden="true" />Make this repeat
                        </button>
                    )}
                    {canStop && (
                        <button type="button" role="menuitem" className={cx(ITEM, 'hover:text-risk')} onClick={() => { void stopIt(); }}>
                            <i className="fa-solid fa-ban w-3.5 text-center text-[11px] text-dim" aria-hidden="true" />Stop the series
                        </button>
                    )}
                </div>
            ) : (
                <form className="flex flex-col gap-3 p-1.5" data-testid="make-repeat" onSubmit={(e) => { e.preventDefault(); void makeIt(); }}>
                    <MonoLabel as="h4" size="xs" weight="bold" tone="accent" className="tracking-[0.14em]">Make this repeat</MonoLabel>
                    <div className="grid grid-cols-[minmax(0,1fr)_84px] gap-2.5">
                        <RepeatFields every={every} times={times} onEvery={setEvery} onTimes={setTimes} never={false} />
                    </div>
                    {line && <p className="font-mono text-[9.5px] uppercase leading-relaxed text-faint" data-testid="make-repeat-line">{line}</p>}
                    {error && <p role="alert" className="text-[12px] leading-snug text-risk" data-testid="make-repeat-refusal">{error}</p>}
                    <div className="flex items-center gap-2">
                        <ActionButton type="submit" size="sm" loading={busy}>Make it repeat</ActionButton>
                        <ActionButton size="sm" variant="link" onClick={() => setView('menu')}>Back</ActionButton>
                    </div>
                </form>
            )}
        </Popover>
    );
}
