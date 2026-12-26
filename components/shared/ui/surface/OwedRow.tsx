import React, { ReactNode, useCallback, useEffect, useId, useState } from 'react';
import { cx } from './cx';
import ActionButton from './ActionButton';
import MonoLabel from './MonoLabel';
import StatusChip from './StatusChip';
import VoiceMark from './VoiceMark';
import { formatUserDateTime, FormatPrefs } from '../../../../lib/time';
import type { NotificationVoice } from '../../../../lib/notificationSpine';

/**
 * The three kinds of owed work. A task is not a message: `action` asks the reader for
 * something, `resolved` tells them somebody already did it, `fyi` asks nothing.
 */
export type OwedKind = 'action' | 'resolved' | 'fyi';

export type OwedDensity = 'house' | 'compact';

/**
 * `house` is the bell's: the mono kind line (Action · YOURS AND 2 OTHERS' · 4h) above the title, the detail under it, Remove
 * where the server allows it. `rail` is the needs-you rail's: NO kind line — tile · title · ONE mono meta line · the CTA
 * word — with what the kind line said folded into the meta, and never a Remove control. `tile` is the rail's words stacked
 * in a card: the category tile and the age over the title and the one meta line, the CTA word at the foot; no kind line,
 * never a Remove control.
 */
export type OwedVariant = 'house' | 'rail' | 'tile';

/** Who acted on a resolved row, and how long after the reader was told. */
interface OwedResolvedBy {
    name: string;
    /** "40 minutes after you were told" — the delay, in the caller's words. Omitted: "cleared it". */
    after?: string;
}

export type OwedTileTone = 'ok' | 'warn' | 'risk' | 'info' | 'accent' | 'mute';

/**
 * A 26px toned tile before the text carrying the glyph of the row's category. Decorative —
 * the header word and the title carry the meaning.
 */
export interface OwedTile {
    /** Font Awesome class fragment, e.g. `fa-kit-medical`. */
    icon: string;
    tone: OwedTileTone;
    /**
     * A count in place of the glyph ("5" deposits to confirm). The count is part of the row's text (read before the
     * title), so a counted tile is not decoration.
     */
    count?: number;
}

/**
 * The open control's WORD on the right of the row (`OPEN`, `TRIAGE`, `REVIEW`, `CONTINUE`,
 * `ACCEPT`). It is a label inside the row's own open button, never a second control; `hot`
 * fills it with the accent for the one row the reader should take first.
 */
export interface OwedCta {
    label: string;
    hot?: boolean;
    /** An arrow in place of the framed word; the word is still read out. */
    arrow?: boolean;
}

/** One row folded under a grouped notice, opening its own record. The grouped row lists them under itself once expanded. */
export interface OwedFold {
    key: string;
    title: ReactNode;
    at: string | number | Date;
    unread?: boolean;
    onOpen: () => void;
}

/** The props every kind shares. `kind` and its one companion field are in the union below. */
interface OwedRowSharedProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
    /** What is owed, in one line ("Holt's deposit of 2.4M aUEC is waiting on an approver"). */
    title: ReactNode;
    /** The mechanism under it ("Three people can clear this. Whoever does, it closes for all three."). */
    detail?: ReactNode;
    /** When the reader was told. The age on the right is derived from it, never sent separately. */
    at: string | number | Date;
    /** Opens the record behind the notice. Without it the row is not a control. */
    onOpen?: () => void;
    /**
     * Removes the NOTICE — never the record behind it. Ignored on an `action` row: the server
     * refuses to delete unresolved owed work, so the UI never offers it.
     */
    onDelete?: () => void;
    /** The remove button's text. Defaults to "Remove". */
    deleteLabel?: string;
    /** The clock, for tests. Omitted, the row reads `Date.now()` and re-reads it once a minute while mounted. */
    now?: number;
    /** Viewer's timezone / date-format preferences for the absolute time on the age. */
    prefs?: FormatPrefs;
    /** 56px row floor at house density, 44px compact — the Baseline floor, never lower. */
    density?: OwedDensity;
    /** The toned category tile before the text (canvas 2a). Omitted, the row renders as it always has. */
    tile?: OwedTile;
    /** The open control's word on the right. Rendered only with `onOpen` — a word for a control that is not there is a lie. */
    cta?: OwedCta;
    /** `house` (the bell, the default), `rail` (the needs-you rail: no kind line, one mono meta line, no Remove) or `tile` (the rail's words in a card). */
    variant?: OwedVariant;
    /**
     * Who is speaking, from the spine row: the kit VoiceMark (EAM · MYRSI · RELEASE). `house` draws it first on the kind
     * line; `rail` folds it into the start of its one meta line. Omitted: a module's own notice.
     */
    voice?: NotificationVoice;
    className?: string;
}

