import React, { useEffect, useRef, useState } from 'react';
import { ActionButton, Banner, Field, Modal, SkeletonRows, StatusChip, TextInput } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { cx } from '../../shared/ui/surface/cx';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { BlueprintRequest } from '../../../types';
import type { CraftMaterials as CraftMaterialsView } from '../../../lib/blueprintMaterials';
import { TOOL_BUTTON } from '../logistics/LogisticsFrame';
import { askableLines, billFrozenLine, claimAmountOf, claimOffered, landCraftMaterials, lineFigure, needWords, requestLabel } from './craftCardModel';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';

type Load = { state: 'loading' } | { state: 'ready'; data: CraftMaterialsView } | { state: 'failed' };

const errWords = (err: unknown): string | null => (err instanceof Error && err.message ? err.message : null);

const FIGURE_TONE = { ok: 'text-ok', risk: 'text-risk', mute: 'text-mute' } as const;

/**
 * The craft's bill checked against the warehouse and the armoury now (`blueprint:craft_materials`, the claiming crafter's
 * read; never stored, so it is read again after every act and whenever the craft moves). Each line what it needs and what the
 * shelves say (the store's figure only where the read gave it); Blocked with what is short in the read's own words; Request
 * the Titanium (`blueprint:request_materials`: a withdrawal or a kit request carrying this craft, never a stock write) for
 * the lines the shelves cover, while the craft is claimed, through a store the viewer may ask; Claim the materials on a build
 * the org sells, the amount the crafter paid, a pending payout the treasury desk decides. Mark ready, Release and the rest
 * stay the row's own acts. A refusal is the server's words and the card is read again (a line gone: "The bill changed. Look
 * again."); a read that failed is Unavailable with Try again, never a confident Ready.
 */
export default function CraftMaterials({ craft }: { craft: BlueprintRequest }) {
    const { rpcAction } = useData();
    const { hasPermission } = useAuth();
    const { addToast } = useNotification();
    const [nonce, setNonce] = useState(0);
    const [got, setGot] = useState<{ key: string; load: Load } | null>(null);
    const key = `${craft.id}|${craft.status}|${nonce}`;
    useEffect(() => {
        let gone = false;
        rpcAction('blueprint:craft_materials', { requestId: craft.id }).then(
            (raw: unknown) => { if (!gone) { const data = landCraftMaterials(raw); setGot({ key, load: data ? { state: 'ready', data } : { state: 'failed' } }); } },
            () => { if (!gone) setGot({ key, load: { state: 'failed' } }); },
        );
        return () => { gone = true; };
    }, [rpcAction, craft.id, key]);
    const load: Load = got?.key === key ? got.load : { state: 'loading' };
    const reload = () => setNonce((v) => v + 1);

    const [asking, setAsking] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [claiming, setClaiming] = useState(false);
    // One ask per press, even inside one render (a second press before `asking` lands is dropped).
    const inFlightRef = useRef(false);

    if (load.state === 'loading') {
        return <SkeletonRows rows={2} ragged label="Checking the materials" delay={SKELETON_DELAY_MS} data-testid={`craft-materials-${craft.id}-loading`} />;
    }
    if (load.state === 'failed') {
        return (
            <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid={`craft-materials-${craft.id}-unavailable`}>
                <StatusChip word="Unavailable" size="sm" className="shrink-0" />
                <span className="text-[12.5px] text-mute">{"Couldn't check the materials."}</span>
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={reload}>Try again</ActionButton>
            </div>
        );
    }
    const m = load.data;
    const asks = askableLines(m, craft.status, hasPermission);
    const claim = claimOffered(m);
    if (m.state === 'no_bill' && !claim) return null;

    const ask = async () => {
        if (inFlightRef.current || asks.length === 0) return;
        inFlightRef.current = true;
        setAsking(true);
        setRefusal(null);
        try {
            await rpcAction('blueprint:request_materials', { requestId: craft.id, lineIds: asks.map((l) => l.lineId) });
            addToast('Materials asked for', null, '', { variant: 'success', description: 'The stores have the request, with this craft attached.' });
        } catch (err) {
            setRefusal(errWords(err) ?? 'The materials were not asked for.');
        } finally {
            inFlightRef.current = false;
            setAsking(false);
            reload();
        }
    };

    const stateWord = m.state === 'blocked' ? 'Blocked' : m.state === 'ready' ? 'Ready' : m.state === 'unknown' ? 'Unavailable' : null;
    const frozen = billFrozenLine(m, craft.status);
    return (
        <section aria-labelledby={`craft-materials-${craft.id}`} className="rounded-[11px] border border-line bg-panel-2" data-testid={`craft-materials-${craft.id}`} data-materials-state={m.state}>
            {m.state !== 'no_bill' && (
                <>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line-2 px-3.5 py-2.5">
                        <h4 id={`craft-materials-${craft.id}`} className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.16em] text-accent">Materials</h4>
                        <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-faint">Checked against the warehouse and armoury</span>
                        {stateWord && <StatusChip word={stateWord} size="sm" className="ml-auto" />}
                    </div>
                    <ul className="divide-y divide-line-2">
                        {m.lines.map((l) => {
                            const fig = lineFigure(l, m.stores);
                            return (
                                <li key={l.lineId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3.5 py-2" data-testid="craft-material" data-state={l.state}>
                                    <span className="min-w-0 text-[13px] text-ink-2">{needWords(l)}</span>
                                    <span className={cx('font-mono text-[11px] uppercase tracking-[0.06em] tabular-nums', FIGURE_TONE[fig.tone])}>{fig.words}</span>
                                </li>
                            );
                        })}
                    </ul>
                    {m.blockedLine && <p className="border-t border-line-2 px-3.5 py-2 text-[12.5px] font-semibold text-risk" data-testid="craft-blocked">{m.blockedLine}</p>}
                    {frozen && <p className="border-t border-line-2 px-3.5 py-2 text-[12px] text-mute" data-testid="craft-bill-frozen">{frozen}</p>}
                </>
            )}
            {(asks.length > 0 || claim) && (
                <div className={cx('flex flex-wrap items-center gap-2 px-3.5 py-2.5', m.state !== 'no_bill' && 'border-t border-line-2')}>
                    {asks.length > 0 && (
                        <ActionButton variant="ghost" size="sm" className={TOOL_BUTTON} loading={asking} onClick={() => { void ask(); }} data-testid="craft-request-materials">
                            {requestLabel(asks)}
                        </ActionButton>
                    )}
                    {claim && (
                        <ActionButton variant="ghost" size="sm" className={TOOL_BUTTON} onClick={() => setClaiming(true)} data-testid="craft-claim-materials">
                            Claim the materials
                        </ActionButton>
                    )}
                    {asks.length > 0 && <p className="basis-full text-[12px] text-mute">Asking raises a withdrawal or a kit request with this craft attached.</p>}
                </div>
            )}
            {refusal && <p role="alert" className="border-t border-line-2 px-3.5 py-2 text-[12.5px] text-risk" data-testid="craft-materials-refusal">{refusal}</p>}
            {claiming && <ClaimMaterialsDialog craft={craft} onClose={() => setClaiming(false)} onReread={() => { setClaiming(false); reload(); }} />}
        </section>
    );
}

