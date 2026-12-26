import React, { useState } from 'react';
import { ActionButton, PlaceLabel, StatusChip } from '../../../shared/ui';
import { TextInput } from '../../../shared/ui/surface/Field';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { supplyQuantityProblem } from '../../../../lib/logistics/rules';
import type { LogisticsSupplyAsk, LogisticsSupplyList, LogisticsSupplyOwnOffer } from '../../../../types';
import HubPanel, { PanelLoading, PanelUnavailable } from '../HubPanel';
import { TOOL_FIELD } from '../LogisticsFrame';
import { grouped, recentOffers, SUPPLY_NAMESPACE, supplyAmount, supplyItem } from '../logisticsModel';
import type { Read } from '../useRead';
import { notApplied } from '../../warehouse/warehouseModel';

const okList = (r: Read<LogisticsSupplyList> | null): LogisticsSupplyList | null => (r?.state.status === 'ok' ? r.state.data : null);

/**
 * What the org is asking members to bring after an era, "I can bring [n]", their own offer with Withdraw, and what became of the last
 * few (a decline's words are read here, behind the notice's link). Only ever the viewer's own offer: the read holds no one else's.
 * `kit` and `stock` are null where the viewer cannot offer to that store.
 */
export default function SupplyAsks({ kit, stock, now, index, area }: { kit: Read<LogisticsSupplyList> | null; stock: Read<LogisticsSupplyList> | null; now: number; index: number; area: number }) {
    const kitList = okList(kit);
    const stockList = okList(stock);
    const asks = [...(kitList?.asks ?? []), ...(stockList?.asks ?? [])];
    const decided = recentOffers([...(kitList?.mine ?? []), ...(stockList?.mine ?? [])], now);
    const loading = kit?.state.status === 'loading' || stock?.state.status === 'loading';
    const kitFailed = kit?.state.status === 'unavailable';
    const stockFailed = stock?.state.status === 'unavailable';
    const cut = (kitList?.meta.saturated ?? false) || (stockList?.meta.saturated ?? false);
    const reread = (store: LogisticsSupplyAsk['store']) => (store === 'kit' ? kit : stock)?.reload();
    return (
        <HubPanel title="The org is asking for" icon="fa-hand-holding" index={index} area={area} footer={cut ? 'The oldest asks are shown; there are more.' : undefined}>
            {loading && <PanelLoading rows={2} label="Loading what the org is asking for" />}
            {(kitFailed || stockFailed) && (
                <PanelUnavailable
                    what={kitFailed && stockFailed ? 'what the org is asking for' : kitFailed ? 'the kit the org is asking for' : 'the commodities the org is asking for'}
                    onRetry={() => { if (kitFailed) kit?.reload(); if (stockFailed) stock?.reload(); }}
                />
            )}
            {asks.length > 0 && (
                <ul className="divide-y divide-line-2">
                    {asks.map((a) => <AskRow key={a.id} ask={a} onDone={() => reread(a.store)} />)}
                </ul>
            )}
            {decided.length > 0 && (
                <ul className={cx('divide-y divide-line-2', asks.length > 0 && 'border-t border-line-2')} aria-label="Your last offers">
                    {decided.map((o) => <DecidedRow key={o.id} offer={o} />)}
                </ul>
            )}
        </HubPanel>
    );
}

function AskRow({ ask, onDone }: { ask: LogisticsSupplyAsk; onDone: () => void }) {
    return (
        <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-testid={`supply-ask-${ask.id}`}>
            <div className="min-w-0 flex-1 basis-40">
                <p className="text-[13.5px] font-semibold text-ink truncate">{ask.itemName}</p>
                <p className="text-[11.5px] text-dim truncate">
                    {supplyAmount(ask.quantityWanted, ask.unit)} wanted{ask.placeName ? <> · <PlaceLabel name={ask.placeName} variant="inline" /></> : null}
                </p>
            </div>
            {ask.myOffer ? <YourOffer ask={ask} offer={ask.myOffer} onDone={onDone} /> : <OfferForm ask={ask} onDone={onDone} />}
        </li>
    );
}

function OfferForm({ ask, onDone }: { ask: LogisticsSupplyAsk; onDone: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const n = text === '' ? null : Number(text);
    const problem = n === null ? null : supplyQuantityProblem(n);
    const offer = async () => {
        if (n === null || problem) return;
        setBusy(true);
        try {
            await rpcAction(`${SUPPLY_NAMESPACE[ask.store]}:offer_supply`, { askId: ask.id, quantity: n });
            addToast('Offer made', null, '', { variant: 'success', description: supplyItem(n, ask.unit, ask.itemName) });
            setText('');
            onDone();
        } catch (err) {
            addToast("That didn't go through", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
            onDone();
        } finally {
            setBusy(false);
        }
    };
    return (
        <form className="flex shrink-0 flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void offer(); }}>
            <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
                <span className="whitespace-nowrap">I can bring</span>
                <span className="w-24 shrink-0">
                    <TextInput
                        inputMode="numeric"
                        autoComplete="off"
                        aria-label={`I can bring, of ${ask.itemName}`}
                        aria-invalid={problem ? true : undefined}
                        className={cx(TOOL_FIELD, 'tabular-nums')}
                        value={text === '' ? '' : grouped(Number(text))}
                        onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, ''))}
                    />
                </span>
                {ask.unit && <span className="font-mono text-[11px] uppercase text-dim">{ask.unit}</span>}
            </label>
            <ActionButton variant="ghost" size="sm" type="submit" loading={busy} disabled={n === null || problem !== null} aria-label={`Offer: ${ask.itemName}`}>Offer</ActionButton>
            {problem && <p role="alert" className="basis-full text-[12px] text-risk">{problem}</p>}
        </form>
    );
}

function YourOffer({ ask, offer, onDone }: { ask: LogisticsSupplyAsk; offer: NonNullable<LogisticsSupplyAsk['myOffer']>; onDone: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState(false);
    const withdraw = async () => {
        setBusy(true);
        try {
            const res = await rpcAction(`${SUPPLY_NAMESPACE[ask.store]}:withdraw_supply_offer`, { offerId: offer.id });
            if (notApplied(res)) addToast('Already answered', null, '', { variant: 'info', description: 'This offer has already been answered.' });
            else addToast('Offer withdrawn', null, '', { variant: 'success', description: ask.itemName });
            onDone();
        } catch (err) {
            addToast("That didn't go through", null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="flex shrink-0 items-center gap-3">
            <p className="text-[12.5px] text-ink-2">Your offer: <span className="font-semibold text-ink tabular-nums">{supplyAmount(offer.quantity, ask.unit)}</span></p>
            <ActionButton variant="ghost" size="sm" loading={busy} onClick={() => { void withdraw(); }} aria-label={`Withdraw: ${ask.itemName}`}>Withdraw</ActionButton>
        </div>
    );
}

function DecidedRow({ offer }: { offer: LogisticsSupplyOwnOffer }) {
    return (
        <li className="flex items-start gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
                <p className="text-[13px] text-ink">{supplyItem(offer.quantity, offer.unit, offer.itemName)}<span className="text-dim"> · your offer</span></p>
                {offer.declineReason && <p className="mt-0.5 text-[12px] text-ink-2">&ldquo;{offer.declineReason}&rdquo;</p>}
            </div>
            <StatusChip word={offer.status === 'received' ? 'Received' : 'Declined'} size="sm" />
        </li>
    );
}
