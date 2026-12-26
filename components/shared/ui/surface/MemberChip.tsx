import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DutyShiftWire, MemberChipData, User } from '../../../../types';
import type { WithheldInfo } from './Withheld';
import { cx } from './cx';
import StatusChip from './StatusChip';
import RankInsignia from './RankInsignia';
import { LEASE_TICK_MS } from './Lease';
import { useMemberChipRoster } from './memberChipRoster';
import { useMemberChipGuest } from './memberChipGuests';
import { guestLabelText, type GuestLabel } from '../../../../lib/guestLabel';
import { awayUntilWords, awayWords, formerMemberWords, toChipData, tenureWords } from '../../../../lib/memberChip';
import { wireShiftState } from '../../../../lib/duty';
import { dutyLineOf } from '../../../../lib/dutyLine';
import { formatUserTime, type FormatPrefs } from '../../../../lib/time';
import { viewIntent } from '../../../../lib/screenPreload';
import { useChipLinks } from './chipLinks';
import { nameMark } from '../../../../lib/capture/marks';

/**
 * The member chip, the one rendering of a person.
 *
 * Three densities: inline 18 px (a name in prose, a table cell, a log line), row 26 px (a roster or
 * seat list: the name over "rank · unit"), card 40 px (the name, callsign, "rank · unit · tenure" and
 * the duty line). The card is also the PEEK an inline or row chip shows on hover and on keyboard
 * focus, on a pointer that can hover only; a tap or a click always navigates, so touch never depends
 * on hover.
 *
 * What it may show is `MemberChipData` (lib/memberChip.ts `toChipData`, a literal allowlist) plus the
 * duty pip read from the shift board. Never reputation, a rating, clearance, conduct, a ban marker,
 * the derived role tier, a timezone or presence: the chip is handed none of them.
 *
 * It is a link only when the viewer can open the member's record (`canOpenView('member-record')`, which the
 * shell answers once for every chip: `ChipLinksContext`, chipLinks.ts) AND the id is a member on the roster this
 * viewer holds. Everything else (a Client, a departed member, somebody from an allied org, an id the roster does
 * not carry, a chip with no shell around it) is plain text. The chip never resolves an unknown id: there is no
 * by-id fetch here.
 *
 * A person the viewer may not see is the kit's Withheld (hatched, with the reason), never blurred.
 *
 * A deleted account is a STATE of the chip, never a renderer of its own: "Former member 4821", the org's stable number for
 * them, in the muted ink with a plain glyph for a face. It is never a link and never peeks (there is no record to open),
 * carries no duty pip, no away line, no rank, unit or callsign, and never the old name even when the source row still
 * carries one. The caller's second line stays ("Flight lead · 147 operations").
 */
export type MemberChipDensity = 'inline' | 'row' | 'card';

export interface MemberChipProps {
    /** Resolve through the roster (memberById): one truth, already projected by the server. */
    userId?: number;
    /** Or render what the source row carried (a departed or foreign person renders as text, no link). */
    person?: MemberChipData | null;
    density: MemberChipDensity;
    /** The row's second line when the screen sorts by something else. Default "rank · unit"; null draws none. */
    meta?: React.ReactNode;
    /** The duty pip's shift. Default: the board's shift for the id; null suppresses the pip. */
    shift?: DutyShiftWire | null;
    /** The caller's shared clock (LEASE_TICK), for the pip and the tenure words. */
    now?: number;
    /** A role mark as a WORD ("Lead"), never colour alone. */
    mark?: string;
    /** 'record' (default) links when openable; 'none' inside rows whose click already does something. */
    link?: 'record' | 'none';
    /** The hover / focus peek (pointer:fine only). Default on for a linked inline or row chip. */
    peek?: boolean;
    /** A person the viewer may not see: a same-size hatched placeholder with the reason. */
    withheld?: WithheldInfo;
    /** The deleted account's stable number in this org ("Former member 4821"). Set: the chip's former state. */
    former?: number | null;
    /**
     * The away line ("Away until 3 Nov") on a row and the card. false leaves it to a screen that states it in its own
     * column (the roster's Status column); the peek always carries it.
     */
    away?: boolean;
    /**
     * A member of another org as their label ("Sparrow · CV", lib/guestLabel.ts), marked Guest: never a link or a peek (no
     * record of ours to open), no pip, no away line, nothing read from the roster. A screen that holds guests hands them
     * to every chip under it through `MemberChipGuestsContext`; this prop names one directly.
     */
    guest?: GuestLabel | null;
    /** Layout only (width, flex); the chip's own look is not the caller's. */
    className?: string;
}

