import React, { useMemo, useRef, useState } from 'react';
import type { DutyCoverSlot } from '../../../../types';
import type { AddWatchesInput, CoverRead } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { formatUserTime, type FormatPrefs } from '../../../../lib/time';
import {
    WATCH_PAST_PROBLEM, WATCH_WEEK_CAP, WATCH_WEEKS_MAX, dayIndexOf, expandWatches, watchCapProblem, watchWindowProblem, weekGrid,
} from '../../../../lib/dutyWatch';
import { ActionButton, Field, MemberChip, MonoLabel, Pager, Select, StatusChip, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { COVER_PAGES, lineLabel, pageOfWeek, shortDay, weekOfPage, weekWhere } from './coverModel';

/**
 * Personnel's Rota tab, the keeper's and nobody else's: the tab is not drawn for anyone else. On the week the Cover
 * shows: Add watches (a capability, days, a window, 1 to 4 weeks, in the keeper's zone; every slot published empty,
 * nobody assigned), Repeat last week (offered only for an empty week ahead; the server copies the slots, never a
 * holder), and the week's watches, each removable until it starts. The week cap is said in words (how many of the 200
 * this week holds; an add that would pass it is refused before it is sent). The server judges every bound again.
 */
export interface RotaTabProps {
    offset: number;
    zone: string;
    now: number;
    prefs: FormatPrefs;
    read: CoverRead | null;
    /** The org's own words for what a watch covers (lib/duty.ts capabilityOptions). */
    capabilities: readonly string[];
    onAdd: (input: AddWatchesInput) => Promise<number>;
    onRepeat: (weekOf: string, timeZone: string) => Promise<number>;
    onRemove: (slot: DutyCoverSlot) => Promise<void>;
    onWeek: (offset: number) => void;
    onRetry: () => void;
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const WEEKDAY = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
const EYEBROW = 'font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-faint';
const DAY_TOGGLE = 'inline-flex min-h-11 sm:min-h-9 min-w-0 items-center justify-center rounded-md border px-2 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] transition-colors outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const added = (n: number): string => `${n.toLocaleString('en-GB')} ${n === 1 ? 'watch' : 'watches'} added`;

export default function RotaTab({ offset, zone, now, prefs, read, capabilities, onAdd, onRepeat, onRemove, onWeek, onRetry }: RotaTabProps) {
    const { addToast, confirm } = useNotification();
    const headRef = useRef<HTMLHeadingElement>(null);
    const [capability, setCapability] = useState('');
    const [days, setDays] = useState<number[]>([]);
    const [start, setStart] = useState('19:00');
    const [end, setEnd] = useState('23:00');
    const [weeks, setWeeks] = useState(1);
    const [problem, setProblem] = useState<string | null>(null);
    const [busy, setBusy] = useState<'add' | 'repeat' | string | null>(null);

    const cover = read?.cover ?? null;
    const loading = read === null || read.state === 'loading' || read.state === 'idle';
    const ready = cover !== null && cover.mode === 'watches' && cover.unavailable !== true ? cover : null;
    const grid = useMemo(() => weekGrid(now, zone, offset), [now, zone, offset]);
    const monday = grid?.days[0]?.day ?? '';
    const slots = useMemo(() => (ready ? [...ready.slots].sort((a, b) => a.startsAt.localeCompare(b.startsAt)) : []), [ready]);
    const time = (iso: string) => formatUserTime(iso, { timezone: zone, dateFormat: prefs.dateFormat });

    const toggleDay = (d: number) => {
        setProblem(null);
        setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort((a, b) => a - b)));
    };

    // The add, judged here in the server's words first (lib/dutyWatch.ts): the pattern, each slot's window, the days
    // already started left out, then the week cap against the slots this week holds.
    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy || !grid) return;
        const expanded = expandWatches({ weekOf: monday, days, start, end, weeks, timeZone: zone });
        if ('problem' in expanded) { setProblem(expanded.problem); return; }
        const ahead = expanded.slots.filter((s) => s.startsAt >= now);
        if (ahead.length === 0) { setProblem(WATCH_PAST_PROBLEM); return; }
        for (const s of ahead) {
            const p = watchWindowProblem(s, now);
            if (p) { setProblem(p); return; }
        }
        const cap = watchCapProblem(slots.map((s) => s.startsAt), ahead.map((s) => s.startsAt));
        if (cap) { setProblem(cap); return; }
        setProblem(null);
        setBusy('add');
        try {
            const n = await onAdd({ capability: capability === '' ? null : capability, weekOf: monday, days, start, end, weeks, timeZone: zone });
            addToast(added(n), null, '', { variant: 'success' });
            setDays([]);
        } catch (err: unknown) {
            setProblem(err instanceof Error && err.message ? err.message : 'The watches were not added. Try again.');
        } finally {
            setBusy(null);
        }
    };

    const repeat = async () => {
        if (busy) return;
        const last = weekGrid(now, zone, offset - 1);
        if (!last) return;
        setBusy('repeat');
        try {
            const n = await onRepeat(last.days[0].day, zone);
            addToast(added(n), null, '', { variant: 'success' });
        } catch (err: unknown) {
            addToast('Last week was not repeated', null, '', { variant: 'error', description: err instanceof Error ? err.message : 'Try again.' });
        } finally {
            setBusy(null);
        }
    };

    const remove = async (slot: DutyCoverSlot) => {
        if (busy) return;
        const day = grid ? dayIndexOf(slot.startsAt, grid) : -1;
        const ok = await confirm({
            title: 'Remove this watch?',
            message: `${day >= 0 ? `${WEEKDAY[day]}, ` : ''}${lineLabel(slot.capability)} ${time(slot.startsAt)} to ${time(slot.endsAt)}.${slot.holder ? ' Its holder is told.' : ''}`,
            confirmText: 'Remove',
            variant: 'danger',
        });
        if (!ok) return;
        setBusy(slot.id);
        try {
            await onRemove(slot);
        } catch (err: unknown) {
            addToast('The watch was not removed', null, '', { variant: 'error', description: err instanceof Error ? err.message : 'Try again.' });
        } finally {
            setBusy(null);
        }
    };

    // Repeat last week is offered only where it could land: this week or one ahead, read whole, holding no watch yet.
    const canRepeat = ready !== null && offset >= 0 && slots.length === 0;

    return (
        <div className="flex min-w-0 flex-col">
        <section aria-labelledby="rota-head" data-testid="rota-tab" className="@container/rota overflow-hidden rounded-[12px] border border-line bg-panel">
            <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line bg-panel-2 px-4 py-2.5">
                <h2 ref={headRef} tabIndex={-1} id="rota-head" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-accent outline-hidden">
                    {`Rota, week of ${shortDay(monday)}`}
                </h2>
                {ready && (
                    <MonoLabel size="xs" tone={slots.length >= WATCH_WEEK_CAP ? 'warn' : 'mute'} weight="semibold" className="tracking-[0.08em] tabular-nums" data-testid="rota-cap">
                        {`${slots.length.toLocaleString('en-GB')} of ${WATCH_WEEK_CAP} watches this week`}
                    </MonoLabel>
                )}
            </header>

            <div className="grid gap-6 p-4 @3xl/rota:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
                <form onSubmit={(e) => { void submit(e); }} aria-labelledby="rota-add-head" className="flex min-w-0 flex-col gap-3" data-testid="rota-add">
                    <p id="rota-add-head" className={EYEBROW}>Add watches</p>
                    <Field label="Covers">
                        <Select value={capability} onChange={(e) => { setProblem(null); setCapability(e.target.value); }}>
                            <option value="">Anything</option>
                            {capabilities.map((c) => <option key={c} value={c}>{c}</option>)}
                        </Select>
                    </Field>
                    <div role="group" aria-labelledby="rota-days" className="flex flex-col gap-1.5">
                        <span id="rota-days" className="block font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint">Days</span>
                        <div className="grid grid-cols-7 gap-1">
                            {DAYS.map((d, i) => {
                                const on = days.includes(i);
                                return (
                                    <button
                                        key={d}
                                        type="button"
                                        aria-pressed={on}
                                        aria-label={WEEKDAY[i]}
                                        onClick={() => toggleDay(i)}
                                        className={cx(DAY_TOGGLE, on ? 'border-accent bg-accent-soft text-accent' : 'border-line text-ink-2 hover:border-line-strong')}
                                    >
                                        {d}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label="Starts">
                            <TextInput type="time" value={start} onChange={(e) => { setProblem(null); setStart(e.target.value); }} />
                        </Field>
                        <Field label="Ends">
                            <TextInput type="time" value={end} onChange={(e) => { setProblem(null); setEnd(e.target.value); }} />
                        </Field>
                    </div>
                    <Field label="For">
                        <Select value={String(weeks)} onChange={(e) => { setProblem(null); setWeeks(Number(e.target.value)); }}>
                            {Array.from({ length: WATCH_WEEKS_MAX }, (_, i) => i + 1).map((n) => (
                                <option key={n} value={n}>{n === 1 ? '1 week' : `${n} weeks`}</option>
                            ))}
                        </Select>
                    </Field>
                    <MonoLabel as="p" size="xs" tone="faint" weight="normal" className="tracking-[0.06em]">{zone}</MonoLabel>
                    {problem && <p role="alert" className="text-[12.5px] text-risk" data-testid="rota-problem">{problem}</p>}
                    <div className="flex flex-wrap items-center gap-2">
                        <ActionButton type="submit" size="sm" loading={busy === 'add'} disabled={busy !== null}>Add watches</ActionButton>
                        {canRepeat && (
                            <ActionButton variant="ghost" size="sm" onClick={() => { void repeat(); }} loading={busy === 'repeat'} disabled={busy !== null} data-testid="rota-repeat">
                                Repeat last week
                            </ActionButton>
                        )}
                    </div>
                </form>

                <div className="min-w-0">
                    <p className={EYEBROW}>Watches</p>
                    {loading && !ready ? (
                        <div role="status" className="mt-2 flex flex-col gap-1.5">
                            <span className="sr-only">Reading the rota</span>
                            {[0, 1, 2].map((i) => <span key={i} aria-hidden="true" className="h-10 animate-pulse rounded-[8px] bg-well" />)}
                        </div>
                    ) : !ready ? (
                        <p role="status" className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-mute" data-testid="rota-unavailable">
                            <StatusChip word="Unavailable" size="sm" />
                            <span>The rota couldn’t be read.</span>
                            <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
                        </p>
                    ) : slots.length === 0 ? (
                        <p className="mt-2 text-[12.5px] text-mute">No watches this week.</p>
                    ) : (
                        <ul className="mt-2 flex flex-col gap-1.5" data-testid="rota-slots">
                            {slots.map((slot) => {
                                const day = grid ? dayIndexOf(slot.startsAt, grid) : -1;
                                const removable = now < Date.parse(slot.startsAt);
                                return (
                                    <li key={slot.id} data-watch-id={slot.id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-[8px] border border-line px-3 py-1.5">
                                        <MonoLabel size="xs" tone="dim" weight="semibold" className="w-14 shrink-0 tracking-[0.06em]">
                                            {day >= 0 ? `${DAYS[day]} ${Number((grid?.days[day]?.day ?? '').slice(8, 10)) || ''}` : ''}
                                        </MonoLabel>
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[12.5px] font-semibold text-ink">{lineLabel(slot.capability)}</span>
                                            <span className="block font-mono text-[10.5px] tabular-nums text-mute">{`${time(slot.startsAt)} to ${time(slot.endsAt)}`}</span>
                                        </span>
                                        <span className="min-w-0 max-w-[12rem] text-[12px]">
                                            {slot.holder && 'id' in slot.holder
                                                ? <MemberChip userId={slot.holder.id} density="inline" now={now} />
                                                : slot.holder ? <span className="text-mute">{slot.holder.former}</span>
                                                    : <MonoLabel size="xs" tone="risk" weight="bold" className="tracking-[0.04em]">Nobody yet</MonoLabel>}
                                        </span>
                                        {removable && (
                                            <ActionButton variant="link" size="sm" onClick={() => { void remove(slot); }} disabled={busy !== null} aria-label={`Remove ${day >= 0 ? WEEKDAY[day] : ''} ${lineLabel(slot.capability)} ${time(slot.startsAt)}`}>
                                                Remove
                                            </ActionButton>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </div>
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
                label="Rota weeks"
            />
        </div>
    );
}
