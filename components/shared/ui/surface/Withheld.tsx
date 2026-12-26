import React from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import StatusChip from './StatusChip';
import { formatUserDate, type FormatPrefs } from '../../../../lib/time';
import { withheldAgeWords } from './peopleOpsMeasure';

/**
 * Everything the client is ever told about a record it may not read.
 *
 * This type IS the contract that the content never arrives. It is a closed allowlist: the
 * mechanism in words, and a per-module handful of extras (Intel adds kind + level + date + a
 * GENERIC grantor pointer; People Ops adds age; Shell adds nothing). There is deliberately no
 * `title`, `subject`, `author` or `body` field — a withheld row is a count and a reason, and
 * the server must never send the field it withheld. A blur over real text would ship the
 * content to the browser; a hatch over a reason ships nothing. The row component below reads
 * these keys by name and never spreads or iterates the object, so a key that is not here does
 * not render even if it arrives (see tests/kitWithheld.test.tsx).
 */
export interface WithheldInfo {
    /** The MECHANISM in words: "Above your clearance", "Client-identifying marker", "Sealed to named readers", "Names you — recusal applies". Never the content. */
    reason: string;
    /** ISO timestamp of the record — Intel / People Ops allowlist. A date says WHEN, not WHAT. */
    date?: string;
    /** Intel allowlist: the record kind ("Report", "Bulletin"). */
    kind?: string;
    /** Intel allowlist: the clearance level the record sits at. */
    level?: string;
    /**
     * People Ops allowlist: the record's age in whole days, drawn "day 9". A withheld case keeps its place in a register
     * sorted by what is overdue, so its age is the one fact about it the sort may read; the row carries it as
     * `data-age-days` too. A number, never words, so nothing but an age can arrive here.
     */
    ageDays?: number;
    /**
     * Alliances allowlist: a relationship above the viewer's clearance keeps its place on the board as its agreed standing and
     * how long it has held, and nothing else of it.
     */
    standing?: string;
    /** A GENERIC pointer to where the gate is set ("Set on your record, through vetting") — never a name, never a holder count. */
    grantor?: string;
}

export type WithheldDensity = 'house' | 'compact' | 'board';

/**
 * The attribute channels struck from the row. Each is a typed way to put CONTENT on the
 * hatched row — `title` is a tooltip, `children` is a body, and the four aria-* attributes
 * name or describe it (`aria-labelledby` in particular beats a post-spread `aria-label` in the
 * accessible-name algorithm, so it would rename the row past the mechanism label set below).
 * They are Omitted from the props type AND dropped at runtime (`withoutContentChannels`), so a
 * loosely typed spread cannot smuggle one in. `role` stays passable: RowTable's wrapper and any
 * other integrator may still say what the row is, just not what it contains.
 */
type ContentChannel = 'title' | 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'aria-description' | 'children';

const CONTENT_CHANNELS: ReadonlySet<string> = new Set<ContentChannel>([
    'title', 'aria-label', 'aria-labelledby', 'aria-describedby', 'aria-description', 'children',
]);

/** Runtime half of the `ContentChannel` contract — the type alone does not bind a spread typed as `object`. */
function withoutContentChannels<T extends object>(attrs: T): T {
    return Object.fromEntries(Object.entries(attrs).filter(([k]) => !CONTENT_CHANNELS.has(k))) as T;
}

