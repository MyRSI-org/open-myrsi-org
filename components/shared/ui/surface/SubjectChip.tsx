import React, { ReactNode, use, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cx } from './cx';
import StandingMark, { type StandingKey } from './StandingMark';
import ConfidencePips, { type ConfidenceStep } from './ConfidencePips';
import { useChipLinks } from './chipLinks';
import { nameMark } from '../../../../lib/capture/marks';
import { STANDING_TEXT, confidenceWord, isSubjectId, markingPieces, standingHue, subjectChipName, subjectHref } from './intelMeasure';
import { SubjectChipGateContext, type SubjectChipGate } from './subjectChipGate';

/**
 * The subject chip, the one rendering of a subject on file: the twin of MemberChip.
 *
 * Three densities: inline (a handle in prose, a cell, a log line), row (a list: the handle over its classification and
 * facts), card (the handle, its kind and facts, the threat assessment and how sure the file is). An inline or row chip
 * PEEKS (1d) on hover and on keyboard focus, on a pointer that can hover only; a tap or a click always opens the file,
 * so touch never depends on hover. The peek is the card plus what the caller hands it (what you are meant to do, a few
 * facts, the two latest records) and its acts, with "Open the full file" always last.
 *
 * What it shows is what it is handed: the chip never fetches. The threat word and the confidence are the subject's: there is no prop
 * for a reader's own word, and a failed reading is the mark's "Not checked", never Unknown. It is a link only when the viewer can open
 * Intelligence (`canOpenView`, never a Client) AND read a file there (`intel:view`; a filer who may only file reads none), which the
 * shell answers once for every chip (`ChipLinksContext`, chipLinks.ts), and the subject has an id on file (a uuid; a handle is never
 * an address); anything else, and a chip with no shell or host gate around it, is plain text. A linked chip is named by what it says
 * (the handle, its threat word, and on a row its classification), so a screen reader hears the word a sighted reader sees. A
 * classification is never cut: it wraps at its own seams ("CONFIDENTIAL (NOFORN/SEC)" after a bracket or a slash).
 */
export type SubjectChipDensity = 'inline' | 'row' | 'card';
export type SubjectKind = 'person' | 'org';

export interface SubjectChipData {
    /** The subject's id on file (a uuid). Null: a handle not on file, drawn as text and never a link. */
    id: string | null;
    handle: string;
    kind: SubjectKind;
    /** The subject's threat word. Absent: not drawn; null: "Not checked". */
    standing?: StandingKey | null;
    /** How sure the file is. Absent: not drawn; 'none': nothing on file; null: "Not checked". */
    confidence?: ConfidenceStep | 'none' | null;
    /** The canonical classification string (lib/classificationString.ts), already built from what the reader clears. */
    classification?: string | null;
    /** One line of facts for the row and card ("Nine-Tails Collective · 11 records"). */
    meta?: string | null;
    /** The reader pins this subject (their own watchlist): the peek's line says so. Absent or false: not said. */
    watching?: boolean;
    /** Seen within the day at Hostile: the word's dot breathes (StandingMark's one pulse; ignored below Hostile). */
    live?: boolean;
}

export interface SubjectPeekFact {
    label: string;
    value: ReactNode;
    sub?: ReactNode;
    /**
     * The value's hue. 'standing': the fact is the verdict's reason ("5 hostile" under Hostile, "2 refused" under Caution),
     * so it wears the verdict's own hue, whatever that is, and never a second warm hue beside it.
     */
    tone?: 'risk' | 'warn' | 'ok' | 'info' | 'standing';
}

export interface SubjectPeekRecord {
    key: string;
    text: string;
    meta?: ReactNode;
    /** Font Awesome fragment for the record's kind (`fa-eye`). */
    icon?: string;
    /** Who it is from, as the reader's file names them (our member who filed it, else the feed's label). */
    by?: string | null;
    /** Still waiting for an officer: said in words, so a record that moves nothing yet never reads as accepted. */
    waiting?: boolean;
}

export interface SubjectPeek {
    /** The reader's classification marking ("SECRET (MED)"), drawn as the peek's band: what they read it at. */
    marking?: string | null;
    /** The line under the peek's verdict ("Confirmed · 4 reporters · fresh"). Absent: the confidence word, when handed one. */
    verdict?: ReactNode;
    /** What you are meant to do: an open advisory's instruction and its signature. */
    advisory?: { instruction: string; signed?: ReactNode; tone?: 'risk' | 'warn' | 'info' | 'caution' } | null;
    facts?: readonly SubjectPeekFact[];
    /** The latest records (two at most are drawn). */
    recent?: readonly SubjectPeekRecord[];
    /** "9 more in the file". */
    more?: string | null;
}