/**
 * The props are a union on `kind`, so each kind can carry only its own companion field.
 *
 * - `action` — `others`: how many OTHER people can clear it. 0 or omitted reads "YOURS"; null (not counted) says nothing of whose.
 * - `resolved` — `resolvedBy`: who acted. REQUIRED: "Resolved fades and names who acted" — a
 *   resolved row that names nobody is not a shape the type admits.
 * - `fyi` — `grouped`: how many rows were folded into this one at read time. Shown only above 1.
 *   Nothing personal is ever grouped, so an `fyi` row has no `others` and an `action` row no
 *   `grouped` — the type refuses both.
 */
export type OwedRowProps = OwedRowSharedProps & (
    | { kind: 'action'; others?: number | null }
    | { kind: 'resolved'; resolvedBy: OwedResolvedBy }
    | { kind: 'fyi'; grouped?: number; folded?: readonly OwedFold[] }
);

/**
 * The three companion fields flattened. The row reads its props through this widened view so that ALL
 * of them come off `rest` whatever the kind — a loosely typed spread must never land `others`,
 * `resolvedBy` or `grouped` on the DOM root. The union above is what a typed caller meets; in here
 * `resolvedBy` is guarded once more at runtime, because a resolved row that arrives naming nobody
 * cannot name whom it does not know — it renders no line, and never throws.
 */
type OwedVariantFields = {
    kind: OwedKind;
    others?: number | null;
    resolvedBy?: OwedResolvedBy;
    grouped?: number;
    folded?: readonly OwedFold[];
};

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
// Inset (-2px) like RowTable's ROW_FOCUS: an outset ring on a full-width row clips against the list.
const ROW_FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line';

/** Row geometry: the RowTable gutter (`px-[18px]`) so a notice lines up with a table above it. */
const ROW: Record<OwedDensity, string> = {
    house: 'min-h-14 px-[18px] py-[10px]',
    compact: 'min-h-11 px-[18px] py-[7px]',
};

/** The tile's fill, frame and glyph per tone (canvas 2a: a 10% wash, a 35% frame, the hue on the glyph). */
const TILE: Record<OwedTileTone, string> = {
    ok: 'bg-ok/10 border-ok/30 text-ok',
    warn: 'bg-warn/10 border-warn/30 text-warn',
    risk: 'bg-risk/10 border-risk/30 text-risk',
    info: 'bg-info/10 border-info/30 text-info',
    accent: 'bg-accent-soft border-accent-line text-accent',
    mute: 'bg-transparent border-line-strong text-mute',
};

/** The CTA word: a plain framed word, or the accent fill when the row is `hot`. */
const CTA_PLAIN = 'text-ink-2 border-line-strong bg-transparent';
const CTA_HOT = 'text-on-accent border-accent bg-accent';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const YEAR = 365 * DAY;
/** The badge's finest unit is the minute, so that is how often a mounted row re-reads the clock. */
const AGE_TICK_MS = MINUTE;