// ---------------------------------------------------------------------------------------------
// The clock. One interval for every chip on the page (the kit's lease tick), started by the first
// chip that needs it and stopped with the last. A caller that already ticks passes `now`.
// ---------------------------------------------------------------------------------------------

let clockNow = Date.now();
let clockTimer: ReturnType<typeof setInterval> | null = null;
const clockListeners = new Set<() => void>();

function subscribeClock(listener: () => void): () => void {
    clockListeners.add(listener);
    if (clockTimer === null) {
        clockNow = Date.now();
        clockTimer = setInterval(() => {
            clockNow = Date.now();
            clockListeners.forEach((l) => l());
        }, LEASE_TICK_MS);
    }
    return () => {
        clockListeners.delete(listener);
        if (clockListeners.size === 0 && clockTimer !== null) {
            clearInterval(clockTimer);
            clockTimer = null;
        }
    };
}

const readClock = (): number => clockNow;
/** A chip handed its own `now` never needs the clock, so it never starts it (the landing's demo chips are handed the demos' fixed day, so they start no clock of their own). */
const noClock = (): (() => void) => () => {};

function useChipClock(now: number | undefined): number {
    const fixed = typeof now === 'number' && Number.isFinite(now) ? now : null;
    const shared = useSyncExternalStore(fixed === null ? subscribeClock : noClock, readClock, readClock);
    return fixed ?? shared;
}

// ---------------------------------------------------------------------------------------------
// The avatar
// ---------------------------------------------------------------------------------------------

const initialsOf = (name: string): string =>
    name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w.charAt(0)).join('').toUpperCase() || '?';

/** The pip's state: the words are the registry's. Off, and mode off, draw nothing. */
type PipState = 'available' | 'tasked' | 'lapsed';

const PIP_WORD: Record<PipState, string> = { available: 'Available', tasked: 'Tasked', lapsed: 'Lapsed' };

// Only Available breathes; Lapsed is hatched, not a hue (1Q).
const PIP_SKIN: Record<PipState, string> = {
    available: 'bg-ok motion-safe:animate-pulse-live',
    tasked: 'bg-warn',
    lapsed: 'bg-panel sf-hatch border border-mute',
};

export interface MemberAvatarProps {
    person: Pick<MemberChipData, 'name' | 'avatarUrl'>;
    /** Pixels. The chip's densities are 18 / 26 / 40. */
    size: number;
    /** The duty pip (row and card sizes only): available, tasked or lapsed. Null or absent draws none. */
    shift?: DutyShiftWire | null;
    now?: number;
    /** Names the avatar for assistive tech when no name is printed beside it (a stack). */
    label?: string;
    className?: string;
    /** 'portrait' is the service record's focal picture: a rounded square instead of the chip's circle. */
    shape?: 'round' | 'portrait';
}

/**
 * The chip's avatar on its own: the picture, or the initials on the well when there is none (or it
 * fails to load), with the duty pip on its corner. For a place that shows faces without names (a
 * crew stack); anywhere a name is printed, use the chip.
 */
