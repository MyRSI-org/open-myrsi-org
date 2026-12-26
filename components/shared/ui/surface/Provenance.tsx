import React, { useEffect, useState } from 'react';
import { cx } from './cx';
import ActionButton from './ActionButton';
import StatusChip from './StatusChip';
import { MOTION_CHANGE_EVENT, prefersReducedMotion } from '../../../../lib/motion';
import { GROUP_PENDING_WORDS, GROUP_PROVENANCE_WORDS, groupCappedWords, type GroupProvenanceState } from './groupProvenance';

export type { GroupProvenanceState } from './groupProvenance';
import {
    CACHE_QUALIFIER,
    emptyDisclosure,
    provenanceDisclosure,
    ProvenanceInput,
} from '../../../../lib/provenance';
import { formatUserDate, FormatPrefs } from '../../../../lib/time';

export interface ProvenanceProps extends ProvenanceInput, Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'role'> {
    /** Cache reads only: renders "Search the server instead →". No handler, no link. */
    onSearchServer?: () => void;
    /**
     * Partial reads only: renders "Narrow the range". No handler, no link. The link keeps that
     * label; the SENTENCE beside it is the input's `remedy`, which names the control the
     * reader actually has.
     */
    onNarrow?: () => void;
    /** The viewer's date preference for the older-than date; the CSV row stays ISO. */
    prefs?: FormatPrefs;
    className?: string;
}

const SERVER_LINK = 'Search the server instead';
const NARROW_LINK = 'Narrow the range';

/**
 * The line that says what was actually searched, counted or exported. It renders NOTHING for a
 * complete server read ("14 requests" needs no disclosure); for a cache or a partial read it says
 * so, in words, at the point of reading — never in a tooltip, never on hover.
 *
 * It is a LINE, not a box: no border, no fill. It sits directly beside the group it describes,
 * one per group — a page that reads six entity types from the cache and one from the server
 * gets six of these, each under its own group, never one at the top speaking for all seven.
 *
 * The words come from `lib/provenance.ts`, the same function the CSV writers call, so the
 * screen and the file's last row make the same claim. `role="status"` (polite): it is
 * information about the result, not an alarm — a reader should hear it after the results,
 * not be interrupted by it. `role` and `data-provenance` are fixed: set after the spread so a
 * loosely typed spread cannot turn the status into an alert.
 */
export default function Provenance(props: ProvenanceProps) {
    const { scope, counted, of, limit, what, whatOne, oldest, whose, remedy, onSearchServer, onNarrow, prefs, className = '', ...rest } = props;
    const input: ProvenanceInput = { scope, counted, of, limit, what, whatOne, oldest, whose, remedy };
    // The viewer's date format on screen; the CSV row prints the UTC instant (lib/provenance.ts).
    const disclosure = provenanceDisclosure(input, { formatDate: (iso) => formatUserDate(iso, prefs) });
    if (!disclosure) return null;

    const isCache = scope === 'cache';
    // The chip carries the qualifier for a cache read, so the sentence does not repeat it.
    const prefix = `${CACHE_QUALIFIER} · `;
    const headline = isCache && disclosure.headline.startsWith(prefix) ? disclosure.headline.slice(prefix.length) : disclosure.headline;

    return (
        <div
            className={cx('flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2', className)}
            {...rest}
            role="status"
            data-provenance={isCache ? 'cache' : 'partial'}
        >
            {isCache && <StatusChip word={CACHE_QUALIFIER} size="sm" />}
            <span className="text-[12.5px] text-ink-2 tabular-nums">{headline}.</span>
            {disclosure.detail && <span className="text-[12px] text-mute tabular-nums">{disclosure.detail}</span>}
            {isCache && onSearchServer && (
                <ActionButton variant="link" size="sm" onClick={onSearchServer} trailing="→">{SERVER_LINK}</ActionButton>
            )}
            {!isCache && onNarrow && (
                <ActionButton variant="link" size="sm" onClick={onNarrow}>{NARROW_LINK}</ActionButton>
            )}
        </div>
    );
}

export interface ProvenanceEmptyProps extends ProvenanceInput, Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'role'> {
    /**
     * Cache reads only: renders "Search the server instead →" beside the sentence. No handler,
     * no link. A partial read already came from the server — the link would promise a read that
     * was just done — so it is not rendered there, handler or not.
     */
    onSearchServer?: () => void;
    className?: string;
}

/**
 * The honest empty for a bounded read. Where a list would be, it says "Nothing found in what we
 * looked at", never "Nothing found": a cache that held 200 of your requests and matched none of
 * them has not proved the thing does not exist. Renders nothing for a complete server read —
 * that empty state may say plainly that there is nothing, and the caller owns it.
 * `role="status"` for the same reason as the line above: the list just became a sentence.
 */
export function ProvenanceEmpty(props: ProvenanceEmptyProps) {
    const { scope, counted, of, limit, what, whatOne, oldest, whose, remedy, onSearchServer, className = '', ...rest } = props;
    const sentence = emptyDisclosure({ scope, counted, of, limit, what, whatOne, oldest, whose, remedy });
    if (!sentence) return null;
    // The server search is the CACHE remedy, exactly as on the line above.
    const isCache = scope === 'cache';
    return (
        <div className={cx('flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2', className)} {...rest} role="status">
            <span className="text-[13px] text-mute">{sentence}.</span>
            {isCache && onSearchServer && (
                <ActionButton variant="link" size="sm" onClick={onSearchServer} trailing="→">{SERVER_LINK}</ActionButton>
            )}
        </div>
    );
}

