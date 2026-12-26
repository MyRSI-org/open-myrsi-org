import { createContext, use, useEffect } from 'react';
import type { GovTarget } from '../government/shell/govTargets';

/**
 * Signature touch 01: the vote on Tonight's ribbon is the Government strip's own read (`gov_citizen`'s soonest owed vote),
 * handed up to the band while the strip is on the home, so the band asks no read of its own. The strip hidden, switched
 * off or not the viewer's: no vote on the ribbon.
 */
export interface TonightVoteSource {
    key: string;
    title: string;
    closesAt: string | null;
    target: GovTarget;
}

export const TonightVoteContext = createContext<((vote: TonightVoteSource | null) => void) | null>(null);

/** The strip's side: report the soonest owed vote (or none) while mounted; unmounting takes it off the ribbon. */
export function useReportTonightVote(vote: TonightVoteSource | null): void {
    const report = use(TonightVoteContext);
    const key = vote?.key ?? null;
    const title = vote?.title ?? null;
    const closesAt = vote?.closesAt ?? null;
    const page = vote?.target.page ?? null;
    const recordKind = vote?.target.record?.kind ?? null;
    const recordId = vote?.target.record?.id ?? null;
    useEffect(() => {
        if (!report) return undefined;
        const record = recordKind !== null && recordId !== null ? { kind: recordKind, id: recordId } : null;
        report(key === null || title === null || page === null ? null : { key, title, closesAt, target: { page, record } });
        return () => report(null);
    }, [report, key, title, closesAt, page, recordKind, recordId]);
}