export function MemberAvatar({ person, size, shift, now, label, className = '', shape = 'round' }: MemberAvatarProps) {
    const radius = shape === 'portrait' ? 'rounded-[22%]' : 'rounded-full';
    const clock = useChipClock(now);
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const url = typeof person.avatarUrl === 'string' && person.avatarUrl !== '' && person.avatarUrl !== failedUrl ? person.avatarUrl : null;
    const pip: PipState | null = shift && size >= 24 ? wireShiftState(shift, clock) : null;
    const pipPx = size >= 36 ? 10 : 8;
    const labelled = typeof label === 'string' && label !== '';
    return (
        <span
            className={cx('relative inline-flex shrink-0', radius, className)}
            style={{ width: size, height: size }}
            {...(labelled ? { role: 'img', 'aria-label': label } : {})}
        >
            {url ? (
                <img
                    src={url}
                    alt=""
                    onError={() => setFailedUrl(url)}
                    className={cx('size-full bg-well object-cover', radius)}
                    loading="lazy"
                />
            ) : (
                <span
                    aria-hidden="true"
                    className={cx('flex size-full items-center justify-center bg-well font-semibold leading-none text-mute', radius)}
                    style={{ fontSize: Math.max(8, Math.round(size * 0.36)) }}
                >
                    {initialsOf(person.name)}
                </span>
            )}
            {pip && (
                <span
                    data-pip={PIP_WORD[pip]}
                    className={cx('absolute -bottom-px -right-px rounded-full ring-2 ring-panel', PIP_SKIN[pip])}
                    style={{ width: pipPx, height: pipPx }}
                >
                    <span className="sr-only">{PIP_WORD[pip]}</span>
                </span>
            )}
        </span>
    );
}

// ---------------------------------------------------------------------------------------------
// The body, shared by every density and by the peek
// ---------------------------------------------------------------------------------------------

const AVATAR_PX: Record<MemberChipDensity, number> = { inline: 18, row: 26, card: 40 };

const NAME: Record<MemberChipDensity, string> = {
    inline: 'text-[12.5px] font-medium',
    row: 'text-[13px] font-semibold',
    card: 'text-[15px] font-semibold',
};

const joinDot = (parts: ReadonlyArray<string | null | undefined>): string =>
    parts.filter((p): p is string => typeof p === 'string' && p !== '').join(' · ');

/**
 * "Available · Escort · ends 21:40": the duty line, the role and the end time from the shift. No channel. The word is Duty's
 * (`dutyLineOf`): "Crewed · Rescue 1 · ends 21:40" from the board's elements, and "Rostered · Escort · until 23:00" for the
 * viewer's own running watch, each only where the provider passes it.
 */
function DutyLine({ shift, now, prefs }: { shift: DutyShiftWire; now: number; prefs: FormatPrefs }) {
    const roster = useMemberChipRoster();
    const line = dutyLineOf(shift, now, { callsign: roster.crewOf?.(shift.id) ?? null, watch: roster.watchOf?.(shift.userId) ?? null });
    const rest = line.word === 'Lapsed'
        ? `ended ${formatUserTime(line.at, prefs)}`
        : line.word === 'Tasked'
            ? joinDot([line.callsign, shift.capability])
            : joinDot([line.callsign, shift.capability, `${line.word === 'Rostered' ? 'until' : 'ends'} ${formatUserTime(line.at, prefs)}`]);
    return (
        <span className="flex min-w-0 items-center gap-2" data-duty-line={line.word}>
            <StatusChip word={line.word} dot size="sm" />
            {rest !== '' && <span className="truncate font-mono text-[10.5px] text-ink-2">{rest}</span>}
        </span>
    );
}

interface BodyProps {
    person: MemberChipData;
    density: MemberChipDensity;
    meta: React.ReactNode | undefined;
    shift: DutyShiftWire | null;
    now: number;
    mark?: string;
    prefs: FormatPrefs;
    /** The name reads as a link (underline on hover). */
    linked: boolean;
    /** Draw the away line (row and card). */
    away: boolean;
    /** The former member's state: the muted name and a plain glyph for a face. */
    former?: boolean;
    /** A guest of another org: the label is the name, the initials are the handle's, and the Guest mark follows. */
    guest?: GuestLabel | null;
}

/** The word every guest carries wherever they appear. */
export const GUEST_MARK = 'Guest';

/** A former member has no face: a plain glyph on the well, the avatar's size. */
function FormerAvatar({ size }: { size: number }) {
    return (
        <span aria-hidden="true" data-former-avatar="" className="flex shrink-0 items-center justify-center rounded-full bg-well text-faint" style={{ width: size, height: size }}>
            <i className="fa-solid fa-user" style={{ fontSize: Math.max(8, Math.round(size * 0.42)) }} />
        </span>
    );
}