const toDate = (value: string | number | Date): Date | null => {
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * An unparseable `at` is "—" (no value), never "0m". A clock that reads ahead of `at`
 * (skew) is "<1m", not a negative.
 */
function shortAge(at: string | number | Date, now: number): string {
    const d = toDate(at);
    if (!d) return '·';
    const diff = now - d.getTime();
    if (diff < MINUTE) return '<1m';
    if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`;
    if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
    if (diff < YEAR) return `${Math.floor(diff / DAY)}d`;
    return `${Math.floor(diff / YEAR)}y`;
}

/**
 * The `action` header's second word: how many people can clear it, as a possessive so the
 * row reads "yours and 2 others'". Zero is "YOURS" — never "AND 0 OTHERS'".
 */
function ownershipWord(others: number | null | undefined): string | null {
    // Holders not counted are not "yours" alone; the header says nothing of whose.
    if (others === null) return null;
    const n = Math.max(0, Math.floor(others ?? 0));
    if (n === 0) return 'YOURS';
    if (n === 1) return "YOURS AND 1 OTHER'S";
    return `YOURS AND ${n.toLocaleString('en-GB')} OTHERS'`;
}

/**
 * The `rail` variant's fold of the kind line into the meta: an action's diffusion, a grouped
 * notice's count. An action nobody else can clear says nothing (the row is on the reader's
 * rail: it is theirs). Returns null when the kind line had nothing to fold.
 */
function foldedFact(kind: OwedKind, others: number | null | undefined, grouped: number | undefined): string | null {
    if (kind === 'action') {
        if (others === null) return null;
        const n = Math.max(0, Math.floor(others ?? 0));
        return n === 0 ? null : `${(n + 1).toLocaleString('en-GB')} people can do this · nobody has yet`;
    }
    if (kind === 'fyi' && grouped !== undefined && grouped > 1) return `Grouped · ${Math.floor(grouped).toLocaleString('en-GB')}`;
    return null;
}

/**
 * The one row the bell, the needs-you rail and the centre all render.
 *
 * Three kinds, one shape: a mono header (`Action · YOURS AND 2 OTHERS'` / `Resolved · NOT
 * DELETED` / `FYI · GROUPED · 4`) with the age on the right, the title, the detail, and for
 * a resolved row the line that names who acted. The rules it renders:
 *
 * - Resolved fades and names who acted. The fade (`opacity-(--sf-fade)`: .7 on dark, none on light, where
 *   the ink ladder has no headroom for it) is a STATE the centre sets by
 *   passing `kind: 'resolved'`, not a timer in here — the centre decides when the row goes.
 *   Naming who acted is the TYPE's job: `resolvedBy` is required on a resolved row.
 * - Unresolved survives. An `action` row never offers "Remove", whatever the caller passes.
 * - Notices are pointers. `onDelete` removes the notice; the record behind it is untouched,
 *   and that is the caller's first-delete explanation to give, not this row's.
 *
 * The row is a `<button type="button">` when `onOpen` is given and a plain block otherwise.
 * The remove control is a SIBLING of that button, never a child — nested interactive
 * elements are invalid HTML and unreachable to a screen reader — and its click stops
 * propagation so a list-level handler never mistakes it for an open. Enter and Space open
 * through one deterministic keydown path (the native activation is cancelled so a browser
 * never opens twice, and a held key does not repeat).
 *
 * It is re-read once a minute while mounted (the finest unit it prints), or pinned by `now`.
 * When the pin is removed the clock is re-read at once, not at the next minute.
 *
 * `tile` (a toned category glyph before the text) and `cta` (the open control's word on the
 * right; `OPEN`, `TRIAGE`, …, accent-filled when `hot`). Both are decoration on the ONE open
 * control: the CTA is a `<span>` inside the row's button, never a second button, and it is not
 * rendered at all without `onOpen`. Neither reaches the DOM root.
 *
 * Design 1a (the fold) added `variant="rail"`: the needs-you row is tile · title (13.5px
 * semibold) · ONE mono meta line · the CTA word, with NO kind line above the title. What the
 * kind line said is folded into the meta — the detail, then the diffusion fact ("18 people can
 * do this · nobody has yet") when the row has one and the detail does not already say it — and
 * the row never renders a Remove control (the rail is owed work; the bell is where a notice is
 * removed). A resolved row still names who acted — that line is not the kind line. The 1a row
 * carries no age: the title says the time in words where its source wrote it.
 */
export default function OwedRow(props: OwedRowProps) {
    const {
        kind,
        title,
        detail,
        at,
        others,
        resolvedBy,
        grouped,
        folded,
        onOpen,
        onDelete,
        deleteLabel = 'Remove',
        now,
        prefs,
        density = 'house',
        tile,
        cta,
        variant = 'house',
        voice,
        className = '',
        ...rest
    }: OwedRowSharedProps & OwedVariantFields = props;
    // The tile draws the rail's words (no kind line, one meta line, no Remove) in a card.
    const stacked = variant === 'tile';
    const rail = variant === 'rail' || stacked;
    // The clock lives in state (a render must not call Date.now()) and ticks once a minute so a
    // row that stays mounted keeps telling the truth. A supplied `now` pins it and stops the tick.
    const [clock, setClock] = useState(() => Date.now());
    const nowMs = now ?? clock;
    useEffect(() => {
        if (now !== undefined) return undefined;
        const read = () => setClock(Date.now());
        // The first read is deferred a tick (never synchronous in the effect body): a row whose
        // `now` pin is removed after mount would otherwise show the mount-time clock until the
        // minute interval fires.
        const first = window.setTimeout(read, 0);
        const interval = window.setInterval(read, AGE_TICK_MS);
        return () => {
            window.clearTimeout(first);
            window.clearInterval(interval);
        };
    }, [now]);
    const atDate = toDate(at);
    const iso = atDate?.toISOString();
    const age = shortAge(at, nowMs);
    const resolved = kind === 'resolved';
    // The server refuses to delete unresolved owed work; the UI does not offer what it will refuse.
    // The rail variant never offers it at all: the bell is where a notice is removed.
    const canDelete = !rail && kind !== 'action' && onDelete !== undefined;
    // A grouped notice expands to the rows folded under it, each opening its own record (house variant only).
    const folds = !rail && kind === 'fyi' && folded !== undefined && folded.length > 0 ? folded : null;
    const [expanded, setExpanded] = useState(false);
    const foldId = useId();

    const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        // One path for both keys: browsers fire Space on keyup and Enter on keydown (jsdom
        // fires neither). preventDefault cancels the native activation so a real browser
        // never opens the record twice, and a held Space never scrolls the list.
        e.preventDefault();
        if (e.repeat) return;
        onOpen?.();
    }, [onOpen]);

    const onRemove = useCallback((e: React.MouseEvent) => {
        // The remove button sits beside the open button, so this never reaches `onOpen`;
        // it stops here so a handler on the row's container does not read it as an open.
        e.stopPropagation();
        onDelete?.();
    }, [onDelete]);

    const header = (
        <div className="flex items-center gap-2">
            {voice !== undefined && <VoiceMark voice={voice} />}
            {kind === 'action' && (
                <>
                    <StatusChip word="Action" size="sm" />
                    {ownershipWord(others) !== null && <MonoLabel size="xs" tone="mute" data-testid="owed-ownership">{ownershipWord(others)}</MonoLabel>}
                </>
            )}
            {kind === 'resolved' && (
                <>
                    <StatusChip word="Resolved" size="sm" />
                    <MonoLabel size="xs" tone="faint">NOT DELETED</MonoLabel>
                </>
            )}
            {kind === 'fyi' && (
                <>
                    <StatusChip word="FYI" size="sm" />
                    {grouped !== undefined && grouped > 1 && (
                        <MonoLabel size="xs" tone="faint">{`GROUPED · ${Math.floor(grouped).toLocaleString('en-GB')}`}</MonoLabel>
                    )}
                </>
            )}
            <time
                dateTime={iso}
                title={iso ? formatUserDateTime(iso, prefs) : undefined}
                className="ml-auto flex-none font-mono font-medium text-[10px] tracking-[0.06em] text-faint tabular-nums whitespace-nowrap"
            >
                {age}
            </time>
        </div>
    );

    // The rail's ONE mono meta line: the detail, then the folded kind-line fact — unless the
    // detail already says it (useActionRequired writes the diffusion line INTO the detail).
    const fact = rail ? foldedFact(kind, others, grouped) : null;
    const detailSaysIt = fact !== null && typeof detail === 'string' && detail.toLowerCase().includes(fact.toLowerCase());
    const railDetail: ReactNode = detail != null && detail !== '' ? detail : null;
    const railFact = fact !== null && !detailSaysIt ? fact : null;

    const text = rail ? (
        <>
            <div className={cx('text-[13.5px] font-semibold leading-[1.35]', resolved ? 'text-ink-2' : 'text-ink')}>{title}</div>
            {(railDetail !== null || railFact !== null || voice !== undefined) && (
                <div data-owed-meta="" className="font-mono text-[11px] leading-[1.4] text-mute">
                    {voice !== undefined && <VoiceMark voice={voice} className="mr-1.5 align-[1px]" />}
                    {railDetail}
                    {railDetail !== null && railFact !== null && ' · '}
                    {railFact}
                </div>
            )}
            {resolved && resolvedBy !== undefined && (
                <div className="text-[12px] leading-[1.4] text-ok">{`${resolvedBy.name} ${resolvedBy.after ?? 'cleared it'}`}</div>
            )}
        </>
    ) : (
        <>
            {header}
            <div className={cx('text-[13px] leading-[1.35]', resolved ? 'text-ink-2' : 'text-ink')}>{title}</div>
            {detail != null && <div className="text-[12px] leading-[1.4] text-mute">{detail}</div>}
            {resolved && resolvedBy !== undefined && (
                <div className="text-[12px] leading-[1.4] text-ok">{`${resolvedBy.name} ${resolvedBy.after ?? 'cleared it'}`}</div>
            )}
        </>
    );

    // The CTA is a word on the open control, so it exists only where the control does.
    const ctaWord = onOpen !== undefined ? cta : undefined;
    // Without a tile or a CTA the row is the column it always was; with either it becomes a
    // row of tile · column · word, and the column keeps its shape inside it.
    const ctaMark = ctaWord !== undefined && !ctaWord.arrow && (
        <span
            data-cta={ctaWord.hot ? 'hot' : 'plain'}
            className={cx(
                'inline-flex items-center flex-none font-mono font-bold uppercase text-[10px] tracking-[0.12em] leading-none whitespace-nowrap rounded-[7px] border px-[13px] py-[10px]',
                ctaWord.hot ? CTA_HOT : CTA_PLAIN,
            )}
        >
            {ctaWord.label}
        </span>
    );
    const body = stacked ? (
        <span className="flex h-full flex-col gap-3 min-w-0">
            <span className="flex items-center gap-2.5">
                {tile !== undefined && (
                    <span
                        aria-hidden="true"
                        data-tile-tone={tile.tone}
                        className={cx('inline-flex items-center justify-center size-[26px] flex-none rounded-[7px] border', TILE[tile.tone])}
                    >
                        <i className={cx('fa-solid text-[11px]', tile.icon)} />
                    </span>
                )}
                <time
                    dateTime={iso}
                    title={iso ? formatUserDateTime(iso, prefs) : undefined}
                    className="ml-auto flex-none font-mono font-medium text-[10px] tracking-[0.06em] text-faint tabular-nums whitespace-nowrap"
                >
                    {age}
                </time>
            </span>
            <span className="flex flex-col gap-[3px] min-w-0">{text}</span>
            {ctaMark && <span className="mt-auto flex pt-1">{ctaMark}</span>}
        </span>
    ) : tile === undefined && ctaWord === undefined ? text : (
        <span className="flex items-center gap-3.5 min-w-0">
            {tile !== undefined && tile.count !== undefined && (
                <span
                    data-tile-tone={tile.tone}
                    data-tile-count={tile.count}
                    className={cx('inline-flex items-center justify-center min-w-[34px] h-[34px] px-1.5 flex-none rounded-[8px] border font-mono font-bold text-[18px] tabular-nums leading-none', TILE[tile.tone])}
                >
                    {tile.count.toLocaleString('en-GB')}
                </span>
            )}
            {tile !== undefined && tile.count === undefined && (
                <span
                    aria-hidden="true"
                    data-tile-tone={tile.tone}
                    className={cx('inline-flex items-center justify-center size-[26px] flex-none rounded-[7px] border', TILE[tile.tone])}
                >
                    <i className={cx('fa-solid text-[11px]', tile.icon)} />
                </span>
            )}
            <span className="flex flex-col gap-[3px] min-w-0 flex-1">{text}</span>
            {ctaWord !== undefined && ctaWord.arrow && (
                <span data-cta={ctaWord.hot ? 'hot' : 'plain'} className={cx('flex-none inline-flex size-7 items-center justify-center rounded-full transition-transform duration-150 group-hover:translate-x-0.5', ctaWord.hot ? 'text-accent' : 'text-faint')}>
                    <i className="fa-solid fa-arrow-right text-[11px]" aria-hidden="true" />
                    <span className="sr-only">{ctaWord.label}</span>
                </span>
            )}
            {ctaMark}
        </span>
    );

    const content = 'flex flex-col gap-[3px] min-w-0 flex-1';

    return (
        <div
            data-owed-variant={stacked ? 'tile' : rail ? 'rail' : undefined}
            className={cx(
                stacked ? 'flex h-full rounded-xl border border-line bg-panel p-4' : 'flex items-start gap-3 border-b border-line-2',
                folds !== null && 'flex-wrap',
                !stacked && ROW[density],
                resolved && 'opacity-(--sf-fade)',
                className,
            )}
            {...rest}
        >
            {onOpen !== undefined ? (
                <button
                    type="button"
                    onClick={onOpen}
                    onKeyDown={onKeyDown}
                    className={cx(
                        content,
                        'group text-left w-full rounded-md -m-1 p-1 cursor-pointer transition-[background-color] duration-150 hover:bg-ghost',
                        stacked && 'h-full',
                        ROW_FOCUS,
                    )}
                >
                    {body}
                </button>
            ) : (
                <div className={content}>{body}</div>
            )}
            {folds !== null && (
                <ActionButton
                    variant="link"
                    size="sm"
                    aria-expanded={expanded}
                    aria-controls={expanded ? foldId : undefined}
                    aria-label={`${expanded ? 'Collapse' : 'Expand'} the ${(folds.length + 1).toLocaleString('en-GB')} grouped notices`}
                    onClick={() => setExpanded((v) => !v)}
                    className="flex-none self-center"
                    data-fold-toggle=""
                >
                    {expanded ? 'Collapse' : 'Expand'}
                </ActionButton>
            )}
            {canDelete && (
                <ActionButton variant="link" size="sm" onClick={onRemove} className="flex-none self-center">
                    {deleteLabel}
                </ActionButton>
            )}
            {folds !== null && expanded && (
                <ul id={foldId} aria-label="Grouped with this notice" className="basis-full -mt-1 mb-1 ml-3 border-l border-line-2 pl-3" data-folded="">
                    {folds.map((r) => (
                        <li key={r.key}>
                            <button
                                type="button"
                                onClick={r.onOpen}
                                className={cx('flex w-full min-h-11 items-center gap-3 rounded-md px-1 text-left transition-[background-color] duration-150 hover:bg-ghost', ROW_FOCUS)}
                            >
                                <span className={cx('min-w-0 flex-1 truncate text-[12.5px] leading-[1.35]', r.unread ? 'font-medium text-ink' : 'text-ink-2')}>
                                    {r.title}
                                    {r.unread && <span className="sr-only">, unread</span>}
                                </span>
                                <time
                                    dateTime={toDate(r.at)?.toISOString()}
                                    className="flex-none font-mono font-medium text-[10px] tracking-[0.06em] text-faint tabular-nums whitespace-nowrap"
                                >
                                    {shortAge(r.at, nowMs)}
                                </time>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
