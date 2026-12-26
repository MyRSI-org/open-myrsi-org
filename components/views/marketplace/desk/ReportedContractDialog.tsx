import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { ActionButton, MemberChip, Modal, OrgActorMark } from '../../../shared/ui';
import { dayWords, statusWords } from '../contracts/contractModel';
import { MarketCard, MarketSkeleton, MarketUnavailable } from '../shared/marketParts';
import { count, kindWord, uec } from '../shared/marketWords';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import { actWord, landReportedContract, type ReportedContract, type ReportedSide } from './reportDeskModel';

/**
 * A contract report's contract, read-only: `report_contract_view`, only while the report waits on this desk, with the
 * terms, both sides, the stages' movement, the plain milestones, who did what and the conversation. Never a money state
 * (the read carries none). Member words (the terms note, a milestone's words, the cancel reason, each message) are drawn
 * marked. A contract report reaches the org's desk only when both sides are in the org, so every member is ours
 * (MemberChip) and an org side is our own org.
 */
type Load = { state: 'loading' } | { state: 'ok'; view: ReportedContract } | { state: 'unavailable' };

export default function ReportedContractDialog({ reportId, onClose }: { reportId: number; onClose: () => void }) {
    const { rpcAction } = useData();
    const ownOrgName = useOwnOrgName();
    const [more, setMore] = useState<'idle' | 'busy' | 'failed'>('idle');
    const [nonce, setNonce] = useState(0);
    // The answer is held with the read it answers; any other read is still loading (no state set in the effect's body).
    const key = `${reportId}|${nonce}`;
    const [held, setHeld] = useState<{ key: string; load: Load } | null>(null);
    const load: Load = useMemo(() => (held !== null && held.key === key ? held.load : { state: 'loading' }), [held, key]);

    useEffect(() => {
        let gone = false;
        rpcAction('marketplace:report_contract_view', { reportId }).then(
            (raw: unknown) => {
                if (gone) return;
                const view = landReportedContract(raw);
                setHeld({ key, load: view ? { state: 'ok', view } : { state: 'unavailable' } });
            },
            () => { if (!gone) setHeld({ key, load: { state: 'unavailable' } }); },
        );
        return () => { gone = true; };
    }, [rpcAction, reportId, key]);

    const later = useCallback(async () => {
        if (load.state !== 'ok' || load.view.nextMessage === null) return;
        setMore('busy');
        try {
            const next = landReportedContract(await rpcAction('marketplace:report_contract_view', { reportId, after: load.view.nextMessage }));
            if (!next) throw new Error('marketplace:report_contract_view: not the read');
            setHeld({ key, load: { state: 'ok', view: { ...load.view, messages: [...load.view.messages, ...next.messages], nextMessage: next.nextMessage } } });
            setMore('idle');
        } catch {
            setMore('failed');
        }
    }, [load, rpcAction, reportId, key]);

    const side = (s: ReportedSide) => (s.isOrg
        ? <OrgActorMark name={ownOrgName} />
        : s.memberId !== null ? <MemberChip userId={s.memberId} density="inline" /> : <span className="text-[12px] text-mute">A former member</span>);
    const who = (id: number | null) => (id !== null ? <MemberChip userId={id} density="inline" /> : <span className="text-[12px] text-mute">A former member</span>);

    const title = load.state === 'ok' ? `Contract ${load.view.contract.reference}` : 'The reported contract';
    return (
        <Modal open onClose={onClose} size="wide" title={title} eyebrow="Read-only" footer={<ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={onClose}>Close</ActionButton>}>
            {load.state === 'loading' && <MarketSkeleton rows={5} label="Loading the contract" />}
            {load.state === 'unavailable' && <MarketUnavailable what="the contract" onRetry={() => setNonce((n) => n + 1)} data-testid="reported-contract-unavailable" />}
            {load.state === 'ok' && (() => {
                const { contract: c, stages, milestones, acts, messages } = load.view;
                const ended = c.cancelledAt !== null;
                return (
                    <div className="flex flex-col gap-4" data-testid="reported-contract">
                        <MarketCard title="Agreed terms" icon="fa-file-signature" aside={statusWords(c.status)}>
                            <div className="flex flex-col gap-3 px-4 py-3.5">
                                <p className="font-serif text-[16px] leading-snug text-ink">{c.title}</p>
                                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px] sm:grid-cols-4">
                                    <div><dt className="text-dim">Kind</dt><dd className="text-ink-2">{kindWord(c.kind)}</dd></div>
                                    <div><dt className="text-dim">Quantity</dt><dd className="font-mono tabular-nums text-ink-2">{c.quantity !== null ? count(c.quantity) : 'Not counted'}</dd></div>
                                    <div><dt className="text-dim">Agreed</dt><dd className="font-mono tabular-nums text-ink-2">{c.agreedPriceUec !== null ? `${uec(c.agreedPriceUec)} aUEC` : 'No aUEC'}</dd></div>
                                    <div><dt className="text-dim">Proposed</dt><dd className="text-ink-2">{dayWords(c.proposedAt) ?? 'Not recorded'}</dd></div>
                                </dl>
                                {c.termsNote && <p className="text-[13px] leading-relaxed text-ink-2 whitespace-pre-wrap" data-capture="classified">{c.termsNote}</p>}
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <div className="flex min-w-0 flex-col gap-1"><span className="text-[11.5px] text-dim">Seller</span>{side(c.seller)}</div>
                                    <div className="flex min-w-0 flex-col gap-1"><span className="text-[11.5px] text-dim">Buyer</span>{side(c.buyer)}</div>
                                </div>
                                {ended && c.cancelReason && (
                                    <p className="text-[12.5px] text-mute"><span className="text-dim">Why it ended: </span><span data-capture="classified">{c.cancelReason}</span></p>
                                )}
                            </div>
                        </MarketCard>

                        {stages.length > 0 && (
                            <MarketCard title="Stages" icon="fa-truck-ramp-box" aside={`${count(stages.length)}`}>
                                <ol className="divide-y divide-line-2">
                                    {[...stages].sort((a, b) => a.sortOrder - b.sortOrder).map((s, i) => (
                                        <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-[12.5px]" data-testid="reported-stage">
                                            <span className="text-ink-2">{`Stage ${i + 1}${s.quantity !== null ? ` · ${count(s.quantity)}` : ''}${s.amountUec !== null ? ` · ${uec(s.amountUec)} aUEC` : ''}`}</span>
                                            <span className="text-mute">{s.receivedAt ? `Received ${dayWords(s.receivedAt)}` : s.deliveredAt ? `Delivered ${dayWords(s.deliveredAt)}` : 'Not delivered'}</span>
                                        </li>
                                    ))}
                                </ol>
                            </MarketCard>
                        )}

                        {milestones.length > 0 && (
                            <MarketCard title="Milestones" icon="fa-list-check">
                                <ul className="divide-y divide-line-2">
                                    {milestones.map((m) => (
                                        <li key={m.id} className="flex flex-col gap-0.5 px-4 py-2.5 text-[12.5px]">
                                            <span className="text-ink-2">{`${m.title} · ${m.completedAt ? `Done ${dayWords(m.completedAt)}` : 'Not done'}`}</span>
                                            {m.description && <span className="text-mute" data-capture="classified">{m.description}</span>}
                                        </li>
                                    ))}
                                </ul>
                            </MarketCard>
                        )}

                        <MarketCard title="Who did what" icon="fa-clock-rotate-left">
                            {acts.length === 0 ? <p className="px-4 py-3 text-[12.5px] text-mute">Nothing recorded.</p> : (
                                <ol className="divide-y divide-line-2">
                                    {acts.map((a) => (
                                        <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[12.5px]" data-testid="reported-act">
                                            <span className="font-semibold text-ink-2">{actWord(a.act)}</span>
                                            {who(a.actorId)}
                                            {a.asOrg && <span className="text-dim">for the org</span>}
                                            <span className="ml-auto text-dim">{dayWords(a.at) ?? ''}</span>
                                        </li>
                                    ))}
                                </ol>
                            )}
                        </MarketCard>

                        <MarketCard title="The conversation" icon="fa-comments">
                            {messages.length === 0 ? <p className="px-4 py-3 text-[12.5px] text-mute">No messages.</p> : (
                                <ol className="divide-y divide-line-2">
                                    {messages.map((m) => (
                                        <li key={m.id} className="flex flex-col gap-1 px-4 py-2.5" data-testid="reported-message">
                                            <span className="flex items-center gap-3 text-[11.5px] text-dim">{who(m.authorId)}<span className="ml-auto">{dayWords(m.at) ?? ''}</span></span>
                                            <p className="text-[13px] leading-relaxed text-ink-2 whitespace-pre-wrap" data-capture="classified">{m.body}</p>
                                        </li>
                                    ))}
                                </ol>
                            )}
                            {load.view.nextMessage !== null && (
                                <div className="border-t border-line-2 px-4 py-2.5">
                                    {more === 'failed' && <MarketUnavailable what="the later messages" className="px-0 py-1" />}
                                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" loading={more === 'busy'} onClick={() => { void later(); }}>Later messages</ActionButton>
                                </div>
                            )}
                        </MarketCard>
                    </div>
                );
            })()}
        </Modal>
    );
}