export interface WithheldRowProps extends Omit<React.HTMLAttributes<HTMLDivElement>, ContentChannel> {
    info: WithheldInfo;
    /** 56px rows at house density, 44px compact — the Baseline row floor, same as RowTable. */
    density?: WithheldDensity;
    /**
     * `chip` (default): the WITHHELD chip, the reason beside it, the full hatch. `quiet`: the reason in faint text, a lock at the
     * right edge and a lighter hatch, no chip, for a list where a withheld line is ordinary and must not outshout the rows around
     * it. It reads only `info.reason`. `case`: the slim bordered row "A case exists · sealed · day 9", a lock and that one line,
     * no hatch and no chip. `info.reason` is the mechanism's short word ("Sealed", "Restricted"); it reads that and
     * `info.ageDays` only, and carries the age as `data-age-days` like the chip row. `density` does not apply.
     */
    variant?: 'chip' | 'quiet' | 'case';
    prefs?: FormatPrefs;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const DENSITY: Record<WithheldDensity, string> = {
    house: 'min-h-14',
    compact: 'min-h-11',
    board: 'min-h-[52px]',
};

/** Text sits on a near-opaque panel pill so it stays legible over the hatch behind it. */
const PILL = 'inline-flex items-center gap-2 rounded-md bg-panel/90 px-2 py-1';

/**
 * The allowlisted meta as ONE mono line. Intel's pair is printed as a pair. People Ops' age is
 * its own unit ("day 9").
 */
function metaLine(info: WithheldInfo): string | null {
    const parts: string[] = [];
    if (info.standing !== undefined) parts.push(info.standing);
    if (info.level !== undefined || info.kind !== undefined) parts.push(`${info.level ?? 'not sent'} · ${info.kind ?? 'not sent'}`);
    const age = withheldAgeWords(info.ageDays);
    if (age !== null) parts.push(age);
    return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * Whether `iso` is a date the formatter will read. An unreadable one prints "—" in a plain
 * span rather than inside `<time dateTime>`: a `<time>` whose machine value is not a date
 * is a claim the row cannot make, and a reader that speaks the attribute would voice junk.
 */
const parsesAsDate = (iso: string): boolean => !Number.isNaN(new Date(iso).getTime());

/**
 * A record you may not read still occupies its place and still counts (rule part 1: keeps its
 * place). It renders as a plain `div` with no row role of its own — the integrator wraps it
 * (or passes `role` through `...rest`) for RowTable, where the `aria-label` below names the
 * row for the reader. It is the `sf-hatch` fill, never `filter: blur()`: the hatch is drawn
 * over a reason, not over the content, because the content is never here to blur (see
 * `WithheldInfo`).
 *
 * The row reads `info` by key. Nothing is spread and nothing is iterated, so an extra field
 * that reaches the client by mistake is still not rendered. The attribute spread is filtered
 * the same way (`ContentChannel`): what a caller may add to the row is presentation and a
 * role, never a name, a description, a tooltip or a body.
 */
export default function WithheldRow({ info, density = 'house', variant = 'chip', prefs, className = '', ...rest }: WithheldRowProps) {
    const meta = metaLine(info);
    if (variant === 'case') {
        const age = withheldAgeWords(info.ageDays);
        return (
            <div
                className={cx('flex min-w-0 items-center gap-[11px] rounded-[9px] border border-line bg-panel px-3 py-2.5', className)}
                {...withoutContentChannels(rest)}
                aria-label={`Withheld · ${info.reason}`}
                data-withheld-variant="case"
                data-age-days={age !== null ? Math.floor(info.ageDays ?? 0) : undefined}
            >
                <i className="fa-solid fa-lock shrink-0 text-[11px] text-alert" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-[12px] font-medium leading-4 text-faint">
                    {['A case exists', midSentence(info.reason), ...(age !== null ? [age] : [])].join(' · ')}
                </span>
            </div>
        );
    }
    if (variant === 'quiet') {
        return (
            <div
                className={cx('relative flex items-center gap-3 px-[18px] py-1 sf-hatch-quiet', DENSITY[density], className)}
                {...withoutContentChannels(rest)}
                aria-label={`Withheld · ${info.reason}`}
                data-withheld-variant="quiet"
            >
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-mute">{info.reason}</span>
                {/* The lock is the glyph that says "withheld" here; the aria-label says it in words. */}
                <i className="fa-solid fa-lock shrink-0 text-[11px] text-faint" aria-hidden="true" />
            </div>
        );
    }
    return (
        <div
            className={cx(
                'relative flex flex-wrap items-center gap-x-3 gap-y-1 px-[18px] py-1 bg-panel sf-hatch text-ink-2',
                DENSITY[density],
                className,
            )}
            {...withoutContentChannels(rest)}
            /* Set after the spread so the label is always the mechanism, never a caller's relabel. */
            aria-label={`Withheld · ${info.reason}`}
            data-age-days={withheldAgeWords(info.ageDays) !== null ? Math.floor(info.ageDays ?? 0) : undefined}
        >
            {info.date !== undefined && (
                <MonoLabel size="sm" tone="dim" className={cx(PILL, 'shrink-0 tabular-nums')}>
                    {parsesAsDate(info.date)
                        ? <time dateTime={info.date}>{formatUserDate(info.date, prefs)}</time>
                        : <span>·</span>}
                </MonoLabel>
            )}
            <span className={cx(PILL, 'min-w-0 flex-wrap gap-y-1')}>
                {/* A glyph beside the chip: colour is never the only signal. */}
                <i className="fa-solid fa-lock text-[10px] text-alert" aria-hidden="true" />
                <StatusChip word="Withheld" size="sm" />
                {meta !== null && (
                    <MonoLabel size="sm" tone="dim" className="tabular-nums">{meta}</MonoLabel>
                )}
                <span className="text-[12px] text-mute">{info.reason}</span>
                {info.grantor !== undefined && (
                    <MonoLabel size="xs" tone="faint">{info.grantor}</MonoLabel>
                )}
            </span>
        </div>
    );
}

export interface WithheldReason {
    /** How many of the withheld rows this mechanism accounts for. */
    count: number;
    /** The mechanism in words: "Above your clearance", "Client-identifying marker". */
    mechanism: string;
    /** Where the gate is set, generically: "Your clearance is set on your record, through vetting in HR". */
    how: string;
}

export interface WithheldSummaryProps {
    withheld: number;
    total: number;
    /** Plural noun for the rows: "entries", "reports", "records". */
    what: string;
    reasons: WithheldReason[];
    className?: string;
}

const grouped = (n: number): string => n.toLocaleString('en-GB');

/**
 * Mid-sentence case for the mechanism: only the FIRST character is lowered, so "Above your
 * clearance" reads "1 above your clearance" while a level or a place name ("Set on your
 * record, through vetting") keeps its capitals.
 */
const midSentence = (s: string): string => (s.length > 0 ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/**
 * Rule parts 2 and 3: keeps its count, and explains the mechanism, never the content. The
 * disclosure under it is a native `<details>`, so the keyboard path (Enter / Space on the
 * focusable `<summary>`) is the browser's own and needs no handler here. Nothing renders at
 * zero — a panel saying "0 are withheld" would be a claim about what was NOT hidden, which
 * this component cannot make.
 *
 * The last three words are deliberately dropped here. A client-identifying marker is not a
 * clearance matter (no clearance overrides it), so a panel that blamed clearance for every
 * withheld row would misname the mechanism for the marker's — the per-reason lines under the
 * disclosure are where each mechanism is named, and the ratio line stays true for all of
 * them.
 *
 * `role="note"`: it is a parenthetic remark on the list above it, read in place — not a live
 * region, because the count changes only when the list does and the list announces itself.
 */
export function WithheldSummary({ withheld, total, what, reasons, className = '' }: WithheldSummaryProps) {
    if (withheld === 0) return null;
    return (
        <div
            role="note"
            className={cx('rounded-[10px] border border-line-2 bg-well px-4 py-3 text-[12.5px] text-ink-2', className)}
        >
            <p className="flex items-center gap-2">
                <i className="fa-solid fa-lock text-[10px] text-alert" aria-hidden="true" />
                <span>
                    <span className="font-semibold text-ink tabular-nums">{grouped(withheld)}</span>
                    {' of '}
                    <span className="tabular-nums">{grouped(total)}</span>
                    {` ${what} are withheld`}
                </span>
            </p>
            <details className="group mt-2">
                <summary
                    className={cx(
                        'inline-flex cursor-pointer select-none items-center gap-[6px] rounded-sm text-[12px] font-semibold text-accent hover:text-accent-hover',
                        'list-none [&::-webkit-details-marker]:hidden',
                        FOCUS,
                    )}
                >
                    <i className="fa-solid fa-chevron-right text-[9px] transition-[transform] duration-150 group-open:rotate-90" aria-hidden="true" />
                    Why am I seeing this?
                </summary>
                <ul className="mt-2 flex flex-col gap-1 text-[12px] text-mute">
                    {reasons.map((r) => (
                        <li key={`${r.mechanism}|${r.how}`}>{`${grouped(r.count)} ${midSentence(r.mechanism)}. ${r.how}`}</li>
                    ))}
                </ul>
                {/* A sentence, so prose at the 12px floor — never a 9.5px mono microlabel. */}
                <p className="mt-3 text-[12px] text-faint">
                    This panel never says what they are, who filed them, or who they concern.
                </p>
            </details>
        </div>
    );
}
