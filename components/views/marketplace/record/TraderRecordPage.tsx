import React, { useMemo } from 'react';
import { useNavActions } from '../../../../contexts/useNavActions';
import { MARKETPLACE_NAV } from '../../../../lib/moduleNav';
import { PageBar } from '../../../shared/ui';
import TradingRecordPage from './TradingRecordPage';
import type { TraderOf } from './recordModel';
import PageBody from '../../../shared/ui/surface/PageBody';

/**
 * Another trader's Trading record as a record page (v15's trader profile, opened from a listing and from each side of a
 * contract, now on the v16 read); `&seller=<listing>` is the seller of that listing, `&counterparty=<contract>` the other side
 * of that contract. The read is asked by that listing or contract, never by a member id (the server answers the face it may, a
 * member of another org the guest label). The kit PageBar, crumbs only: Marketplace, the listing or the contract it was opened
 * from, the Trading record.
 */
export default function TraderRecordPage({ through, id }: { through: 'seller' | 'counterparty'; id: string }) {
    const { openMarketplace } = useNavActions();
    const of: TraderOf = useMemo(() => (through === 'seller' ? { listingId: id } : { contractId: id }), [through, id]);
    const crumbs = [
        { label: MARKETPLACE_NAV.label, onClick: () => openMarketplace('listings') },
        through === 'seller'
            ? { label: 'The listing', onClick: () => openMarketplace(null, { record: { kind: 'listing', id } }) }
            : { label: 'The contract', onClick: () => openMarketplace(null, { record: { kind: 'contract', id } }) },
        { label: 'Trading record' },
    ];
    return (
        <div className="flex h-full flex-col overflow-hidden bg-ground" data-testid="trader-record-page" data-trader-through={through}>
            <PageBar icon={MARKETPLACE_NAV.icon} crumbs={crumbs} pageGutter />
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden custom-scrollbar">
                <PageBody className="py-5">
                    <TradingRecordPage of={of} />
                </PageBody>
            </div>
        </div>
    );
}