export interface SubjectPeekAction {
    key: string;
    label: string;
    /** Font Awesome fragment (`fa-eye`). */
    icon: string;
    onSelect: () => void;
}

export interface SubjectChipProps {
    subject: SubjectChipData;
    density: SubjectChipDensity;
    /** 'file' (default) links when openable; 'none' inside rows whose click already does something. */
    link?: 'file' | 'none';
    /** The peek's content beyond the card (true: the card alone). False: no peek. Inline and row only. */
    peek?: SubjectPeek | boolean;
    /** The peek's acts, drawn before "Open the full file" (Log a sighting, Watch): only those the caller may offer. */
    actions?: readonly SubjectPeekAction[];
    /** Opens the file; default: Intelligence on the subject's address. */
    onOpen?: (id: string) => void;
    /**
     * Told each time the peek opens: a caller that reads the peek on demand starts its read here and hands the result
     * back through `peek`. The chip itself never fetches.
     */
    onPeek?: () => void;
    /** Layout only (width, flex). */
    className?: string;
}

const KIND_WORD: Record<SubjectKind, string> = { person: 'Individual', org: 'Organisation' };
const KIND_ICON: Record<SubjectKind, string> = { person: 'fa-user', org: 'fa-building' };

const joinDot = (parts: ReadonlyArray<string | null | undefined>): string =>
    parts.filter((p): p is string => typeof p === 'string' && p !== '').join(' · ');

const TILE: Record<SubjectChipDensity, string> = { inline: 'size-[18px] rounded-[4px] text-[9px]', row: 'size-[26px] rounded-[6px] text-[11px]', card: 'size-10 rounded-[9px] text-[15px]' };
const HANDLE: Record<SubjectChipDensity, string> = {
    inline: 'text-[12.5px] font-medium',
    row: 'text-[13px] font-semibold',
    card: 'text-[16px] font-semibold',
};

function KindTile({ kind, density }: { kind: SubjectKind; density: SubjectChipDensity }) {
    return (
        <span aria-hidden="true" className={cx('inline-flex shrink-0 items-center justify-center border border-line bg-well text-mute', TILE[density])}>
            <i className={`fa-solid ${KIND_ICON[kind]}`} />
        </span>
    );
}

/** A classification (or a line holding one) that wraps at its seams and is never cut. */
function Marking({ text }: { text: string }) {
    // Keyed by where each piece starts in the text (stable for a given marking).
    // Each piece is kept whole ("NINE-TAILS" never breaks at its hyphen): a line breaks only between pieces.
    return <>{markingPieces(text).map((p) => <React.Fragment key={p.from}>{p.from > 0 && <wbr />}<span className="whitespace-nowrap">{p.text}</span></React.Fragment>)}</>;
}

function ClassificationChip({ text }: { text: string }) {
    return (
        <span data-subject-classification="" className="max-w-full rounded-[4px] border border-line px-1.5 py-px font-mono text-[9.5px] font-medium uppercase leading-[1.5] tracking-[0.08em] text-ink-2">
            <Marking text={text} />
        </span>
    );
}