/** The card's away line: the word, then the last day ("● AWAY  until 3 Nov"), in the duty line's shape. */
function AwayLine({ until }: { until: string }) {
    return (
        <span className="flex min-w-0 items-center gap-2" data-away="">
            <StatusChip word="Away" dot size="sm" />
            <span className="truncate font-mono text-[10.5px] text-ink-2">{until}</span>
        </span>
    );
}

function ChipBody({ person, density, meta, shift, now, mark, prefs, linked, away, former = false, guest = null }: BodyProps) {
    const avatar = (size: number, withShift: boolean) => (former
        ? <FormerAvatar size={size} />
        : guest
            ? <MemberAvatar person={{ name: guest.handle }} size={size} now={now} />
            // Always handed the chip's resolved clock, so the avatar never starts the shared one of its own:
            // a chip handed a fixed `now` (the landing's demo chips) leaves no interval behind.
            : <MemberAvatar person={person} size={size} now={now} {...(withShift ? { shift } : {})} />);
    const rankName = person.rank?.name ?? null;
    const callsign = density !== 'inline' && typeof person.callsign === 'string' && person.callsign !== '' ? person.callsign : null;
    const name = (
        <span
            data-chip-name=""
            className={cx(
                'min-w-0',
                // A card has the room for a second line: it is where a long name is read whole.
                density === 'card' ? 'whitespace-normal wrap-break-word' : 'truncate',
                'leading-tight',
                former ? 'text-ink-2' : 'text-ink',
                NAME[density],
                linked && 'decoration-line-strong underline-offset-2 group-hover/chip:underline',
            )}
        >
            {person.name}
        </span>
    );
    const markChip = typeof mark === 'string' && mark !== '' ? (
        <span className="shrink-0 rounded-[4px] border border-line px-1 py-px font-mono text-[9.5px] font-medium uppercase leading-none tracking-[0.08em] text-ink-2">
            {mark}
        </span>
    ) : null;
    const callsignChip = callsign ? (
        <span className="min-w-0 max-w-[12ch] shrink truncate rounded-[4px] bg-accent-soft px-1 py-px font-mono text-[10px] leading-none text-accent">
            {callsign}
        </span>
    ) : null;
    const guestChip = guest ? (
        <span data-guest-mark="" className="shrink-0 rounded-[4px] border border-line-strong px-1 py-px font-mono text-[9.5px] font-medium uppercase leading-none tracking-[0.08em] text-ink-2">
            {GUEST_MARK}
        </span>
    ) : null;

    if (density === 'inline') {
        return (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle">
                {avatar(AVATAR_PX.inline, false)}
                {name}
                {guestChip}
                {markChip}
            </span>
        );
    }

    const defaultMeta = density === 'card'
        ? joinDot([rankName, person.unit?.name, tenureWords(person.tenureSince, now)])
        : joinDot([rankName, person.unit?.name]);
    const metaLine = meta === undefined ? (defaultMeta !== '' ? defaultMeta : null) : meta;

    if (density === 'row') {
        // The away line leads the second line ("Away until 3 Nov · CPO · Salvage"); a caller's own line follows it.
        const awayLine = away ? awayWords(person.awayUntil, now) : null;
        const hasMeta = metaLine !== null && metaLine !== '';
        const second = awayLine !== null ? (
            <span className="flex min-w-0 items-center gap-1.5 font-mono text-[10.5px] leading-tight">
                <span className="shrink-0 text-ink-2" data-away="">{awayLine}</span>
                {hasMeta && typeof metaLine === 'string' && <span className="truncate text-mute">{`· ${metaLine}`}</span>}
                {hasMeta && typeof metaLine !== 'string' && <span className="min-w-0 truncate text-mute">{metaLine}</span>}
            </span>
        ) : hasMeta ? <span className="truncate font-mono text-[10.5px] leading-tight text-mute">{metaLine}</span> : null;
        return (
            <span className="flex min-w-0 items-center gap-2.5">
                {avatar(AVATAR_PX.row, true)}
                {/* Beside both lines, under the face's height: it never makes a taller row, and the pull at its sides leaves the
                    name the width it has with the small image it once had. */}
                <RankInsignia src={person.rank?.iconUrl} size="sm" className="-mx-2 px-0.5" />
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5">
                        {name}
                        {callsignChip}
                        {guestChip}
                        {markChip}
                    </span>
                    {second}
                </span>
            </span>
        );
    }

    const awayUntil = away ? awayUntilWords(person.awayUntil, now) : null;
    return (
        <span className="flex min-w-0 items-start gap-3">
            {avatar(AVATAR_PX.card, true)}
            <span className="flex min-w-0 flex-col gap-1">
                <span className="flex min-w-0 items-center gap-2">
                    {/* On the name's line, so the facts under it keep the card's whole width. */}
                    <RankInsignia src={person.rank?.iconUrl} size="md" align="start" className="-mr-1" />
                    {name}
                    {callsignChip}
                    {guestChip}
                    {markChip}
                </span>
                {metaLine !== null && metaLine !== '' && (
                    <span className="truncate font-mono text-[10.5px] leading-tight text-mute">{metaLine}</span>
                )}
                {awayUntil !== null && <AwayLine until={awayUntil} />}
                {shift && <DutyLine shift={shift} now={now} prefs={prefs} />}
            </span>
        </span>
    );
}

