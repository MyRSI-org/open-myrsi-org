import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { OperationType, type HydratedOperation } from '../../../../types';
import { ActionButton, Field, MonoLabel, Select, Switch, TextInput } from '../../../shared/ui';
import AutoField from '../../../shared/ui/surface/AutoField';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import { FieldSaveGroupContext, useCheckedGroupMember, useDoneOnceSaved } from '../../../shared/ui/surface/fieldSaveGroup';
import LocationInput from '../../../ui/LocationInput';
import { useMembers } from '../../../../contexts/MembersContext';
import { zonedParts } from '../../../../lib/operations/lanes';
import { DURATIONS, normalizeClock, wallTimeToIso } from '../create/createModel';
import { spanWords, SERIES_SCOPE_WORDS } from '../shell/shellModel';
import { ADDITIONAL_PLACES_MAX } from '../../../../lib/operations/phase';
import { cx } from '../../../shared/ui/surface/cx';
import { locationPatch, placesOf, placesPatch } from './planModel';
import { discordSaveWordsOf, useOrderScope } from './orderWrite';
import { PickField } from './inPlace';
import { inServerWords } from './inPlaceWrite';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** One "other place" row: its own key, kept while rows above it are removed (a place's text is not unique while typed). */
interface PlaceRow { key: number; text: string }
let placeRowSeq = 0;
const placeRow = (text: string): PlaceRow => ({ key: ++placeRowSeq, text });

/** The op's start as the wall time the viewer types ("2026-09-15", "20:00"), in their zone. */
function wallOf(iso: string | null | undefined, timeZone?: string | null): { date: string; time: string } {
    const ms = iso ? Date.parse(iso) : NaN;
    if (!Number.isFinite(ms)) return { date: '', time: '' };
    const p = zonedParts(ms, timeZone);
    return { date: `${p.year}-${pad2(p.month)}-${pad2(p.day)}`, time: `${pad2(p.hour)}:${pad2(p.minute)}` };
}

const minsOf = (op: Pick<HydratedOperation, 'scheduledStart' | 'scheduledEnd'>): number => {
    const start = op.scheduledStart ? Date.parse(op.scheduledStart) : NaN;
    const end = op.scheduledEnd ? Date.parse(op.scheduledEnd) : NaN;
    return Number.isFinite(start) && Number.isFinite(end) && end > start ? Math.round((end - start) / 60_000) : 0;
};

const TIME_WORDS = 'Give a start date and a 24-hour time, like 20:00.';
const KIND_OPTIONS = Object.values(OperationType).map((t) => ({ value: t as string, label: t as string }));

/**
 * The order's details in place, under the header: its name (on Enter or leaving it: each save renames the op's Discord channel) and kind, when it runs, where (the primary place and up
 * to ten more, v15 #14), the host unit and whether it tracks aUEC (each as picked). Each field saves itself through `onSave`, the order's one write; a refusal is said under the field
 * in the server's words. Unchanged sends nothing, cleared clears the text and the legacy link); the other places are sent only when the list changed (`placesPatch`). What Discord
 * could not be kept in step with (the op channel's name, the posts) is said under the panel. Done closes it once every field is saved; a refused save keeps it open with the server's
 * words under its field.
 */
export function OrderDetailsInPlace({ operation, timeZone, zone, onSave, onDone }: {
    operation: HydratedOperation;
    timeZone?: string | null;
    zone: string;
    onSave: (updates: Record<string, unknown>) => Promise<unknown>;
    onDone: () => void;
}) {
    const { units } = useMembers();
    // On The series the times stay each instance's own: a new day or time is a new series.
    const { scope, note } = useOrderScope();
    const forSeries = scope === 'series';
    const record = `${operation.id}:details`;
    // The op channel's words stand until a save that could rename it answers (a name, or words of its own); the posts' are each save's.
    const [channelWords, setChannelWords] = useState<string | null>(null);
    const [postWords, setPostWords] = useState<string | null>(null);
    const discordWords = [channelWords, postWords].filter(Boolean).join(' ') || null;
    const panelRef = useRef<HTMLElement>(null);
    // Opened, the panel comes into view with the cursor in its first field (the pen sits in the header; the places' pen on S).
    useEffect(() => {
        const panel = panelRef.current;
        panel?.scrollIntoView?.({ block: 'nearest' });
        panel?.querySelector<HTMLInputElement>('input')?.focus();
    }, []);
    const send = (updates: Record<string, unknown>) => inServerWords(async () => {
        const answer = await onSave(updates);
        const channel = discordSaveWordsOf(answer, 'channel');
        if (channel !== null || 'name' in updates) setChannelWords(channel);
        setPostWords(discordSaveWordsOf(answer, 'posts'));
        return answer;
    })();
    const panel = useDoneOnceSaved(onDone);
    return (
        <FieldSaveGroupContext value={panel.report}>
        <section ref={panelRef} aria-labelledby="order-details-heading" data-testid="order-details"
            className="rounded-[13px] border border-accent-line bg-panel px-[18px] py-4 @min-[40rem]:px-6 motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:starting:-translate-y-1 motion-safe:starting:opacity-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <MonoLabel as="h2" id="order-details-heading" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">
                    {forSeries ? 'The series · Name and place' : 'The order · Name, time and place'}
                </MonoLabel>
                <span className="flex-1" aria-hidden="true" />
                <ActionButton size="sm" variant="ghost" onClick={panel.done}>Done</ActionButton>
            </div>
            <p className="mt-1.5 text-[12px] text-dim" data-testid="order-details-reach">
                {forSeries ? SERIES_SCOPE_WORDS.series : note ? SERIES_SCOPE_WORDS.oneDetails : 'These freeze when the operation goes live. After that, changes are logged orders.'}
            </p>
            <div className="mt-4 grid gap-4 @min-[48rem]:grid-cols-2">
                {/* One write per edit: each renames the op's Discord channel, which Discord allows twice in ten minutes. */}
                <AutoField label="Name" record={record} value={operation.name} maxLength={120} required sendOn="leave"
                    send={(text) => (text.trim() ? send({ name: text.trim() }) : Promise.reject(new Error('Name the operation.')))} />
                <PickField label="Kind" record={record} value={operation.type} options={KIND_OPTIONS} send={(type) => send({ type })} />
                {!forSeries && <WhenFields record={record} operation={operation} timeZone={timeZone} zone={zone} send={send} />}
                <LocationField record={record} operation={operation} send={send} />
                <OtherPlaces record={record} operation={operation} send={send} />
                <PickField label="Host unit" record={record} value={operation.unitId ? String(operation.unitId) : ''}
                    options={[{ value: '', label: 'No unit' }, ...units.map((u) => ({ value: String(u.id), label: u.name }))]}
                    send={(v) => send({ unitId: v ? Number(v) : null })} />
                <TracksUec record={record} value={!!operation.tracksUec} send={(tracksUec) => send({ tracksUec })} />
            </div>
            {discordWords && <p role="status" className="mt-3 text-[12.5px] text-warn" data-testid="order-details-discord">{discordWords}</p>}
        </section>
        </FieldSaveGroupContext>
    );
}

/**
 * When it starts and how long it runs: one value (start and end together), sent on Enter or leaving a box once it parses, or as
 * picked. A time that does not parse is said under the field and holds Done open until it parses or is put back.
 */
function WhenFields({ record, operation, timeZone, zone, send }: {
    record: string; operation: HydratedOperation; timeZone?: string | null; zone: string; send: (u: Record<string, unknown>) => Promise<unknown>;
}) {
    const read = wallOf(operation.scheduledStart, timeZone);
    const readMins = minsOf(operation);
    const [date, setDate] = useState(read.date);
    const [time, setTime] = useState(read.time);
    const [mins, setMins] = useState(readMins);
    const [bad, setBad] = useState(false);
    // Typed into a box and not yet checked: Done checks it as leaving the box would.
    const typedRef = useRef(false);
    const save = useFieldSave<Record<string, unknown>>((u) => send(u), { record });
    const durations = useMemo(() => {
        const list: Array<{ mins: number; label: string }> = [...DURATIONS];
        if (readMins > 0 && !list.some((d) => d.mins === readMins)) list.push({ mins: readMins, label: spanWords(readMins * 60_000) });
        return list.sort((a, b) => a.mins - b.mins);
    }, [readMins]);
    const commit = (d: string, t: string, m: number) => {
        typedRef.current = false;
        const startIso = d || t ? wallTimeToIso(d, normalizeClock(t), timeZone) : null;
        if ((d || t) && !startIso) { setBad(true); return; }
        setBad(false);
        if (t) setTime(normalizeClock(t));
        const endIso = startIso && m > 0 ? new Date(Date.parse(startIso) + m * 60_000).toISOString() : null;
        const same = (a: string | null | undefined, b: string | null) => (a ? Date.parse(a) : null) === (b ? Date.parse(b) : null);
        if (same(operation.scheduledStart, startIso) && same(operation.scheduledEnd, endIso) && !save.held) return;
        save.commit({ scheduledStart: startIso, scheduledEnd: endIso });
    };
    useCheckedGroupMember(bad, () => { if (typedRef.current) commit(date, time, mins); });
    const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); commit(date, time, mins); } };
    return (
        <div className="flex min-w-0 flex-col gap-1 @min-[48rem]:col-span-2">
            <div className="grid gap-3 grid-cols-2 sm:grid-cols-[minmax(0,1fr)_110px_150px]">
                <Field label={`Starts · ${zone}`} className="col-span-2 sm:col-span-1" error={bad ? TIME_WORDS : undefined}>
                    <TextInput type="date" value={date} onChange={(e) => { setDate(e.target.value); setBad(false); typedRef.current = true; }} onBlur={(e) => commit(e.target.value, time, mins)} onKeyDown={enter} />
                </Field>
                <Field label="At">
                    <TextInput value={time} onChange={(e) => { setTime(e.target.value); setBad(false); typedRef.current = true; }} onBlur={(e) => commit(date, e.target.value, mins)} onKeyDown={enter}
                        inputMode="numeric" placeholder="20:00" maxLength={5} autoComplete="off" className="font-mono" />
                </Field>
                <Field label="Runs for">
                    <Select value={String(mins)} onChange={(e) => { const m = Number(e.target.value); setMins(m); commit(date, time, m); }}>
                        {readMins === 0 && <option value="0">Not set</option>}
                        {durations.map((d) => <option key={d.mins} value={d.mins}>{d.label}</option>)}
                    </Select>
                </Field>
            </div>
            <SaveLine state={save.state} onRetry={save.retry} />
        </div>
    );
}