function ChipBody({ subject, density, linked }: { subject: SubjectChipData; density: SubjectChipDensity; linked: boolean }) {
    const handle = (
        <span className={cx('min-w-0 font-mono leading-tight text-ink', density === 'card' ? 'break-words' : 'truncate', HANDLE[density], linked && 'decoration-line-strong underline-offset-2 group-hover/subject:underline')}>
            {subject.handle}
        </span>
    );
    if (density === 'inline') {
        return (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle">
                <KindTile kind={subject.kind} density="inline" />
                {handle}
                {subject.standing !== undefined && <StandingMark standing={subject.standing} size="sm" live={subject.live} />}
            </span>
        );
    }
    const line = density === 'row'
        ? joinDot([subject.classification, subject.meta])
        : joinDot([KIND_WORD[subject.kind], subject.meta]);
    // A row and a card take the chip's whole width, so the threat word sits at the right edge, level down a list (1a, 12a).
    if (density === 'row') {
        return (
            <span className="flex min-w-0 flex-1 items-center gap-2.5">
                <KindTile kind={subject.kind} density="row" />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    {handle}
                    {line !== '' && <span data-subject-line="" className="font-mono text-[10.5px] uppercase leading-tight tracking-[0.06em] text-mute"><Marking text={line} /></span>}
                </span>
                {subject.standing !== undefined && <StandingMark standing={subject.standing} size="sm" live={subject.live} className="ml-auto shrink-0" />}
            </span>
        );
    }
    return (
        <span className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-2">
            <KindTile kind={subject.kind} density="card" />
            <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                    {handle}
                    {subject.classification && <ClassificationChip text={subject.classification} />}
                </span>
                {line !== '' && <span data-subject-line="" className="font-mono text-[10.5px] uppercase leading-tight tracking-[0.06em] text-mute"><Marking text={line} /></span>}
            </span>
            {(subject.standing !== undefined || subject.confidence !== undefined) && (
                <span data-subject-standing="" className="ml-auto flex shrink-0 flex-col items-end gap-1.5">
                    {subject.standing !== undefined && <StandingMark standing={subject.standing} size="md" />}
                    {subject.confidence !== undefined && <ConfidencePips step={subject.confidence} size="sm" />}
                </span>
            )}
        </span>
    );
}

const FACT_TONE: Record<Exclude<NonNullable<SubjectPeekFact['tone']>, 'standing'>, string> = { risk: 'text-risk', warn: 'text-warn', ok: 'text-ok', info: 'text-info' };
/** A fact's value class: its own tone, the verdict's hue for the verdict's reason (ink when there is no verdict to follow). */
const factTone = (tone: SubjectPeekFact['tone'], standing: unknown): string => {
    if (tone === 'standing') {
        const hue = standingHue(standing);
        return hue === 'neutral' ? 'text-ink' : STANDING_TEXT[hue];
    }
    return tone ? FACT_TONE[tone] : 'text-ink';
};
const ADVISORY_TONE: Record<'risk' | 'warn' | 'info' | 'caution', string> = { risk: 'border-risk/40 bg-risk/10', warn: 'border-warn/40 bg-warn/10', info: 'border-info/40 bg-info/10', caution: 'border-caution/35 bg-caution/5' };
const ADVISORY_WORD: Record<'risk' | 'warn' | 'info' | 'caution', string> = { risk: 'text-risk', warn: 'text-warn', info: 'text-info', caution: 'text-caution' };

/** A record's line under its words: its kind and age (the caller's), who it is from, and "Waiting for an officer". */
function RecordMeta({ r }: { r: SubjectPeekRecord }) {
    const by = typeof r.by === 'string' && r.by.trim() !== '' ? r.by.trim() : null;
    if (r.meta == null && !by && !r.waiting) return null;
    return (
        <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-mute">
            {by && <span data-peek-record-by="" className="normal-case tracking-normal text-ink-2">{by}</span>}
            {by && r.meta != null && <span aria-hidden="true">·</span>}
            {r.meta != null && <span>{r.meta}</span>}
            {r.waiting && (
                <>
                    <span aria-hidden="true">·</span>
                    <span data-peek-record-waiting="" className="inline-flex items-center gap-1 text-warn">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />
                        Waiting for an officer
                    </span>
                </>
            )}
        </span>
    );
}

/**
 * The peek's content (1d): the subject with its verdict as the focal point (the large threat word and how sure the file
 * is), then what the caller handed it, then the last row: "Open the full file" leading it, the caller's acts beside it.
 */
