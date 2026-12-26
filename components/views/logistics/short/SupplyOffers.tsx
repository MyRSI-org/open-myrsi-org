import React, { useState } from 'react';
import { ActionButton, MemberChip } from '../../../shared/ui';
import Field, { TextArea } from '../../../shared/ui/surface/Field';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { DECLINE_REASON_MAX } from '../../../../lib/logistics/rules';
import type { LogisticsSupplyAsk, LogisticsSupplyOffer } from '../../../../types';
import { grouped, SUPPLY_NAMESPACE, supplyAmount, supplyItem } from '../logisticsModel';
import { notApplied } from '../../warehouse/warehouseModel';

/**
 * The offers on one open ask, a manager of that store only: "2 offers", who brings what, Received and Decline in place.
 * Received adds the whole offer to the store, once, whoever presses first; Decline needs the words the member reads.
 */
export default function SupplyOffers({ ask, onDone }: { ask: LogisticsSupplyAsk; onDone: () => void }) {
    const offers = ask.offers ?? [];
    const wanted = `asked for ${supplyAmount(ask.quantityWanted, ask.unit)}`;
    return (
        <div className="rounded-lg border border-line-2 bg-well/40" data-testid={`supply-offers-${ask.id}`}>
            <p className="px-3 py-2 text-[12.5px] text-ink-2">
                <span className="font-semibold text-ink tabular-nums">{offers.length === 0 ? 'No offers yet' : `${grouped(offers.length)} ${offers.length === 1 ? 'offer' : 'offers'}`}</span>
                <span className="text-dim"> · {wanted}</span>
            </p>
            {offers.length > 0 && (
                <ul className="border-t border-line-2 divide-y divide-line-2">
                    {offers.map((o) => <OfferRow key={o.id} offer={o} ask={ask} onDone={onDone} />)}
                </ul>
            )}
        </div>
    );
}

function OfferRow({ offer, ask, onDone }: { offer: LogisticsSupplyOffer; ask: LogisticsSupplyAsk; onDone: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState(false);
    const [declining, setDeclining] = useState(false);
    const ns = SUPPLY_NAMESPACE[ask.store];
    const what = supplyItem(offer.quantity, ask.unit, ask.itemName);

    const act = async (action: 'receive_supply' | 'decline_supply_offer', payload: Record<string, unknown>, done: string) => {
        setBusy(true);
        try {
            const res = await rpcAction(`${ns}:${action}`, { offerId: offer.id, ...payload });
            // Another manager got there first, or the member withdrew: nothing moved, so the toast never claims it did.
            if (notApplied(res)) addToast('Already answered', null, '', { variant: 'info', description: `This offer of ${what} was answered elsewhere.` });
            else addToast(done, null, '', { variant: 'success', description: what });
            setDeclining(false);
            onDone();
        } catch (err) {
            addToast("That didn't go through", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setBusy(false);
        }
    };

    return (
        <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2" data-testid={`supply-offer-${offer.id}`}>
            <div className="min-w-0 flex-1 basis-40 text-[13px] text-ink">
                {offer.memberId !== null
                    ? <MemberChip userId={offer.memberId} person={{ id: offer.memberId, name: offer.member?.name ?? 'A member' }} density="inline" className="text-[13px] font-semibold" />
                    : <span className="font-semibold">A former member</span>}
                <span className="text-ink-2"> can bring <span className="font-semibold tabular-nums text-ink">{supplyAmount(offer.quantity, ask.unit)}</span></span>
            </div>
            {!declining && (
                <div className="flex shrink-0 items-center gap-2">
                    <ActionButton variant="primary" size="sm" loading={busy} onClick={() => { void act('receive_supply', {}, 'Received'); }} aria-label={`Received: ${what}`}>Received</ActionButton>
                    <ActionButton variant="ghost" size="sm" disabled={busy} onClick={() => setDeclining(true)} aria-label={`Decline: ${what}`}>Decline</ActionButton>
                </div>
            )}
            {declining && <DeclineOffer busy={busy} onBack={() => setDeclining(false)} onDecline={(reason) => { void act('decline_supply_offer', { reason }, 'Offer declined'); }} />}
        </li>
    );
}

function DeclineOffer({ busy, onBack, onDecline }: { busy: boolean; onBack: () => void; onDecline: (reason: string) => void }) {
    const [reason, setReason] = useState('');
    const [tried, setTried] = useState(false);
    const t = reason.trim();
    const problem = t.length === 0 ? 'Say why.' : [...t].length > DECLINE_REASON_MAX ? `At most ${DECLINE_REASON_MAX} characters.` : null;
    return (
        <form noValidate className="flex basis-full flex-col gap-2" onSubmit={(e) => { e.preventDefault(); setTried(true); if (!problem) onDecline(t); }}>
            <Field label="Why it is declined" required error={tried && problem ? problem : undefined} hint={`${[...t].length} / ${DECLINE_REASON_MAX}`}>
                <TextArea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
                <ActionButton variant="danger" size="sm" type="submit" loading={busy}>Decline</ActionButton>
                <ActionButton variant="ghost" size="sm" onClick={onBack} disabled={busy}>Back</ActionButton>
            </div>
        </form>
    );
}