/** The primary place, saved on a pause or leaving it. */
function LocationField({ record, operation, send }: { record: string; operation: HydratedOperation; send: (u: Record<string, unknown>) => Promise<unknown> }) {
    const readLocation = operation.locationText || operation.location?.name || '';
    const [text, setText] = useState(readLocation);
    // What the server holds: the read it opened on, then each value saved (a read still on its way says nothing newer).
    const heldRef = useRef(readLocation);
    const save = useFieldSave<string>(async (v) => {
        const patch = locationPatch(heldRef.current, v);
        if (Object.keys(patch).length === 0) return null;
        const out = await send(patch);
        heldRef.current = v.trim();
        return out;
    }, { record });
    const id = useId();
    return (
        <Field label="Location" id={id}>
            {/* Leaving it sends what waits (a suggestion's press keeps the caret, so picking one is not leaving). */}
            <div onBlur={save.flush}>
                <LocationInput id={id} value={text} onChange={(v) => { setText(v); save.change(v); }} required={false} />
            </div>
            <SaveLine state={save.state} onRetry={save.retry} />
        </Field>
    );
}

/**
 * The other places, one list written whole: a typed place on a pause or leaving it, a removed one at once, sent only when the
 * list changed. Add a place puts the cursor in the new row.
 */
function OtherPlaces({ record, operation, send }: { record: string; operation: HydratedOperation; send: (u: Record<string, unknown>) => Promise<unknown> }) {
    const readMore = placesOf(operation).more;
    const [rows, setRows] = useState<PlaceRow[]>(() => readMore.map(placeRow));
    const heldRef = useRef<readonly string[]>(readMore);
    const save = useFieldSave<string[]>(async (list) => {
        const patch = placesPatch(heldRef.current, list);
        if (Object.keys(patch).length === 0) return null;
        const out = await send(patch);
        heldRef.current = list;
        return out;
    }, { record });
    const put = (next: PlaceRow[], now: boolean) => {
        setRows(next);
        const list = next.map((r) => r.text);
        if (now) save.commit(list); else save.change(list);
    };
    const listRef = useRef<HTMLFieldSetElement>(null);
    const addedRef = useRef<number | null>(null);
    useEffect(() => {
        const added = addedRef.current;
        if (added === null) return;
        addedRef.current = null;
        listRef.current?.querySelector<HTMLInputElement>(`[data-place-key="${added}"] input`)?.focus();
    }, [rows]);
    const addPlace = () => {
        const row = placeRow('');
        addedRef.current = row.key;
        setRows((list) => [...list, row]);
    };
    return (
        <fieldset ref={listRef} className="flex min-w-0 flex-col gap-2" data-testid="order-places">
            <legend className="mb-1.5 text-[12px] font-semibold text-ink-2">Other places</legend>
            {rows.map((p, i) => (
                <div key={p.key} className="flex min-w-0 items-start gap-2" data-place-key={p.key}>
                    <div className="min-w-0 flex-1" onBlur={save.flush}>
                        <LocationInput value={p.text} onChange={(v) => put(rows.map((x) => (x.key === p.key ? { ...x, text: v } : x)), false)} required={false} aria-label={`Other place ${i + 1}`} />
                    </div>
                    <button type="button" onClick={() => put(rows.filter((x) => x.key !== p.key), true)} aria-label={`Remove other place ${i + 1}`}
                        className={cx('mt-1 size-9 shrink-0 grid place-items-center rounded-md text-dim hover:bg-ghost hover:text-risk', 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line')}>
                        <i className="fa-solid fa-xmark text-[12px]" aria-hidden="true" />
                    </button>
                </div>
            ))}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {rows.length < ADDITIONAL_PLACES_MAX && (
                    <ActionButton variant="link" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={addPlace}>
                        Add a place
                    </ActionButton>
                )}
                <SaveLine state={save.state} onRetry={save.retry} />
            </div>
        </fieldset>
    );
}

/** The kit's switch law: it takes effect as it flips, its line beside it. */
function TracksUec({ record, value, send }: { record: string; value: boolean; send: (v: boolean) => Promise<unknown> }) {
    const save = useFieldSave<boolean>((v) => send(v), { record });
    const [shown, setShown] = useState(value);
    const [seen, setSeen] = useState(value);
    if (seen !== value) {
        setSeen(value);
        if (!save.held) setShown(value);
    }
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <Switch label="Track aUEC" hint="Record the take and the costs, and split the payout." checked={shown} onChange={(next) => { setShown(next); save.commit(next); }} />
            <SaveLine state={save.state} onRetry={save.retry} />
        </div>
    );
}