/**
 * The crafter claims what they paid for materials on a build the org sells. The writer posts ONE pending payout to them
 * on the treasury desk, from the listing's account, once per craft. The writer keeps no words of the crafter's (none
 * reach the ledger, and there is no column), so none are asked for. Its refusals (already claimed, Finances off, no
 * account) are said in the server's words. Once sent, or closed after a refusal, the card is read again, so a claim the
 * writer would refuse is no longer offered.
 */
export function ClaimMaterialsDialog({ craft, onClose, onReread }: { craft: BlueprintRequest; onClose: () => void; onReread: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [amount, setAmount] = useState('');
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const sendingRef = useRef(false);
    const value = claimAmountOf(amount);
    const close = refusal ? onReread : onClose;

    const send = async () => {
        setTried(true);
        if (value === null || sendingRef.current) return;
        sendingRef.current = true;
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('blueprint:claim_materials', { requestId: craft.id, amountUec: value });
            addToast('Claim sent to the treasury desk', null, '', { variant: 'success', description: `${value.toLocaleString('en-GB')} aUEC for ${craft.itemName}, waiting for the desk.` });
            onReread();
        } catch (err) {
            setRefusal(errWords(err) ?? 'The claim was not sent.');
        } finally {
            sendingRef.current = false;
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={close}
            title="Claim the materials"
            size="standard"
            dirty={amount !== ''}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void send(); }}
            data-testid="claim-materials"
            footer={(
                <div className="flex w-full justify-end gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="sm" type="submit" loading={busy}>Send the claim</ActionButton>
                </div>
            )}
        >
            <div className="flex flex-col gap-4">
                <p className="text-[13px] text-ink-2">{`What you paid for the materials for ${craft.quantity.toLocaleString('en-GB')}× ${craft.itemName}. The treasury desk decides it; the org pays it from the listing's account.`}</p>
                {refusal && <Banner tone="risk" variant="boxed" title="Not sent" role="alert">{refusal}</Banner>}
                <Field label="Amount (aUEC)" id={`claim-amount-${craft.id}`} error={tried && value === null ? 'Whole aUEC, from 1 to 100,000,000.' : undefined}>
                    <TextInput inputMode="numeric" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} className="tabular-nums" />
                </Field>
            </div>
        </Modal>
    );
}