function PeekBody({ subject, peek, actions, onOpenFile }: { subject: SubjectChipData; peek: SubjectPeek | null; actions: readonly SubjectPeekAction[]; onOpenFile: () => void }) {
    const recent = (peek?.recent ?? []).slice(0, 2);
    const facts = peek?.facts ?? [];
    const advisory = peek?.advisory ?? null;
    const aTone = advisory?.tone ?? 'risk';
    const verdict = peek?.verdict ?? (subject.confidence !== undefined ? confidenceWord(subject.confidence) : undefined);
    const line = joinDot([KIND_WORD[subject.kind], subject.watching ? 'On your watchlist' : null, subject.meta]);
    const marking = typeof peek?.marking === 'string' && peek.marking.trim() !== '' ? peek.marking : null;
    return (
        // A size container: the verdict sits at the right of the subject while the peek is wide enough (1d), and under it,
        // set left, in a narrow one (a phone), whatever the window's width.
        <span className="@container flex flex-col gap-3">
            {marking && (
                <span data-peek-marking="" className="-mx-3.5 -mt-3.5 flex min-w-0 items-center gap-2 rounded-t-[12px] border-b border-line-2 bg-ground-2 px-3.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em]">
                    <i aria-hidden="true" className="fa-solid fa-shield-halved text-[10px] text-dim" />
                    <span className="text-dim">Reading at</span>
                    <span className="min-w-0 truncate font-semibold text-ink"><Marking text={marking} /></span>
                </span>
            )}
            <span data-peek-head="" className="flex flex-col gap-2.5 @[22rem]:flex-row @[22rem]:items-start @[22rem]:justify-between @[22rem]:gap-4">
                <span className="flex min-w-0 flex-1 items-start gap-3">
                    <KindTile kind={subject.kind} density="card" />
                    <span className="flex min-w-0 flex-col items-start gap-1">
                        <span className="min-w-0 break-words font-mono text-[16px] font-semibold leading-tight text-ink">{subject.handle}</span>
                        {subject.classification && <ClassificationChip text={subject.classification} />}
                        {line !== '' && <span data-subject-line="" className="font-mono text-[10.5px] uppercase leading-snug tracking-[0.06em] text-mute"><Marking text={line} /></span>}
                    </span>
                </span>
                {subject.standing !== undefined && (
                    <StandingMark standing={subject.standing} size="lg" live={subject.live} detail={verdict} data-peek-verdict="" className="shrink-0 items-start @[22rem]:max-w-[40%] @[22rem]:items-end @[22rem]:text-right" />
                )}
            </span>
            {advisory && (
                <span data-peek-advisory="" className={cx('block rounded-[8px] border px-3 py-2.5', ADVISORY_TONE[aTone])}>
                    <span className={cx('block font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em]', ADVISORY_WORD[aTone])}>What to do</span>
                    <span className="mt-1 block text-dialog leading-snug text-ink">{advisory.instruction}</span>
                    {advisory.signed != null && <span className="mt-1 block font-mono text-[10px] uppercase tracking-[0.08em] text-mute">{advisory.signed}</span>}
                </span>
            )}
            {facts.length > 0 && (
                <span className="grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] gap-2">
                    {facts.map((f) => (
                        <span key={f.label} className="block min-w-0 rounded-[8px] border border-line bg-panel-2 px-2.5 py-2">
                            <span className="block truncate font-mono text-[9.5px] uppercase tracking-[0.1em] text-faint">{f.label}</span>
                            <span data-peek-fact-value="" className={cx('mt-0.5 block truncate font-mono text-[15px] font-semibold tabular-nums', factTone(f.tone, subject.standing))}>{f.value}</span>
                            {f.sub != null && <span className="block truncate font-mono text-[9.5px] uppercase tracking-[0.08em] text-mute">{f.sub}</span>}
                        </span>
                    ))}
                </span>
            )}
            {recent.length > 0 && (
                <span className="block rounded-[8px] border border-line">
                    <span className="flex items-baseline justify-between gap-2 border-b border-line-2 px-2.5 py-1.5">
                        <span className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-ink-2">Two most recent</span>
                        {peek?.more && <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint">{peek.more}</span>}
                    </span>
                    {recent.map((r) => (
                        <span key={r.key} className="flex gap-2.5 border-t border-line-2 px-2.5 py-2 first-of-type:border-t-0">
                            {r.icon && <i aria-hidden="true" className={`fa-solid ${r.icon} mt-0.5 text-[11px] text-mute`} />}
                            <span className="min-w-0">
                                <span className="block text-[12.5px] leading-snug text-ink">{r.text}</span>
                                <RecordMeta r={r} />
                            </span>
                        </span>
                    ))}
                </span>
            )}
            {/* The last row: the way in leads it, wide; the caller's acts sit beside it (1d). */}
            <span data-peek-acts="" className="flex flex-wrap items-stretch gap-2">
                <button
                    type="button"
                    data-peek-open-file=""
                    onClick={onOpenFile}
                    className="inline-flex min-h-10 flex-[1_1_12rem] items-center justify-center gap-1.5 rounded-[8px] bg-accent px-3 text-[13px] font-semibold text-on-accent transition-colors hover:bg-accent-hover outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                >
                    <i aria-hidden="true" className="fa-solid fa-folder-open text-[11px]" />
                    Open the full file
                </button>
                {actions.map((a) => (
                    <button
                        key={a.key}
                        type="button"
                        onClick={a.onSelect}
                        className="inline-flex min-h-10 flex-none items-center justify-center gap-1.5 rounded-[8px] border border-line bg-panel px-3 text-[12.5px] font-medium text-ink-2 transition-colors hover:border-line-strong hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                    >
                        <i aria-hidden="true" className={`fa-solid ${a.icon} text-[11px]`} />
                        {a.label}
                    </button>
                ))}
            </span>
        </span>
    );
}

// The peek (hover + keyboard focus), on the native Popover API as MemberChip's: it does not take focus and is not
// opened by a click (the click is the link's). A pointer that cannot hover never opens it (WCAG 1.4.13: it stays while
// hovered or while focus is inside it, and Escape dismisses it, handing focus back to the link).
const PEEK_OPEN_DELAY_MS = 350;
const PEEK_CLOSE_DELAY_MS = 160;
const PEEK_GAP = 4;
const PEEK_EDGE = 8;

const supportsPopover = (): boolean =>
    typeof HTMLElement !== 'undefined' && Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover');

const canHover = (): boolean =>
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

interface LinkedProps {
    subject: SubjectChipData & { id: string };
    density: SubjectChipDensity;
    peek: SubjectPeek | null;
    peeks: boolean;
    actions: readonly SubjectPeekAction[];
    open: (id: string) => void;
    onPeek?: () => void;
    className?: string;
}

function LinkedSubject({ subject, density, peek, peeks, actions, open: openFile, onPeek, className }: LinkedProps) {
    const peekId = useId();
    const [shown, setShown] = useState(false);
    const [native] = useState(supportsPopover);
    const wrapRef = useRef<HTMLSpanElement | null>(null);
    const linkRef = useRef<HTMLAnchorElement | null>(null);
    const panelRef = useRef<HTMLSpanElement | null>(null);
    const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const focusedRef = useRef(false);
    const pointerDownRef = useRef(false);
    /** Focus handed back to the link by Escape: it must not open the peek it just closed. */
    const returningRef = useRef(false);

    const clearTimers = useCallback(() => {
        if (openTimerRef.current !== null) { clearTimeout(openTimerRef.current); openTimerRef.current = null; }
        if (closeTimerRef.current !== null) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
    }, []);
    const hide = useCallback(() => { clearTimers(); setShown(false); }, [clearTimers]);
    useEffect(() => clearTimers, [clearTimers]);
    // The caller's on-demand read starts as the peek opens (the latest callback, never a stale one).
    const onPeekRef = useRef(onPeek);
    useLayoutEffect(() => { onPeekRef.current = onPeek; });
    useEffect(() => { if (shown) onPeekRef.current?.(); }, [shown]);

    useEffect(() => {
        if (!shown) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            const inside = wrapRef.current?.contains(document.activeElement) ?? false;
            hide();
            focusedRef.current = false;
            if (inside) {
                returningRef.current = true;
                linkRef.current?.focus({ preventScroll: true });
                returningRef.current = false;
            }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [shown, hide]);

    useLayoutEffect(() => {
        const panel = panelRef.current;
        const anchor = wrapRef.current;
        if (!shown || !native || !panel || !anchor) return;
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
    }, [shown, native]);

    const go = () => { hide(); openFile(subject.id); };
    const onClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        // A modified or middle click keeps the browser's own meaning (a new tab on the address).
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        go();
    };

    const handlers = peeks ? {
        onMouseEnter: () => {
            if (!canHover()) return;
            if (closeTimerRef.current !== null) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
            if (!shown && openTimerRef.current === null) {
                openTimerRef.current = setTimeout(() => { openTimerRef.current = null; setShown(true); }, PEEK_OPEN_DELAY_MS);
            }
        },
        onMouseLeave: () => {
            if (openTimerRef.current !== null) { clearTimeout(openTimerRef.current); openTimerRef.current = null; }
            if (focusedRef.current) return;
            closeTimerRef.current = setTimeout(() => { closeTimerRef.current = null; setShown(false); }, PEEK_CLOSE_DELAY_MS);
        },
        onMouseDown: () => { pointerDownRef.current = true; },
        onTouchStart: () => { pointerDownRef.current = true; },
        onFocus: () => {
            const fromPointer = pointerDownRef.current || returningRef.current;
            pointerDownRef.current = false;
            if (fromPointer) return;
            focusedRef.current = true;
            clearTimers();
            setShown(true);
        },
        onBlur: (e: React.FocusEvent<HTMLSpanElement>) => {
            const next = e.relatedTarget;
            if (next instanceof Node && e.currentTarget.contains(next)) return;
            focusedRef.current = false;
            pointerDownRef.current = false;
            hide();
        },
    } : {};

    const layout = density === 'inline' ? 'inline-flex max-w-full align-middle' : 'flex';
    return (
        <span ref={wrapRef} data-subject-chip={density} {...nameMark()} className={cx(layout, 'relative min-w-0', className)} {...handlers}>
            <a
                ref={linkRef}
                href={subjectHref(subject.id)}
                onClick={onClick}
                aria-label={subjectChipName(subject, density !== 'inline')}
                aria-expanded={peeks ? shown : undefined}
                aria-controls={peeks && shown ? peekId : undefined}
                aria-describedby={peeks && shown ? peekId : undefined}
                className={cx(
                    'group/subject min-w-0 max-w-full rounded-[6px]',
                    density === 'inline' ? 'inline-flex' : 'flex flex-1',
                    'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                )}
            >
                <ChipBody subject={subject} density={density} linked />
            </a>
            {shown && (
                <span
                    ref={panelRef}
                    id={peekId}
                    role="group"
                    aria-label={`${subject.handle} at a glance`}
                    data-subject-peek=""
                    popover={native ? 'manual' : undefined}
                    className={cx(
                        'z-50 block w-[32rem] max-w-[calc(100vw-32px)] rounded-[12px] border border-line-strong bg-panel p-3.5 text-ink shadow-lift animate-rise',
                        native ? 'fixed m-0' : 'absolute left-0 top-full mt-1',
                    )}
                >
                    <PeekBody subject={subject} peek={peek} actions={actions} onOpenFile={go} />
                </span>
            )}
        </span>
    );
}

type ChipRest = Omit<SubjectChipProps, 'subject' | 'link'> & { subject: SubjectChipData & { id: string } };

function GatedSubject({ gate, ...props }: ChipRest & { gate: SubjectChipGate }) {
    const { subject, density, peek = true, actions = [], onOpen, onPeek, className } = props;
    const open = useCallback((sid: string) => (onOpen ? onOpen(sid) : gate.open(sid)), [onOpen, gate]);
    if (!gate.canOpen) {
        return (
            <span data-subject-chip={density} {...nameMark()} className={cx(density === 'inline' ? 'inline-flex max-w-full align-middle' : 'flex', 'min-w-0', className)}>
                <ChipBody subject={subject} density={density} linked={false} />
            </span>
        );
    }
    return (
        <LinkedSubject
            subject={subject}
            density={density}
            peek={typeof peek === 'object' && peek !== null ? peek : null}
            peeks={peek !== false && density !== 'card'}
            actions={actions}
            open={open}
            onPeek={onPeek}
            className={className}
        />
    );
}

/** No shell around the chip: never a link (what link="none" draws). */
const NO_LINK: SubjectChipGate = Object.freeze({ canOpen: false, open: () => {} });

/**
 * The app's gate, as the shell answered it once for every chip (chipLinks.ts): Intelligence's view gate (never a Client) AND a
 * reader's permission (`intel:view`, the one a file is read on: `intel:create` alone opens Intelligence to file, never to read
 * a file), then Intelligence on the subject's address.
 */
function AppGatedSubject(props: ChipRest) {
    const links = useChipLinks();
    const gate = useMemo<SubjectChipGate>(() => (links ? { canOpen: links.subjectFile, open: links.openSubject } : NO_LINK), [links]);
    return <GatedSubject {...props} gate={gate} />;
}

const SubjectChip: React.FC<SubjectChipProps> = ({ subject, link = 'file', ...rest }) => {
    const preset = use(SubjectChipGateContext);
    const id = isSubjectId(subject.id) ? subject.id.toLowerCase() : null;
    if (link === 'file' && id !== null) {
        const withId = { ...subject, id };
        return preset ? <GatedSubject {...rest} subject={withId} gate={preset} /> : <AppGatedSubject {...rest} subject={withId} />;
    }
    return (
        <span data-subject-chip={rest.density} {...nameMark()} className={cx(rest.density === 'inline' ? 'inline-flex max-w-full align-middle' : 'flex', 'min-w-0', rest.className)}>
            <ChipBody subject={subject} density={rest.density} linked={false} />
        </span>
    );
};

export default SubjectChip;
