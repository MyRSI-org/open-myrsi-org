import React from 'react';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { cx } from '../../shared/ui/surface/cx';
import { listWords, resultWords } from './searchWords';

// =============================================================================
// The four kinds of nothing. Only one is a true negative: every group searched on the server and nothing matched. Recent
// records only is bounded; did not answer is ours and retryable, and the rows that did answer stay on screen; switched
// off is the org's own choice, never a plan.
// =============================================================================

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const numberWord = (n: number): string => NUMBER_WORDS[n] ?? String(n);

export interface EmptyKindsProps {
    /** The term as typed. */
    term: string;
    /** Rows shown on the page (the could-not-look card counts them). */
    results: number;
    /** Groups searched on the server that found nothing (labels). Drawn as the true negative only when nothing else applies. */
    everywhere: readonly string[];
    /** Groups searched over recent records only that found nothing. */
    recent: readonly string[];
    /** Groups that did not answer, and the Retry that asks only them. */
    failed: readonly string[];
    onRetry?: () => void;
    retrying?: boolean;
    /** Modules switched off, with what they hold ("Intelligence", "subjects and reports"). */
    off: ReadonlyArray<{ module: string; things: string }>;
    /** Part of the search failed before this viewer was ever answered for it: no group can be named. */
    unnamed?: boolean;
    /** The viewer may read none of the kinds searched: nothing was looked in. */
    nothing?: boolean;
    /** Results are on screen: only the could-not-look card is drawn (beside them), never a "nothing". */
    beside?: boolean;
}

function Card({ eyebrow, icon, tone = 'text-accent', heading, children, kind }: { eyebrow: string; icon: string; tone?: string; heading: string; children: React.ReactNode; kind: string }) {
    return (
        <div className="flex flex-col gap-2 rounded-[10px] border border-line bg-panel px-4 py-3.5" data-empty-kind={kind}>
            <h3 className={cx('flex items-center gap-2 font-mono text-[9.5px] font-bold uppercase tracking-[0.14em]', tone)}>
                <i className={cx('fa-solid text-[10px]', icon)} aria-hidden="true" />
                {eyebrow}
            </h3>
            <p className="text-[13.5px] font-semibold text-ink">{heading}</p>
            <div className="text-[12px] leading-relaxed text-ink-2">{children}</div>
        </div>
    );
}

export default function EmptyKinds({ term, results, everywhere, recent, failed, onRetry, retrying = false, off, unnamed = false, nothing = false, beside = false }: EmptyKindsProps) {
    const cards: React.ReactNode[] = [];
    if (unnamed && failed.length === 0) {
        cards.push(
            <Card key="failed" kind="failed" eyebrow="We could not look" icon="fa-plug-circle-xmark" tone="text-risk" heading="Part of the search did not answer">
                <span>{`It did not answer in time. ${results > 0 ? 'These results are incomplete' : 'This is not an empty result'} for a reason that is ours, not yours. `}</span>
                {onRetry && <ActionButton variant="link" size="sm" onClick={onRetry} loading={retrying}>Try again</ActionButton>}
            </Card>,
        );
    }
    if (!beside && nothing && !unnamed) {
        cards.push(
            <Card key="nothing" kind="nothing" eyebrow="There is nothing to look in" icon="fa-toggle-off" heading="Nothing here can be searched">
                Your access does not reach any of the records search looks in.
            </Card>,
        );
    }
    if (failed.length > 0) {
        const n = failed.length;
        const heading = results > 0 ? `${resultWords(results)}, ${numberWord(n)} ${n === 1 ? 'type' : 'types'} did not answer` : `${listWords(failed)} did not answer`;
        cards.push(
            <Card key="failed" kind="failed" eyebrow="We could not look" icon="fa-plug-circle-xmark" tone="text-risk" heading={heading}>
                <span>{`${listWords(failed)} did not answer in time. ${results > 0 ? 'These results are incomplete' : 'This is not an empty result'} for a reason that is ours, not yours. `}</span>
                {onRetry && (
                    <ActionButton variant="link" size="sm" onClick={onRetry} loading={retrying}>
                        {n === 1 ? `Try ${failed[0]} again` : `Try those ${numberWord(n)} again`}
                    </ActionButton>
                )}
            </Card>,
        );
    }
    if (!beside && recent.length > 0) {
        cards.push(
            <Card key="recent" kind="recent" eyebrow="We looked at some of it" icon="fa-clock-rotate-left" heading="Nothing in recent records">
                {`Only recent records were searched in ${listWords(recent)}. Filter by date in the module's own list to look further back.`}
            </Card>,
        );
    }
    if (!beside && off.length > 0) {
        const one = off.length === 1;
        cards.push(
            <Card key="off" kind="off" eyebrow="There is nothing to look in" icon="fa-toggle-off" heading={`${listWords(off.map((o) => o.module))} ${one ? 'is' : 'are'} switched off`}>
                {`So ${listWords(off.map((o) => o.things))} ${one && !/s$/.test(off[0].things) ? 'is' : 'are'} not searched. Your org has not switched ${one ? 'this module' : 'these modules'} on.`}
            </Card>,
        );
    }
    if (!beside && !unnamed && failed.length === 0 && recent.length === 0 && everywhere.length > 0) {
        cards.unshift(
            <Card key="everywhere" kind="everywhere" eyebrow="We looked everywhere" icon="fa-magnifying-glass" heading={`Nothing matches “${term.trim()}”`}>
                {`Searched on the server: ${listWords(everywhere)}.`}
            </Card>,
        );
    }
    if (cards.length === 0) return null;
    return <div className="grid gap-3 p-4 md:grid-cols-2 md:p-[18px]" data-empty-kinds="">{cards}</div>;
}