// ---------------------------------------------------------------------------------------------
// The withheld person
// ---------------------------------------------------------------------------------------------

/**
 * Same size as the chip it stands in for, hatched, with the reason in words. Reads `info.reason` by
 * key and nothing else, so a field that reaches the client by mistake still does not render.
 */
function WithheldChip({ density, info, className }: { density: MemberChipDensity; info: WithheldInfo; className?: string }) {
    const px = AVATAR_PX[density];
    const hatch = (
        <span aria-hidden="true" className="shrink-0 rounded-full border border-line bg-panel sf-hatch" style={{ width: px, height: px }} />
    );
    const word = <span className="font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-ink-2">Withheld</span>;
    if (density === 'inline') {
        return (
            <span data-member-chip={density} data-withheld="" className={cx('inline-flex min-w-0 items-center gap-1.5 align-middle', className)}>
                {hatch}
                {word}
                <span className="sr-only">{info.reason}</span>
            </span>
        );
    }
    return (
        <span data-member-chip={density} data-withheld="" className={cx('flex min-w-0 items-center gap-2.5', className)}>
            {hatch}
            <span className="flex min-w-0 flex-col gap-0.5">
                {word}
                <span className="truncate text-[12px] text-mute">{info.reason}</span>
            </span>
        </span>
    );
}

// ---------------------------------------------------------------------------------------------
// The peek (hover + keyboard focus). Built on the same native Popover API the kit's Popover uses,
// but it does not take focus and is not opened by a click: the click is the link's. A pointer
// that cannot hover never opens it (WCAG 1.4.13: it stays while hovered, and Escape dismisses it).
// ---------------------------------------------------------------------------------------------

const PEEK_OPEN_DELAY_MS = 350;
const PEEK_CLOSE_DELAY_MS = 120;
const PEEK_GAP = 4;
const PEEK_EDGE = 8;

const supportsPopover = (): boolean =>
    typeof HTMLElement !== 'undefined' && Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover');

/** A mouse or a trackpad: the only pointer a hover peek is for. */
const canHover = (): boolean =>
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

/** The record's address (lib/addressable.ts, kind `member`). */
const recordHref = (id: number): string => `?view=member-record&member=${id}`;

interface LinkedChipProps {
    user: User;
    person: MemberChipData;
    density: MemberChipDensity;
    meta: React.ReactNode | undefined;
    shift: DutyShiftWire | null;
    now: number;
    mark?: string;
    prefs: FormatPrefs;
    peek: boolean;
    away: boolean;
    className?: string;
    /** MemberPeek: the face (or the words) the link and the peek hang on, drawn in place of the chip's body. */
    face?: React.ReactNode;
    /** MemberPeek: a native tooltip, kept only where the record cannot be opened (the peek says the name otherwise). */
    faceTitle?: string;
}

