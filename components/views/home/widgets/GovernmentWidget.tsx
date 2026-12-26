import React, { useCallback, useEffect } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useHandOwedVotes } from '../../../../hooks/useActionRequired';
import type { GovBlock, GovCitizen, GovDecided, GovList, GovOrderRow, GovOwedVote } from '../../../../lib/governmentReads';
import type { GovJusticeOwed } from '../../../../lib/justiceReads';
import { justiceOwedWords } from '../../../../lib/justice';
import { caseTarget, decidedLine, decidedTarget, decidedWords, owedTarget, orderTarget, type GovTarget } from '../../government/shell/govTargets';
import { isGovBlock, useGovRead } from '../../government/shell/useGovRead';
import { spanWords } from '../../government/electionView';
import { SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { WidgetRow, WidgetEmpty } from '../widgetKit';
import type { HomeWidgetBodyProps } from '../widgetRegistry';
import { useReportTonightVote } from '../tonightVote';

/**
 * GOVERNMENT on the member home: the citizen strip. Three lines, never more, read from the strict `gov_citizen`
 * (each line its own block).
 *   1. what needs me: the court's work on me first (your answer, your turn, sign or dissent, judgment due), Open the
 *      case; else a vote I can cast and have not (the soonest to close), Vote; and how many more wait of both.
 *   2. what changed for me: an order in force that applies to me, issued this week, Read it;
 *   3. what was decided: the latest decision.
 * Everything else is in the module. A line whose read failed says so in its place; a read that failed whole says so in
 * one line with Try again; never an empty strip that claims nothing is happening. The registry gates it on `gov:view`
 * and Government's switch, a Client never reaches the member home, and the member may hide it (the tray).
 *
 * The bell's "Cast your vote" fallback (hooks/useActionRequired.ts: a vote with no spine row, opened before the deploy or
 * past MAX_RECIPIENTS) reads this read's needs me, handed up as it lands (OwedVotesHandContext; null when that line could not
 * be read). The strip asks for no government bundle and holds no watch on it; the shell asks for the bundle once, for Jump to
 * and the bell on the pages after (components/layout/ShellGovernment.tsx).
 */

/** "Closes in 2 days", "Closes in 5 hours", "Voting is open" (no close recorded). A meta line, so no full stop. */
function closesWords(closesAt: string | null, nowMs: number): string {
    if (!closesAt) return 'Voting is open';
    const left = Date.parse(closesAt) - nowMs;
    if (!Number.isFinite(left) || left <= 0) return 'Voting closes now';
    return `Closes in ${spanWords(left)}`;
}

function owedTitle(v: GovOwedVote): string {
    if (v.kind === 'election') return `You haven't voted in the ${v.title}`;
    if (v.kind === 'motion') return `You haven't voted on the motion ${v.title}`;
    return `You haven't voted on ${v.title}`;
}

/** "1 more vote waiting", "2 more orders"; a list cut at its window says "24+ more", never a count it cannot vouch for. */
const more = (n: number, one: string, many: string, opts: { cut?: boolean; waiting?: boolean } = {}): string | null => {
    if (n <= 0) return null;
    const noun = n === 1 && !opts.cut ? one : many;
    return `${n}${opts.cut ? '+' : ''} more ${noun}${opts.waiting ? ' waiting' : ''}`;
};
const line = (...parts: Array<string | null | undefined>): string => parts.filter((p): p is string => !!p).join(' · ');

/** The read, landed only when its three lines are each a block (anything else is a failed read). */
function landCitizen(raw: unknown): GovCitizen | null {
    if (!raw || typeof raw !== 'object') return null;
    const c = raw as Partial<GovCitizen>;
    if (!isGovBlock(c.needsMe) || !isGovBlock(c.changedForMe) || !isGovBlock(c.decided)) return null;
    return c as GovCitizen;
}

export default function GovernmentWidget({ now }: HomeWidgetBodyProps) {
    const { state, stale, reload } = useGovRead<GovCitizen>('gov_citizen', landCitizen);
    // The bell's fallback (see above): each landed answer's needs me; null for a line that failed, a read that failed or an
    // answer a failed re-read left behind (stale), so an older list never stands in for the bundle; nothing before one lands.
    const hand = useHandOwedVotes();
    const handed = state.status === 'loading' ? undefined
        : state.status === 'ok' && !stale && state.data.needsMe.state === 'ok' ? state.data.needsMe.data : null;
    useEffect(() => {
        if (hand !== null && handed !== undefined) hand(handed);
    }, [hand, handed]);
    const { openGovernment } = useNavActions();
    const fmt = useFormatDate();
    const open = useCallback((t: GovTarget) => openGovernment(t.page, t.record), [openGovernment]);
    const day = useCallback((iso: string) => fmt.date(iso), [fmt]);
    // Signature touch 01: the soonest owed vote rides up to Tonight's ribbon on the band (this read; the band asks none).
    const owedVotes = state.status === 'ok' && state.data.needsMe.state === 'ok' ? state.data.needsMe.data : null;
    // The soonest still open: one that closed before this read reloads no longer hides the next.
    const soonest = owedVotes?.find((v) => v.closesAt !== null && Date.parse(v.closesAt) > now) ?? null;
    useReportTonightVote(soonest ? { key: `${soonest.kind}-${soonest.id}`, title: soonest.title, closesAt: soonest.closesAt, target: owedTarget(soonest) } : null);

    if (state.status === 'loading') return <SkeletonRows rows={3} bar="h-9" label="Fetching what needs you" delay={SKELETON_DELAY_MS} className="px-[17px] py-4" />;
    if (state.status !== 'ok') {
        return (
            <WidgetEmpty>
                <span data-testid="gov-strip-failed">{"Government couldn't be read just now. "}</span>
                <button type="button" className="font-semibold text-accent hover:underline" onClick={() => { void reload(); }}>Try again</button>
            </WidgetEmpty>
        );
    }

    const c = state.data;
    const court = landCourt(c.justice);
    const nothing = c.needsMe.state === 'ok' && c.needsMe.data.length === 0
        && (court === null || (court.state === 'ok' && court.data.length === 0))
        && c.changedForMe.state === 'ok' && c.changedForMe.data.rows.length === 0
        && c.decided.state === 'ok' && c.decided.data.length === 0;
    if (nothing) return <WidgetEmpty>Nothing in Government needs you, and nothing has been decided yet.</WidgetEmpty>;

    return (
        <div className="flex flex-col" data-testid="gov-strip">
            <NeedsMe block={c.needsMe} court={court} nowMs={now} onOpen={open} />
            <ChangedForMe block={c.changedForMe} day={day} onOpen={open} />
            <Decided block={c.decided} day={day} onOpen={open} />
        </div>
    );
}

function Failed({ words, testId }: { words: string; testId: string }) {
    return <WidgetRow rail="mute" icon="fa-circle-exclamation" iconTone="warn" title={words} data-testid={testId} />;
}

/** A block of owed hearing work, or null from a server that sends none; a bad shape is a failed read. */
function landCourt(raw: unknown): GovBlock<GovJusticeOwed[]> | null {
    if (raw === undefined) return null;
    if (!isGovBlock(raw)) return { state: 'unavailable' };
    if (raw.state !== 'ok') return raw;
    return Array.isArray(raw.data) && raw.data.every((o) => !!o && typeof o === 'object' && typeof (o as GovJusticeOwed).caseId === 'string' && typeof (o as GovJusticeOwed).ref === 'string')
        ? { state: 'ok', data: raw.data as GovJusticeOwed[] }
        : { state: 'unavailable' };
}

/** "Due in 2 days", "Due now"; nothing when the hearing records no due time. */
function dueWords(dueAt: string | null, nowMs: number): string | null {
    if (!dueAt) return null;
    const left = Date.parse(dueAt) - nowMs;
    if (!Number.isFinite(left)) return null;
    return left <= 0 ? 'Due now' : `Due in ${spanWords(left)}`;
}

/**
 * Line 1, what needs me: the court's work first (a hearing has a clock and lapses), else the vote that closes soonest;
 * the count of the rest says both. A court read that failed says so in its own line, never as nothing owed.
 */
function NeedsMe({ block, court, nowMs, onOpen }: { block: GovBlock<GovOwedVote[]>; court: GovBlock<GovJusticeOwed[]> | null; nowMs: number; onOpen: (t: GovTarget) => void }) {
    const owed = court?.state === 'ok' ? court.data : [];
    const courtFailed = court?.state === 'unavailable'
        ? <Failed words="Couldn't check what the court needs from you." testId="gov-strip-court-unavailable" />
        : null;
    const firstCase = owed[0];
    if (firstCase) {
        const rest = owed.length - 1 + (block.state === 'ok' ? block.data.length : 0);
        return (
            <>
                <WidgetRow
                    data-testid="gov-strip-court"
                    rail="warn"
                    icon="fa-gavel"
                    iconTone="warn"
                    title={justiceOwedWords(firstCase.kind, firstCase.ref)}
                    meta={line(dueWords(firstCase.dueAt, nowMs), rest > 0 ? `${rest} more waiting` : null)}
                    wrapTitle
                    cta={{ label: 'Open the case', hot: true }}
                    onOpen={() => onOpen(caseTarget(firstCase.caseId))}
                />
                {block.state !== 'ok' && <Failed words="Couldn't check the votes you owe." testId="gov-strip-needs-unavailable" />}
            </>
        );
    }
    if (block.state !== 'ok') return <><Failed words="Couldn't check the votes you owe." testId="gov-strip-needs-unavailable" />{courtFailed}</>;
    const first = block.data[0];
    if (!first) return courtFailed;
    return (
        <>
            {courtFailed}
            <NeedsVote first={first} more={block.data.length - 1} nowMs={nowMs} onOpen={onOpen} />
        </>
    );
}

function NeedsVote({ first, more: rest, nowMs, onOpen }: { first: GovOwedVote; more: number; nowMs: number; onOpen: (t: GovTarget) => void }) {
    return (
        <WidgetRow
            data-testid="gov-strip-needs"
            rail="warn"
            icon="fa-check-to-slot"
            iconTone="warn"
            title={owedTitle(first)}
            meta={line(closesWords(first.closesAt, nowMs), more(rest, 'vote', 'votes', { waiting: true }))}
            wrapTitle
            cta={{ label: 'Vote', hot: true }}
            onOpen={() => onOpen(owedTarget(first))}
        />
    );
}

function ChangedForMe({ block, day, onOpen }: { block: GovBlock<GovList<GovOrderRow>>; day: (iso: string) => string; onOpen: (t: GovTarget) => void }) {
    if (block.state !== 'ok') return <Failed words="Couldn't check the orders that apply to you." testId="gov-strip-changed-unavailable" />;
    const first = block.data.rows[0];
    if (!first) return null;
    return (
        <WidgetRow
            data-testid="gov-strip-changed"
            rail="info"
            icon="fa-gavel"
            iconTone="info"
            title={first.appliesToAll ? 'A new order applies to everyone' : 'A new order applies to your unit'}
            meta={line(first.title, first.issuedAt ? `issued ${day(first.issuedAt)}` : null, more(block.data.rows.length - 1, 'order', 'orders', { cut: block.data.meta?.saturated === true }))}
            wrapTitle
            cta={{ label: 'Read it' }}
            onOpen={() => onOpen(orderTarget(first.id))}
        />
    );
}

function Decided({ block, day, onOpen }: { block: GovBlock<GovDecided[]>; day: (iso: string) => string; onOpen: (t: GovTarget) => void }) {
    if (block.state !== 'ok') return <Failed words="Couldn't check what was decided." testId="gov-strip-decided-unavailable" />;
    const first = block.data[0];
    if (!first) return null;
    const words = decidedWords(first);
    const target = decidedTarget(first);
    return (
        <WidgetRow
            data-testid="gov-strip-decided"
            rail={words.tone}
            icon="fa-landmark"
            iconTone="mute"
            title={decidedLine(first)}
            meta={day(first.at)}
            wrapTitle
            onOpen={target ? () => onOpen(target) : undefined}
        />
    );
}
