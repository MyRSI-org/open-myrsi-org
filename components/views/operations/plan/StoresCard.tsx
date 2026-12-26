import React, { useRef } from 'react';
import type { HydratedOperation, OpKitMember } from '../../../../types';
import { ActionButton, MemberChip, SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import CursorPager from '../../../shared/CursorPager';
import PageTop from '../../../shared/PageTop';
import { cursorPaged, useRecordPages } from '../../../shared/recordPages';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { REALTIME_RECONNECTED_EVENT } from '../../../../contexts/DataCoreContext';
import { isClientTier } from '../../../../lib/clientTier';
import { moduleOn } from '../../../../lib/modules';
import { grouped } from '../../logistics/logisticsModel';
import { fetchOpKit, fetchOpLocalStock } from '../../logistics/logisticsReads';
import { useRead, useWindowSignals, type ReadState } from '../../logistics/useRead';
import type { OpAbilities } from '../shell/shellModel';
import { PlanSectionCard } from './planParts';
import { heldHereWords, type HeldRead } from './storesModel';

const QM_SIGNAL = 'app:realtime:qm-armory-refresh';

const heldOf = (asked: boolean, state: ReadState<Exclude<HeldRead, 'not_asked' | 'loading' | 'unavailable'>>): HeldRead => {
    if (!asked) return 'not_asked';
    return state.status === 'ok' ? state.data : state.status;
};

/**
 * The order's stores: "Still unequipped: 3 of 14" with their names for `qm:manage`, and "Held here: 40× Medkit, 200 SCU Agricium" from each
 * store the viewer may read. A linkage reads and never writes: nothing here acts. Each line is its permission AND its module, the operation
 * this org's own; a viewer with neither sees no card, never a greyed one. Once the operation closes, who is unequipped stops being a question
 * (their kit is back on the shelf) and the line goes.
 */
export function StoresCard({ operation, abilities }: { operation: HydratedOperation; abilities: OpAbilities }) {
    const { hasPermission, currentUser } = useAuth();
    const { orgMeta } = useData();
    const features = orgMeta?.features as Record<string, { enabled?: boolean } | undefined> | undefined;
    const readsOps = hasPermission('operations:view') || hasPermission('operations:manage');
    const reach = abilities.host && readsOps && !isClientTier(currentUser, orgMeta);
    const kitOn = moduleOn(features, 'quartermaster');
    const askKit = reach && !abilities.concluded && kitOn && hasPermission('qm:manage');
    const askKitHeld = reach && kitOn && hasPermission('qm:view');
    const askStockHeld = reach && moduleOn(features, 'warehouse') && hasPermission('warehouse:view');
    const rosterKey = `${operation.id}|${(operation.participants ?? []).length}`;
    const placeKey = `${operation.id}|${operation.locationText ?? ''}`;

    const kit = useRead(() => fetchOpKit(operation.id), askKit, rosterKey);
    const kitHeld = useRead(() => fetchOpLocalStock(operation.id, 'kit'), askKitHeld, placeKey);
    const stockHeld = useRead(() => fetchOpLocalStock(operation.id, 'commodity'), askStockHeld, placeKey);
    useWindowSignals(() => { kit.reload(); kitHeld.reload(); stockHeld.reload(); }, [QM_SIGNAL, REALTIME_RECONNECTED_EVENT]);

    if (!askKit && !askKitHeld && !askStockHeld) return null;
    const held = askKitHeld || askStockHeld ? heldHereWords(heldOf(askKitHeld, kitHeld.state), heldOf(askStockHeld, stockHeld.state)) : null;
    return (
        <PlanSectionCard id="stores" title="Stores" data-testid="plan-stores">
            <div className="flex flex-col gap-3.5 text-[13.5px] leading-[1.55]">
                {askKit && <Unequipped operationId={operation.id} state={kit.state} onRetry={kit.reload} />}
                {(askKitHeld || askStockHeld) && (held === null ? (
                    <SkeletonRows rows={1} ragged bar="h-3" label="Loading what is held here" delay={SKELETON_DELAY_MS} data-testid="stores-held" />
                ) : (
                    <p className="min-w-0 break-words text-ink-2" data-testid="stores-held">
                        <span className="font-semibold text-ink">Held here: </span>
                        {held.words}
                        {held.failed && <ActionButton variant="link" size="sm" className="ml-2 max-md:min-h-11" onClick={() => { kitHeld.reload(); stockHeld.reload(); }}>Try again</ActionButton>}
                    </p>
                ))}
            </div>
        </PlanSectionCard>
    );
}

function Unequipped({ operationId, state, onRetry }: { operationId: string; state: ReadState<Awaited<ReturnType<typeof fetchOpKit>>>; onRetry: () => void }) {
    // The names on the kit Pager: page 1 is the read's, a later page the same read past the last name; a new answer starts
    // the pages again from its own first page.
    const first = state.status === 'ok' ? { rows: state.data.rows, next: state.data.next } : null;
    const pages = useRecordPages<OpKitMember, number>(first, (cursor) => fetchOpKit(operationId, cursor), state.status === 'ok' ? state.at : null);
    // A new page of names takes the focus at its top, and brings it into view (PageTop, the kit Pager's focusRef).
    const namesRef = useRef<HTMLHeadingElement | null>(null);
    if (state.status === 'loading') {
        // The count and the names wait in the kit skeleton (the line and the names under it), never a "Loading" in their place.
        return <SkeletonRows rows={2} ragged bar="h-3" label="Loading who is still unequipped" delay={SKELETON_DELAY_MS} data-testid="stores-unequipped" />;
    }
    if (state.status !== 'ok') {
        return (
            <p className="text-ink-2" data-testid="stores-unequipped">
                <span className="font-semibold text-ink">Still unequipped: </span>Unavailable
                <ActionButton variant="link" size="sm" className="ml-2 max-md:min-h-11" onClick={onRetry}>Try again</ActionButton>
            </p>
        );
    }
    const { data } = state;
    const named = pages.rows.filter((m) => !m.onIssue);
    // op_kit lists the unequipped first (lib/db/opKit.ts), so once every unequipped name has been read the pages after it
    // hold only members on issue: Next stops there, never a step to a page with no names. A page ahead already read stays
    // a step away.
    const namesRead = pages.readRows.reduce((n, m) => (m.onIssue ? n : n + 1), 0);
    const paged = pages.page < pages.readPages || namesRead < data.unequipped ? pages : { ...pages, hasOlder: false };
    return (
        <div className="min-w-0" data-testid="stores-unequipped">
            <p className="text-ink-2">
                <span className="font-semibold text-ink">Still unequipped: </span>
                {data.total === 0 ? 'Nobody on the roster yet' : <span className="font-mono text-[12.5px] tabular-nums">{grouped(data.unequipped)} of {grouped(data.total)}</span>}
            </p>
            <PageTop headRef={namesRef} shown={cursorPaged(paged)}>{`Still unequipped, page ${paged.page}`}</PageTop>
            {named.length > 0 && (
                <ul key={pages.page} className="mt-2 flex flex-wrap gap-x-3 gap-y-1.5" data-testid="stores-unequipped-names">
                    {named.map((m) => (
                        <li key={m.id} className="min-w-0"><MemberChip userId={m.id} person={{ id: m.id, name: m.name, avatarUrl: m.avatarUrl }} density="inline" /></li>
                    ))}
                </ul>
            )}
            {pages.status === 'error' && (
                <p className="mt-1.5 text-ink-2" data-testid="stores-unequipped-more-unavailable">
                    Couldn&apos;t read more names.
                    <ActionButton variant="link" size="sm" className="ml-2 max-md:min-h-11" onClick={pages.retry}>Try again</ActionButton>
                </p>
            )}
            <CursorPager pages={paged} noun="names" nounOne="name" words="pages" label="Pages of names still unequipped" focusRef={namesRef} className="mt-2" />
        </div>
    );
}