function LinkedChip({ user, person, density, meta, shift, now, mark, prefs, peek, away, className, face, faceTitle }: LinkedChipProps) {
    // The shell's answer (chipLinks.ts); no shell around the chip, no link (what link="none" draws).
    const links = useChipLinks();
    const canOpen = links !== null && links.memberRecord;

    const peekId = useId();
    const [open, setOpen] = useState(false);
    const [native] = useState(supportsPopover);
    const wrapRef = useRef<HTMLSpanElement | null>(null);
    const panelRef = useRef<HTMLSpanElement | null>(null);
    const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** The peek was opened by keyboard focus: it stays until focus leaves, whatever the pointer does. */
    const focusedRef = useRef(false);
    /** A press on the chip is under way: the focus it gives the link is the pointer's, not the keyboard's. */
    const pointerDownRef = useRef(false);

    const clearTimers = useCallback(() => {
        if (openTimerRef.current !== null) { clearTimeout(openTimerRef.current); openTimerRef.current = null; }
        if (closeTimerRef.current !== null) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
    }, []);
    const hide = useCallback(() => { clearTimers(); setOpen(false); }, [clearTimers]);
    useEffect(() => clearTimers, [clearTimers]);

    // The card never peeks: it IS the peek.
    const peeks = canOpen && peek && density !== 'card';

    // Escape dismisses a hover peek even while focus is elsewhere on the page.
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [open, hide]);

    // Top layer where the platform has it (no scroll container clips it), placed under the chip
    // and flipped above when there is no room; otherwise absolute, under the chip.
    useLayoutEffect(() => {
        const panel = panelRef.current;
        const anchor = wrapRef.current;
        if (!open || !native || !panel || !anchor) return;
        try { panel.showPopover(); } catch { /* already shown */ }
        const a = anchor.getBoundingClientRect();
        const p = panel.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        let top = a.bottom + PEEK_GAP;
        if (top + p.height > vh - PEEK_EDGE && a.top - PEEK_GAP - p.height >= PEEK_EDGE) top = a.top - PEEK_GAP - p.height;
        const left = Math.min(Math.max(a.left, PEEK_EDGE), Math.max(PEEK_EDGE, vw - PEEK_EDGE - p.width));
        panel.style.inset = 'auto';
        panel.style.top = `${Math.round(top)}px`;
        panel.style.left = `${Math.round(left)}px`;
        return () => { try { panel.hidePopover(); } catch { /* already hidden */ } };
    }, [open, native]);

    const isFace = face !== undefined;
    const body = isFace ? face : <ChipBody person={person} density={density} meta={meta} shift={shift} now={now} mark={mark} prefs={prefs} linked={canOpen} away={away} />;
    const layout = isFace ? 'inline-flex shrink-0 max-w-full' : density === 'inline' ? 'inline-flex max-w-full align-middle' : 'flex';

    // A roster member's face is a name block in the picture, as the chip is (its card, inside it, prints the name), so a
    // click on its link is kept in the report's clicks as [name], never as the link's words ("Open <name>'s record").
    if (!canOpen) {
        if (isFace) return <span data-member-face="" {...nameMark(person.id)} title={faceTitle} className={cx(layout, 'min-w-0', className)}>{face}</span>;
        return <span data-member-chip={density} {...nameMark(person.id)} className={cx(layout, 'min-w-0', className)}>{body}</span>;
    }
    const rootMarks = isFace ? { 'data-member-face': '', ...nameMark(person.id) } : { 'data-member-chip': density, ...nameMark(person.id) };

    const onClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        // A modified or middle click keeps the browser's own meaning (a new tab on the address).
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        hide();
        links.openMember(user);
    };

    const handlers = peeks ? {
        onMouseEnter: () => {
            if (!canHover()) return;
            if (closeTimerRef.current !== null) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
            if (!open && openTimerRef.current === null) {
                openTimerRef.current = setTimeout(() => { openTimerRef.current = null; setOpen(true); }, PEEK_OPEN_DELAY_MS);
            }
        },
        onMouseLeave: () => {
            if (openTimerRef.current !== null) { clearTimeout(openTimerRef.current); openTimerRef.current = null; }
            if (focusedRef.current) return;
            closeTimerRef.current = setTimeout(() => { closeTimerRef.current = null; setOpen(false); }, PEEK_CLOSE_DELAY_MS);
        },
        onMouseDown: () => { pointerDownRef.current = true; },
        onTouchStart: () => { pointerDownRef.current = true; },
        onFocus: () => {
            const fromPointer = pointerDownRef.current;
            pointerDownRef.current = false;
            if (fromPointer) return;
            focusedRef.current = true;
            clearTimers();
            setOpen(true);
        },
        onBlur: (e: React.FocusEvent<HTMLSpanElement>) => {
            const next = e.relatedTarget;
            if (next instanceof Node && e.currentTarget.contains(next)) return;
            focusedRef.current = false;
            pointerDownRef.current = false;
            hide();
        },
    } : {};

    return (
        <span ref={wrapRef} {...rootMarks} className={cx(layout, 'relative min-w-0', className)} {...handlers}>
            <a
                href={recordHref(person.id)}
                onClick={onClick}
                // A resting pointer, the focus or a press starts the record's code (never its data; the press starts that).
                {...viewIntent('member-record')}
                aria-label={`Open ${person.name}'s record`}
                aria-describedby={open ? peekId : undefined}
                className={cx(
                    'group/chip min-w-0 max-w-full rounded-[6px]',
                    density === 'inline' || isFace ? 'inline-flex' : 'flex',
                    isFace && 'decoration-line-strong underline-offset-2 hover:underline',
                    'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                )}
            >
                {body}
            </a>
            {open && (
                <span
                    ref={panelRef}
                    id={peekId}
                    role="tooltip"
                    data-member-peek=""
                    popover={native ? 'manual' : undefined}
                    className={cx(
                        'z-50 block w-72 max-w-[calc(100vw-32px)] rounded-[10px] border border-line-strong bg-panel p-3 text-ink shadow-lift animate-rise',
                        native ? 'fixed m-0' : 'absolute left-0 top-full mt-1',
                        // A face's words may sit in a mono, upper-case line (a log line's author): the card is never drawn in it.
                        isFace && 'whitespace-normal text-left font-sans font-normal normal-case leading-normal tracking-normal',
                    )}
                >
                    <ChipBody person={person} density="card" meta={undefined} shift={shift} now={now} prefs={prefs} linked={false} away />
                </span>
            )}
        </span>
    );
}

// ---------------------------------------------------------------------------------------------
// The chip
// ---------------------------------------------------------------------------------------------

const MemberChip: React.FC<MemberChipProps> = ({
    userId,
    person: personProp,
    density,
    meta,
    shift: shiftProp,
    now: nowProp,
    mark,
    link = 'record',
    peek = true,
    withheld,
    former,
    away = true,
    guest: guestProp,
    className,
}) => {
    const roster = useMemberChipRoster();
    const now = useChipClock(nowProp);
    const heldGuest = useMemberChipGuest(typeof userId === 'number' ? userId : personProp?.id);

    if (withheld) return <WithheldChip density={density} info={withheld} className={className} />;

    // A guest of another org. Only the label is drawn (never the source row's own name, avatar or id, and nothing of the
    // roster): no link, no peek, no pip, no away line. The caller's second line stays (the seat, the hull).
    const guest = guestProp ?? heldGuest;
    if (guest) {
        const label: MemberChipData = { id: 0, name: guestLabelText(guest) };
        return (
            <span data-member-chip={density} data-guest="" {...nameMark()} className={cx(density === 'inline' ? 'inline-flex max-w-full align-middle' : 'flex', 'min-w-0', className)}>
                <ChipBody person={label} density={density} meta={meta === undefined ? null : meta} shift={null} now={now} mark={mark} prefs={roster.prefs} linked={false} away={false} guest={guest} />
            </span>
        );
    };

    // A deleted account: the chip's former state. Nothing of the person is read (not the roster, not the row's own embed),
    // so an old name the source still carries never reaches the page; no link, no peek, no pip, no away line.
    const formerName = formerMemberWords(former);
    if (formerName !== null) {
        const ghost: MemberChipData = { id: typeof userId === 'number' ? userId : personProp?.id ?? 0, name: formerName };
        return (
            <span data-member-chip={density} data-former="" className={cx(density === 'inline' ? 'inline-flex max-w-full align-middle' : 'flex', 'min-w-0', className)}>
                <ChipBody person={ghost} density={density} meta={meta === undefined ? null : meta} shift={null} now={now} mark={mark} prefs={roster.prefs} linked={false} away={false} former />
            </span>
        );
    }

    const id = typeof userId === 'number' ? userId : personProp?.id;
    const known = typeof id === 'number' ? roster.byId.get(id) : undefined;
    // A roster member is drawn from the roster (one truth, already projected by the server); the
    // caller's embed stands in only for somebody the roster does not carry.
    const person = known ? toChipData(known) : (personProp ?? null);
    if (!person) {
        // An id the roster does not carry and nothing else to draw: the value glyph, never a fetch.
        return <span data-member-chip={density} className={cx('text-faint', className)}>·</span>;
    }

    const shift = shiftProp !== undefined
        ? shiftProp
        : roster.shiftsVisible ? roster.shiftFor(person.id) : null;

    if (link === 'record' && known) {
        return (
            <LinkedChip
                user={known}
                person={person}
                density={density}
                meta={meta}
                shift={shift}
                now={now}
                mark={mark}
                prefs={roster.prefs}
                peek={peek}
                away={away}
                className={className}
            />
        );
    }

    return (
        <span
            data-member-chip={density}
            {...nameMark(person.id)}
            className={cx(density === 'inline' ? 'inline-flex max-w-full align-middle' : 'flex', 'min-w-0', className)}
        >
            <ChipBody person={person} density={density} meta={meta} shift={shift} now={now} mark={mark} prefs={roster.prefs} linked={false} away={away} />
        </span>
    );
};

// ---------------------------------------------------------------------------------------------
// The peek on a face drawn alone
// ---------------------------------------------------------------------------------------------

export interface MemberPeekProps {
    /** The member the card is of, resolved through the roster alone (never a fetch). Anybody else is the face as drawn. */
    userId: number | null | undefined;
    /** The face (or the name in words a chip would not fit, a mono log line's author) the link and the peek hang on. */
    children: React.ReactNode;
    /** A native tooltip, kept only where the peek does not open (a viewer who cannot open records, somebody off the roster). */
    title?: string;
    /** The caller's shared clock (LEASE_TICK), for the card's duty line and tenure. */
    now?: number;
    /** Layout only (a stack's overlap, a flex share). */
    className?: string;
}

/**
 * The chip's own link and peek on a face drawn alone: a crew stack, a timeline's spine, a list's crew disc (hovering a
 * member's picture anywhere shows the card the roster shows). Never a second card: it is the linked chip's code with the
 * caller's face in place of the chip's body, on the same gate. A link to the record with the card on hover (a pointer that
 * can hover) and on keyboard focus only when the viewer can open the member record AND the id is a member on the roster; a
 * guest, a former member, a Client, an id the roster does not carry, or a viewer who may not open records gets the face
 * exactly as the caller drew it. A printed name beside a face is still the chip.
 */
export function MemberPeek({ userId, children, title, now: nowProp, className }: MemberPeekProps) {
    const roster = useMemberChipRoster();
    const now = useChipClock(nowProp);
    const id = typeof userId === 'number' ? userId : undefined;
    const guest = useMemberChipGuest(id);
    const known = id !== undefined && !guest ? roster.byId.get(id) : undefined;
    if (!known) {
        return <span data-member-face="" title={title} className={cx('inline-flex shrink-0 max-w-full min-w-0', className)}>{children}</span>;
    }
    const person = toChipData(known);
    const shift = roster.shiftsVisible ? roster.shiftFor(person.id) : null;
    return (
        <LinkedChip
            user={known}
            person={person}
            density="inline"
            meta={undefined}
            shift={shift}
            now={now}
            prefs={roster.prefs}
            peek
            away
            className={className}
            face={children}
            faceTitle={title}
        />
    );
}

export default MemberChip;
