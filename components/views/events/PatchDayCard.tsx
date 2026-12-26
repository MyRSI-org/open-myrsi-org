import React, { useCallback, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useNotification } from '../../../contexts/NotificationContext';
import { isClientTier } from '../../../lib/clientTier';
import { moduleOn } from '../../../lib/modules';
import { patchDayHolderOpens, patchDayStoresOn } from '../../../lib/patchDayReach';
import { canOpenView, type ViewGateContext } from '../../../lib/viewGates';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { MonoLabel, SkeletonRows, StatusChip } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { useRead } from '../logistics/useRead';
import { fetchEra } from '../logistics/logisticsReads';
import { errWords, type PatchOffer } from './eventsModel';
import { PATCH_DAY_PERMISSION, fetchPatchOffer, patchFigureRows } from './patchDay';

/**
 * v16 Events EB, patch day: the operator offered a patch in the operator and this org owes one decision. Drawn on the Events tab
 * and the Logistics Overview for an admin:data:era holder who can open Logistics (the read of Quartermaster or Warehouse with
 * that store on, lib/patchDayReach.ts), never a Client (by the Client ROLE ID); for anyone else it is not drawn at all. Nothing
 * open, nothing drawn. Start the era opens the EXISTING typed confirm (Logistics › New era, EraPage's EraConfirm): the card never
 * starts an era itself, and offers it only where that page opens. Not this patch is remembered by the server
 * (logistics:patch_decline).
 */
export default function PatchDayCard() {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const features = orgMeta?.features as ViewGateContext['features'];
    const isClient = isClientTier(currentUser, orgMeta);
    // An era holder who can open Logistics, the read of a store that is on (the server's own rule).
    const may = hasPermission(PATCH_DAY_PERMISSION) && moduleOn(features, 'logistics') && !isClient
        && patchDayHolderOpens(patchDayStoresOn(features), hasPermission);
    if (!may) return null;
    // Government is not read by the era page's gate.
    const mayStart = canOpenView('logistics-era', { hasPermission, isClient, features, governmentsEnabled: false });
    return <PatchDayOffer mayStart={mayStart} />;
}

function PatchDayOffer({ mayStart }: { mayStart: boolean }) {
    const { rpcAction } = useData() as unknown as { rpcAction: (action: string, payload: Record<string, unknown>) => Promise<unknown> };
    const { setActiveView } = useNavActions();
    const { addToast } = useNotification();
    const offer = useRead(fetchPatchOffer, true);
    const open = offer.state.status === 'ok' ? offer.state.data : null;
    const era = useRead(fetchEra, open !== null, open?.eventId ?? '');
    const [busy, setBusy] = useState(false);
    const [words, setWords] = useState<string | null>(null);

    const decline = useCallback(async (o: PatchOffer) => {
        setBusy(true);
        setWords(null);
        try {
            await rpcAction('logistics:patch_decline', { eventId: o.eventId });
            addToast(`Not this patch. You won't be asked again for ${o.patchLabel}.`, null, '', { variant: 'success' });
            offer.reload();
        } catch (err) {
            setWords(errWords(err));
        } finally {
            setBusy(false);
        }
    }, [rpcAction, addToast, offer]);

    if (offer.state.status === 'loading') return null;
    if (offer.state.status === 'unavailable') {
        return (
            <section aria-label="Patch day" className="rounded-[13px] border border-line bg-panel" data-testid="patch-day-failed">
                <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3.5 text-[12.5px]">
                    <StatusChip word="Unavailable" size="sm" />
                    <span className="text-mute">Couldn&apos;t check for a patch offer.</span>
                    <ActionButton variant="link" size="sm" onClick={offer.reload}>Try again</ActionButton>
                </div>
            </section>
        );
    }
    if (!open) return null;

    const figures = era.state.status === 'ok' && era.state.data.figures?.state === 'ok' ? era.state.data.figures.data.figures : null;
    const figuresFailed = era.state.status === 'unavailable' || (era.state.status === 'ok' && era.state.data.figures?.state !== 'ok');
    return (
        <section
            aria-label={`${open.patchLabel} patch day`}
            className="overflow-hidden rounded-[13px] border border-accent-line bg-panel"
            data-testid="patch-day-card"
        >
            <div className="flex items-center gap-2.5 border-b border-line-2 bg-accent-soft/40 px-4 min-h-11">
                <i className="fa-solid fa-code-branch text-[12px] text-accent" aria-hidden="true" />
                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em] truncate">{open.patchLabel} · Patch day</MonoLabel>
            </div>
            <div className="flex flex-col gap-4 px-4 py-4 md:px-5">
                <div>
                    <p className="text-[15px] font-semibold leading-snug text-ink">{mayStart ? `${open.patchLabel} is out. Start a new era?` : `${open.patchLabel} is out.`}</p>
                    {mayStart && <p className="mt-1 text-[12.5px] text-mute">Nothing changes until you start it.</p>}
                </div>
                <div className="rounded-[10px] border border-line-2 bg-well/50" data-testid="patch-day-figures">
                    <MonoLabel as="div" size="xs" tone="mute" weight="semibold" className="px-3.5 pt-3 pb-1.5 tracking-[0.14em]">On today&apos;s figures</MonoLabel>
                    {figures ? (
                        <dl className="px-3.5 pb-2">
                            {patchFigureRows(figures).map((r) => (
                                <div key={r.what} className="flex items-center justify-between gap-3 border-b border-line-2 py-2 last:border-b-0">
                                    <dt className="text-[12.5px] text-ink-2">{r.what}</dt>
                                    <dd className="font-mono text-[12px] font-semibold uppercase text-ink tabular-nums">{r.figure}</dd>
                                </div>
                            ))}
                        </dl>
                    ) : figuresFailed ? (
                        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 pb-3 text-[12.5px]" data-testid="patch-day-figures-failed">
                            <StatusChip word="Unavailable" size="sm" />
                            <span className="text-mute">Couldn&apos;t read today&apos;s figures.</span>
                            <ActionButton variant="link" size="sm" onClick={era.reload}>Try again</ActionButton>
                        </div>
                    ) : (
                        <SkeletonRows rows={3} bar="h-5" label="Loading today's figures" delay={SKELETON_DELAY_MS} className="px-3.5 pb-3" />
                    )}
                </div>
                {words && <p role="alert" className="text-[12.5px] text-risk" data-testid="patch-day-refusal">{words}</p>}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    {mayStart && (
                        <ActionButton icon={<i className="fa-solid fa-rotate" />} onClick={() => setActiveView('logistics-era')} disabled={busy} data-testid="patch-day-start">
                            Start the era
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" onClick={() => { void decline(open); }} loading={busy} data-testid="patch-day-decline">
                        Not this patch
                    </ActionButton>
                    <span className="text-[12px] text-dim">Not this patch is remembered for {open.patchLabel}.</span>
                </div>
            </div>
        </section>
    );
}
