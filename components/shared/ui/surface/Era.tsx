import React, { ReactNode, useEffect, useId, useState } from 'react';
import { cx } from './cx';
import Panel from './Panel';
import MonoLabel from './MonoLabel';
import ActionButton from './ActionButton';
import Field, { TextInput } from './Field';
import TypedPhraseField from './TypedPhraseField';
import { useTypedPhrase } from './typedPhrase';
import { formatUserDateTime, formatUserDate, FormatPrefs } from '../../../../lib/time';

/**
 * A change is a signed entry, never a deletion, so every line here is something the record
 * will SHOW afterwards ("4,312 units of physical stock zeroed by one signed movement per
 * line, reversible for 7 days").
 */
export interface EraChange {
    /** The entry in words, after the count: "open issuances closed as wiped". */
    text: string;
    /**
     * How many rows the entry touches; printed grouped before `text`. Omit for a line with no
     * count ("a rebuild list is generated from your own minimum levels"). A line with `count
     * === 0` is not rendered at all: nothing changes, so it is not a change.
     */
    count?: number;
}

/** What made the app offer an era. Detection offers, never acts: this is a sentence, not a trigger. */
export interface EraTrigger {
    /** "The catalogue sync saw a major patch". Printed as a sentence; the time follows it. */
    what: string;
    at: string | number | Date;
}

export interface EraOfferProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
    /** The era the button would start: "Start era 4". */
    next: number;
    /** The era running now, for the closing "ERA 3 RAN 142 DAYS" line. */
    current: { number: number; days: number };
    /** Why the offer is on screen. Omitted when the org opened the offer itself. */
    trigger?: EraTrigger;
    /** "every Q-Record and issuance history", "the whole treasury ledger, forever", … */
    survives: string[];
    changes: EraChange[];
    /** The ONLY path that starts an era. Nothing in this component calls it on mount, on a timer, or from `trigger`. */
    onStart: () => void;
    /** "Not wiped — dismiss". */
    onDismiss: () => void;
    /** A start is in flight: both buttons go inert (a dismiss during a start would hide an era that still begins). */
    busy?: boolean;
    /**
     * The clock the trigger's relative form ("4h ago") is measured against, so a page can hand
     * every timed component the same instant and a test can pin it. Left out (or not a finite
     * number), the panel reads the wall clock itself: once at mount, and once more, deferred,
     * whenever it is left to its own clock — there is no interval, because the panel is
     * short-lived and static and the absolute time is printed first.
     */
    now?: number;
    prefs?: FormatPrefs;
    className?: string;
}

export interface EraMarkProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
    number: number;
    className?: string;
}

const FIXED_COPY = 'If your org was wiped, starting an era now is cleaner than correcting stock item by item. If it wasn’t, ignore this. Nothing happens.';

const grouped = (n: number): string => n.toLocaleString('en-GB');

/** The props take anything Date can read; the formatters in lib/time take ISO. Invalid (incl. ±Infinity) → null → "—". */
function toEpochMs(value: string | number | Date): number | null {
    const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
    return Number.isNaN(ms) ? null : ms;
}

/**
 * The shared `formatRelativeTime` reads `Date.now()` itself and has no `now`-aware form, so
 * the arithmetic lives here with the same words (as Freshness does) and takes the panel's
 * clock. Past thirty days it falls back to the viewer's date format.
 */
