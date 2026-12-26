import React, { useEffect, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import type { TraderRecordView } from '../../../../../lib/marketplaceReads';
import { moduleOn } from '../../../../../lib/modules';
import { ActionButton, Fact, MemberChip, MonoLabel, RatingDial, StatusChip } from '../../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../../shared/ui/surface/useShownAfter';
import { cancelledWords, count, deliveredDetail, deliveredWords, replyWords } from '../../../marketplace/shared/marketWords';
import { landRecord, raterWords, stars } from '../../../marketplace/record/recordModel';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';

type Load = { state: 'loading' } | { state: 'ready'; data: TraderRecordView } | { state: 'gone' } | { state: 'failed' };

const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

/** The card is drawn for a viewer who sees the Marketplace (marketplace:view) while the org runs it: the read's own gates. */
const clientTradingShown = (has: (perm: string) => boolean, features: Parameters<typeof moduleOn>[0]): boolean =>
    has('marketplace:view') && moduleOn(features, 'marketplace');

/** How many of the newest ratings the card shows; the rest are the Marketplace's. */
const SAID_SHOWN = 3;

/**
 * The client's Trading record on their console record (Marketplace 1i: "a client who trades with you here and raises service
 * requests is the same person"): the same `marketplace:trader_record` read the Marketplace draws, asked by the client's
 * member id in our own org, for a viewer holding marketplace:view while the org runs the Marketplace. The server's rules hold
 * untouched: the relatedness gate (a record the viewer may not meet is the ONE 404, and the card is then not drawn), and a
 * Client never sees titles or raters (by role id, never this viewer's case). The rating dial never without its count;
 * cancellations a count; the newest ratings in their own words, marked. A read that failed is Unavailable with Try again,
 * never an empty record.
 */
export default function ClientTradingCard({ clientId }: { clientId: number }) {
    const { hasPermission } = useAuth();
    const { rpcAction, orgMeta } = useData();
    const shown = clientTradingShown(hasPermission, orgMeta?.features as Parameters<typeof moduleOn>[0]);
    const [nonce, setNonce] = useState(0);
    const key = `${clientId}|${nonce}`;
    const [got, setGot] = useState<{ key: string; load: Load } | null>(null);
    useEffect(() => {
        if (!shown) return undefined;
        let gone = false;
        rpcAction('marketplace:trader_record', { memberId: clientId }).then(
            (raw: unknown) => { if (!gone) { const data = landRecord(raw); setGot({ key, load: data ? { state: 'ready', data } : { state: 'failed' } }); } },
            (err: unknown) => { if (!gone) setGot({ key, load: statusOf(err) === 404 ? { state: 'gone' } : { state: 'failed' } }); },
        );
        return () => { gone = true; };
    }, [rpcAction, shown, clientId, key]);
    if (!shown) return null;
    const load: Load = got?.key === key ? got.load : { state: 'loading' };
    if (load.state === 'gone') return null;

    return (
        <section aria-label="Trading record" className="rounded-[13px] border border-line bg-panel-2 px-4 py-3.5" data-testid="client-trading">
            <MonoLabel as="h3" size="xs" tone="accent" weight="bold">Trading record</MonoLabel>
            {load.state === 'loading' && <ConsoleSkeleton rows={2} label="Reading the trading record" delay={SKELETON_DELAY_MS} className="mt-2" />}
            {load.state === 'failed' && (
                <div role="status" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="client-trading-unavailable">
                    <StatusChip word="Unavailable" size="sm" className="shrink-0" />
                    <span className="text-[12.5px] text-mute">{"Couldn't read the trading record."}</span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setNonce((v) => v + 1)}>Try again</ActionButton>
                </div>
            )}
            {load.state === 'ready' && (
                <>
                    <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-3">
                        <RatingDial mean={load.data.record.rating.mean} count={load.data.record.rating.count} size={28} />
                        <div className="grid flex-1 basis-[240px] grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-4">
                            <Fact layout="stat" size="md" figure={count(load.data.record.completed)} label="Completed" />
                            <Fact layout="stat" size="md" figure={deliveredWords(load.data.record)} label={deliveredDetail(load.data.record)} />
                            <Fact layout="stat" size="md" figure={replyWords(load.data.record)} label="Typical reply" />
                            <Fact layout="stat" size="md" figure={cancelledWords(load.data.record)} label="Cancelled" />
                        </div>
                    </div>
                    {load.data.ratings.length > 0 && (
                        <ul className="mt-3 flex flex-col divide-y divide-line-2 border-t border-line-2" data-testid="client-trading-said">
                            {load.data.ratings.slice(0, SAID_SHOWN).map((r) => {
                                const who = raterWords(r);
                                return (
                                    <li key={r.id} className="flex flex-col gap-1 py-2.5">
                                        {r.feedback
                                            ? <p className="font-serif text-[13px] leading-[1.55] text-ink" data-capture="classified">{`"${r.feedback}"`}</p>
                                            : <p className="text-[12px] text-dim">No words left.</p>}
                                        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                                            <span className="tabular-nums text-accent" aria-label={`${r.stars} of 5`}>{stars(r.stars)}</span>
                                            <span aria-hidden="true">·</span>
                                            {'memberId' in who ? <MemberChip userId={who.memberId} density="inline" link="none" /> : <span>{who.words}</span>}
                                            {r.contractTitle && <><span aria-hidden="true">·</span><span className="normal-case tracking-normal">{r.contractTitle}</span></>}
                                        </p>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </>
            )}
        </section>
    );
}