// =============================================================================
// GroupProvenance: where one group of a result looked, in one of four states and never a fifth.
// =============================================================================


const STATE_TONE: Readonly<Record<GroupProvenanceState, string>> = {
    server: 'text-ok',
    recent: 'text-accent',
    failed: 'text-risk',
    off: 'text-mute',
};

/** True while the device or the member's own setting asks for less motion; follows either as it changes. */
function useReducedMotion(): boolean {
    const [reduce, setReduce] = useState(prefersReducedMotion);
    useEffect(() => {
        const read = () => setReduce(prefersReducedMotion());
        window.addEventListener(MOTION_CHANGE_EVENT, read);
        let query: MediaQueryList | null = null;
        try {
            query = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
        } catch {
            query = null;
        }
        query?.addEventListener?.('change', read);
        return () => {
            window.removeEventListener(MOTION_CHANGE_EVENT, read);
            query?.removeEventListener?.('change', read);
        };
    }, []);
    return reduce;
}

export interface GroupProvenanceProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'role'> {
    /** The group's name ("Intelligence"), its heading. */
    label: string;
    /** The module's glyph (`fa-eye`) and its hue class: a group wears its module's colour, never a search colour. */
    icon?: string;
    iconClassName?: string;
    /** Rows shown; null draws no number (not answered, failed, off: never a 0 for "could not tell"). */
    count: number | null;
    /** A further row this viewer may read matched: the count is a floor ("20+") and the line names the cap. */
    truncated?: boolean;
    cap?: number;
    /** null: not answered yet, the line shimmers (600 ms, folded under Reduce motion) and says so in words. */
    state: GroupProvenanceState | null;
    /** A failed group's Retry (asks that group alone). Drawn only for `failed`. */
    onRetry?: () => void;
    /** What the search covered when it is narrower than the group's records ("In force only, by default"), after the state's words. */
    scope?: { desk: string; phone: string };
    /** The heading's level inside the page. */
    headingLevel?: 2 | 3;
    className?: string;
}

/**
 * The provenance line of one result group: the module's glyph and the group's name, how many rows it shows, and where it
 * looked. SEARCHED ON THE SERVER is complete (an empty group may be trusted); RECENT RECORDS ONLY is bounded; DID NOT
 * ANSWER is ours and retryable; NOT SWITCHED ON is the org's own choice. A capped group adds "First 20 shown, more match",
 * proved by one more readable row, never a total. On a phone the words shorten (SERVER, RECENT ONLY, NO ANSWER, OFF), and
 * never give way for space: the group's name truncates first. Until its answer lands the line shimmers, the one motion the
 * page has, and says "Searching" in words, so nothing rests on the motion; under Reduce motion the shimmer is not drawn at
 * all. It is a line, one per group, under which the group's rows sit; `Provenance` above stays the disclosure for CSV
 * files and module lists.
 */
export function GroupProvenance(props: GroupProvenanceProps) {
    const { label, icon, iconClassName, count, truncated = false, cap, state, onRetry, scope, headingLevel = 2, className = '', ...rest } = props;
    const reduce = useReducedMotion();
    const Heading = headingLevel === 3 ? 'h3' : 'h2';
    const pending = state === null;
    const cappedWords = (state === 'server' || state === 'recent') && truncated && typeof cap === 'number' ? groupCappedWords(cap) : null;
    return (
        <div
            className={cx('relative flex min-h-9 items-center gap-2.5 overflow-hidden border-b border-line bg-panel-2 px-4 py-2 md:px-[18px]', className)}
            {...rest}
            data-group-provenance={pending ? 'pending' : state}
            aria-busy={pending ? true : undefined}
        >
            {icon && <i className={cx('fa-solid shrink-0 text-[10px]', icon, iconClassName ?? 'text-mute')} aria-hidden="true" />}
            <Heading className="min-w-0 truncate font-mono text-[9.5px] font-bold uppercase leading-none tracking-[0.14em] text-ink">{label}</Heading>
            {count !== null && (
                <span className="shrink-0 font-mono text-[9.5px] leading-none text-dim tabular-nums">{truncated ? `${count}+` : count}</span>
            )}
            <span className="flex-1" aria-hidden="true" />
            {pending ? (
                <span className="shrink-0 whitespace-nowrap font-mono text-[9px] uppercase leading-none tracking-[0.08em] text-faint">{GROUP_PENDING_WORDS}</span>
            ) : (
                <span className={cx('flex shrink-0 items-center gap-2 whitespace-nowrap font-mono text-[9px] uppercase leading-none tracking-[0.08em]', STATE_TONE[state])} data-provenance-words="">
                    <span className="max-md:hidden">{GROUP_PROVENANCE_WORDS[state].desk}</span>
                    <span className="md:hidden">{GROUP_PROVENANCE_WORDS[state].phone}</span>
                    {scope && (state === 'server' || state === 'recent') && (
                        <span data-provenance-scope="">
                            <span className="max-md:hidden">{'· ' + scope.desk}</span>
                            <span className="md:hidden">{'· ' + scope.phone}</span>
                        </span>
                    )}
                    {cappedWords !== null && <span className="max-md:hidden text-dim">{`· ${cappedWords}`}</span>}
                </span>
            )}
            {state === 'failed' && onRetry && (
                <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
            )}
            {pending && !reduce && (
                <span aria-hidden="true" data-shimmer="" className="pointer-events-none absolute inset-y-0 left-0 w-1/3 animate-[sf-sweep_600ms_ease-in-out_infinite] bg-linear-to-r from-transparent via-accent-soft to-transparent" />
            )}
        </div>
    );
}