function relativeTo(atMs: number, now: number, prefs?: FormatPrefs): string {
    const diff = now - atMs;
    const past = diff >= 0;
    const s = Math.floor(Math.abs(diff) / 1000);
    if (s < 45) return past ? 'just now' : 'in a moment';
    const m = Math.floor(s / 60);
    if (m < 60) return past ? `${m}m ago` : `in ${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return past ? `${h}h ago` : `in ${h}h`;
    const d = Math.floor(h / 24);
    if (d < 30) return past ? `${d}d ago` : `in ${d}d`;
    return formatUserDate(new Date(atMs).toISOString(), prefs);
}

/** "RAN 142 DAYS" · "RAN 1 DAY" · "RAN LESS THAN A DAY" — never "0 DAYS". */
function ranFor(days: number): string {
    if (days < 1) return 'RAN LESS THAN A DAY';
    return `RAN ${grouped(days)} ${days === 1 ? 'DAY' : 'DAYS'}`;
}

/**
 * "Start a new era — offered, never automatic."
 *
 * Stock belongs to an era; history spans all of them. Nothing is ever deleted — a wipe is an
 * event in the record, not a gap in it. This panel says what survives and what changes (as
 * signed entries), and offers ONE button. `onStart` is wired to that button and to nothing
 * else: there is no effect, no timer and no reaction to `trigger` appearing — detection
 * offers, never acts (tests/kitEra.test.tsx pins that the only path is the click).
 *
 * It does not announce (no `role="status"` / `role="alert"`): an offer that spoke up would
 * be pressure, and the panel holds two buttons, which a live region should not. It is a
 * named `<section>` (role region) the page places; nothing here takes focus on mount.
 */
export default function EraOffer({
    next,
    current,
    trigger,
    survives,
    changes,
    onStart,
    onDismiss,
    busy = false,
    now: nowProp,
    prefs,
    className = '',
    ...rest
}: EraOfferProps) {
    const id = useId();
    const eyebrowId = `${id}-eyebrow`;
    const survivesId = `${id}-survives`;
    const changesId = `${id}-changes`;

    // A non-finite `now` (NaN, ±Infinity) is no clock at all; treat it as not supplied.
    const supplied = typeof nowProp === 'number' && Number.isFinite(nowProp) ? nowProp : undefined;
    // `Date.now()` during render is impure (react-hooks/purity), so the wall clock is state:
    // seeded at mount, and re-read once — deferred a tick, never synchronously in the effect
    // body — whenever the panel is left to its own clock, so a `now` that is removed does not
    // leave the mount-time value standing. No interval: the panel is short-lived and static.
    const [wall, setWall] = useState(() => Date.now());
    useEffect(() => {
        if (supplied !== undefined) return;
        const t = setTimeout(() => setWall(Date.now()), 0);
        return () => clearTimeout(t);
    }, [supplied]);
    const clock = supplied ?? wall;

    const triggerMs = trigger ? toEpochMs(trigger.at) : null;
    const triggerIso = triggerMs === null ? null : new Date(triggerMs).toISOString();
    const absolute = triggerIso ? formatUserDateTime(triggerIso, prefs) : '·';
    const relative = triggerMs === null ? '' : relativeTo(triggerMs, clock, prefs);

    // A change with nothing to change is not listed: "0 listings deactivated" claims a change that
    // does not happen. Lines with no count at all ("a rebuild list is generated…") stay.
    const visibleChanges = changes.filter((c) => c.count === undefined || c.count > 0);

    return (
        <Panel
            as="section"
            wash="accent"
            aria-labelledby={eyebrowId}
            className={className}
            header={
                <div className="flex flex-col gap-2">
                    <MonoLabel as="h2" size="xs" tone="accent" id={eyebrowId}>
                        Start a new era · Offered, never automatic
                    </MonoLabel>
                    {trigger != null && (
                        <p className="text-[13px] text-ink-2">
                            {trigger.what}{' '}
                            <span className="text-mute" aria-hidden="true">·</span>{' '}
                            <time
                                dateTime={triggerIso ?? undefined}
                                className="font-mono text-[11px] text-dim tabular-nums whitespace-nowrap"
                            >
                                {absolute}{relative ? ` · ${relative}` : ''}
                            </time>
                        </p>
                    )}
                    <p className="text-[12.5px] text-mute">{FIXED_COPY}</p>
                </div>
            }
            footer={
                <>
                    {/* `loading` sets aria-busy, swaps in the spinner and makes the button inert. */}
                    <ActionButton variant="primary" size="sm" onClick={onStart} loading={busy}>
                        Start era {next}
                    </ActionButton>
                    <ActionButton variant="ghost" size="sm" onClick={onDismiss} disabled={busy}>
                        Not wiped · dismiss
                    </ActionButton>
                    <MonoLabel size="xs" tone="faint" className="ml-auto tabular-nums">
                        Era {current.number} {ranFor(current.days)}
                    </MonoLabel>
                </>
            }
            {...rest}
        >
            <div className="grid gap-5 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                    <MonoLabel as="h3" size="xs" tone="accent" id={survivesId}>What survives</MonoLabel>
                    <ul aria-labelledby={survivesId} className="flex flex-col gap-1.5 pl-4 list-disc marker:text-ok text-[12.5px] text-ink-2">
                        {survives.length === 0 ? (
                            <li className="list-none -ml-4 text-mute">·</li>
                        ) : survives.map((line) => (
                            <li key={line}>{line}</li>
                        ))}
                    </ul>
                </div>
                <div className="flex flex-col gap-2">
                    <MonoLabel as="h3" size="xs" tone="accent" id={changesId}>What changes · as signed entries, never deletions</MonoLabel>
                    <ul aria-labelledby={changesId} className="flex flex-col gap-1.5 pl-4 list-disc marker:text-warn text-[12.5px] text-ink-2">
                        {visibleChanges.length === 0 ? (
                            <li className="list-none -ml-4 text-mute">·</li>
                        ) : visibleChanges.map((change) => (
                            <li key={change.text}>
                                {change.count !== undefined && (
                                    <>
                                        <span className="font-semibold text-ink tabular-nums">{grouped(change.count)}</span>{' '}
                                    </>
                                )}
                                {change.text}
                            </li>
                        ))}
                    </ul>
                </div>
            </div>
        </Panel>
    );
}

/**
 * The mark a stock row or a ledger line carries. Stock belongs to an era; the ledger
 * spans all of them, so a line says which one it belongs to.
 */
export function EraMark({ number, className = '', ...rest }: EraMarkProps) {
    return (
        <MonoLabel size="xs" tone="dim" className={cx('tabular-nums whitespace-nowrap', className)} {...rest}>
            Era {number}
        </MonoLabel>
    );
}

/** One ruled row of the era confirm (1n): what goes to zero, what is kept, what the new era starts with. */
export interface EraConfirmRow {
    /** risk: what the start zeroes; ok: what it keeps; neutral: what it hands you. Colour is the row's status only. */
    tone: 'risk' | 'ok' | 'neutral';
    /** fa- class without the family ("fa-shield-halved"). */
    icon: string;
    title: ReactNode;
    detail?: ReactNode;
}

export interface EraConfirmProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children' | 'title'> {
    /** The era the start begins: "Start era 4", "START ERA 4". */
    next: number;
    /** The phrase the starter types, exactly as the server checks it ("START ERA 4"). */
    phrase: string;
    /** The three ruled rows: zeroed, kept, handed over. Figures in them are the live counts the start is checked against. */
    rows: EraConfirmRow[];
    /**
     * The ONLY path that starts an era: the button, after the name and the phrase. Gets the name, trimmed, and the
     * phrase as typed, upper-cased (the field shows capitals, so "start era 4" is what the reader meant).
     */
    onStart: (name: string, typedPhrase: string) => void;
    /** A start is in flight: the form goes inert and the button shows it. */
    busy?: boolean;
    /** Why the last start was refused, in the server's words. */
    error?: ReactNode;
    /** Who is told when it starts (Reach), stated before the button. */
    reach?: ReactNode;
    /** Who can start or undo an era: the holder footnote. */
    holders?: ReactNode;
    /** The longest name (019's org_eras name shape: 60). */
    nameMax?: number;
    /** The heading. Defaults to "Start a new era". */
    heading?: ReactNode;
    className?: string;
}

const ROW_TONE: Record<EraConfirmRow['tone'], { row: string; icon: string }> = {
    risk: { row: 'border-risk/30 bg-risk/5', icon: 'text-risk' },
    ok: { row: 'border-ok/25 bg-ok/5', icon: 'text-ok' },
    neutral: { row: 'border-line bg-well', icon: 'text-accent' },
};

/**
 * The one signed action that starts an era; the three ruled rows (what goes to zero, what is kept, what the new era
 * hands you), the era's name, the typed phrase, and ONE button. The static risk tape above the button is the only
 * place Logistics draws the tape: one texture, one meaning, and it does not crawl while somebody decides. Nothing
 * here calls `onStart` except the button, and the button acts only once the name is given and the phrase typed
 * exactly (the server checks both again).
 */
export function EraConfirm({
    next, phrase, rows, onStart, busy = false, error, reach, holders, nameMax = 60, heading, className = '', ...rest
}: EraConfirmProps) {
    const id = useId();
    const headingId = `${id}-heading`;
    const [name, setName] = useState('');
    const trimmed = name.trim();
    const nameOk = trimmed.length > 0 && [...trimmed].length <= nameMax;
    // The kit's typed-phrase part: the phrase in capitals, the space around it and the case ignored.
    const typed = useTypedPhrase(phrase, { match: 'caseless' });
    const ready = nameOk && typed.armed && !busy;
    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        if (ready) void typed.act(() => onStart(trimmed, typed.value.trim().toUpperCase()));
    };
    return (
        <section aria-labelledby={headingId} className={cx('rounded-[13px] border border-accent-line bg-panel overflow-hidden', className)} {...rest}>
            <form onSubmit={submit} aria-busy={busy || undefined} className="flex flex-col">
                <div className="px-5 pt-5 pb-4 sm:px-6 bg-linear-150 from-accent-soft to-transparent to-60% flex flex-col gap-1.5">
                    <MonoLabel size="xs" tone="accent" weight="semibold" className="tabular-nums">
                        Era {next}{trimmed ? ` · ${trimmed}` : ''}
                    </MonoLabel>
                    <h2 id={headingId} className="text-[20px] sm:text-[22px] font-bold leading-tight tracking-[-0.01em] text-ink">
                        {heading ?? 'Start a new era'}
                    </h2>
                </div>
                <ul className="px-5 sm:px-6 pt-3 flex flex-col gap-2.5">
                    {rows.map((row) => (
                        <li key={`${row.tone}-${row.icon}`} className={cx('flex gap-3 rounded-[10px] border px-4 py-3', ROW_TONE[row.tone].row)}>
                            <i aria-hidden="true" className={cx('fa-solid', row.icon, 'mt-0.5 w-4 text-center text-[13px] shrink-0', ROW_TONE[row.tone].icon)} />
                            <span className="flex flex-col gap-0.5 min-w-0">
                                <span className="text-[13.5px] font-semibold text-ink">{row.title}</span>
                                {row.detail != null && <span className="text-[12px] text-dim">{row.detail}</span>}
                            </span>
                        </li>
                    ))}
                </ul>
                <div className="px-5 sm:px-6 pt-5 grid gap-3 sm:grid-cols-2">
                    <Field label="Name the era">
                        <TextInput value={name} placeholder="Alpha 4.3" onChange={(e) => setName(e.target.value)} maxLength={nameMax} autoComplete="off" disabled={busy} />
                    </Field>
                    <TypedPhraseField state={typed} label={`Type ${phrase}`} capitals disabled={busy} inputClassName="uppercase" />
                </div>
                {reach != null && <p className="px-5 sm:px-6 pt-3 text-[12.5px] text-ink-2">{reach}</p>}
                {error != null && <p role="alert" className="px-5 sm:px-6 pt-3 text-[12.5px] text-risk">{error}</p>}
                <div aria-hidden="true" data-still="" className="mt-5 h-1.5 sf-tape sf-tape-risk" />
                <div className="px-5 sm:px-6 py-4 border-t border-line-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                    <ActionButton type="submit" variant="danger" size="sm" disabled={!ready} loading={busy}>
                        Start era {next}
                    </ActionButton>
                    {holders != null && <span className="text-note text-dim">{holders}</span>}
                </div>
            </form>
        </section>
    );
}
