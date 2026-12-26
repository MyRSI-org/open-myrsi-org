import React, { useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { landClassify, readersWords, type ClassifyState } from './wikiAuthoringModel';

/**
 * Who keeps access at this level with these caveats (the server's `wiki_classify_preview`). The panel draws the server's
 * answer as it came: names (`MemberChip`) only when the server sent member ids, which it does only to a clearance manager;
 * otherwise the count. A read the server could not finish says so ("Couldn't count all members."); a failed read is
 * Unavailable in words with Try again, never a 0. Read when the level or the caveats settle (a quarter second), and only
 * while the panel is on screen.
 */
export interface WikiClassifyPanelProps {
    level: number;
    caveatIds: readonly number[];
    /** The read (the API's unless a host passes its own). */
    read?: (level: number, caveatIds: readonly number[], signal: AbortSignal) => Promise<unknown>;
}

const SETTLE_MS = 250;
const NAMES_SHOWN = 8;

export default function WikiClassifyPanel({ level, caveatIds, read }: WikiClassifyPanelProps) {
    const [settled, setSettled] = useState<{ key: string; state: ClassifyState } | null>(null);
    const [nonce, setNonce] = useState(0);
    const caveatsKey = [...caveatIds].sort((x, y) => x - y).join(',');
    const key = `${level}|${caveatsKey}|${nonce}`;

    useEffect(() => {
        const ctrl = new AbortController();
        const caveats = caveatsKey === '' ? [] : caveatsKey.split(',').map(Number);
        const land = (next: ClassifyState) => { if (!ctrl.signal.aborted) setSettled({ key, state: next }); };
        const t = setTimeout(() => {
            Promise.resolve().then(() => (read ?? ((l, c, s) => apiService.getWikiClassifyPreview(l, c, s)))(level, caveats, ctrl.signal)).then(
                (answer) => land(landClassify(answer)),
                () => land({ status: 'unavailable' }),
            );
        }, SETTLE_MS);
        return () => { clearTimeout(t); ctrl.abort(); };
    }, [key, level, caveatsKey, read]);

    // The answer for what is set now; while a newer read runs, "Counting", never the last answer for other settings.
    const state: ClassifyState = settled && settled.key === key ? settled.state : { status: 'loading' };

    let body: React.ReactNode;
    if (state.status === 'loading') body = <SkeletonRows rows={2} ragged label="Counting who can read it" delay={SKELETON_DELAY_MS} />;
    else if (state.status === 'unavailable') {
        body = (
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-mute">
                <span>Unavailable. Who can read it could not be checked.</span>
                <ActionButton variant="ghost" size="sm" onClick={() => setNonce((n) => n + 1)}>Try again</ActionButton>
            </div>
        );
    } else if (state.status === 'cut') body = <p className="m-0 text-[12.5px] text-mute">Couldn&apos;t count all members.</p>;
    else if (state.status === 'count') body = <p className="m-0 text-[13px] text-ink-2" data-wiki-classify-count="">{readersWords(state.readers)}.</p>;
    else {
        const shown = state.memberIds.slice(0, NAMES_SHOWN);
        const more = state.more + (state.memberIds.length - shown.length);
        body = (
            <div className="flex flex-col gap-2">
                <p className="m-0 text-[13px] text-ink-2">{readersWords(state.readers)}.</p>
                {shown.length > 0 && (
                    <ul className="m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-1.5 p-0" data-wiki-classify-names="">
                        {shown.map((id) => <li key={id}><MemberChip userId={id} density="inline" /></li>)}
                        {more > 0 && <li className="text-[12px] text-mute">and {more.toLocaleString('en-GB')} more</li>}
                    </ul>
                )}
            </div>
        );
    }

    return (
        <section className="rounded-lg border border-line-2 bg-well px-3 py-2.5" aria-label="Who can read it" aria-live="polite" data-wiki-classify={state.status}>
            <p className="m-0 mb-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-accent">Who can read it</p>
            {body}
            <p className="m-0 mt-1.5 text-[11.5px] text-dim">The level and every caveat: holding the level alone is not enough.</p>
        </section>
    );
}
