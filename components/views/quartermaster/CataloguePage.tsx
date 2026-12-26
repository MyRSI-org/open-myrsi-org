import React, { useState } from 'react';
import type { QmCatalogItem } from '../../../types';
import type { QmCatalogStatus } from '../../../contexts/QuartermasterContext';
import { LogisticsBody } from '../logistics/LogisticsFrame';
import QmCatalogTab from './QmCatalogTab';
import type { QmPageProps } from './QuartermasterView';
import { QM_PAGE_VIEW } from './qmModel';

/**
 * The kit catalogue (qm:view to read, qm:admin to edit): the org's own items and a search over the platform's, on the
 * kit FilterBar, under Quartermaster's page tabs. Add an item is a header act (qm:admin). Its tab carries no count. The
 * list is the org's only once it has landed: until then it is being read, or it could not be.
 */
export default function CataloguePage({ can, catalog, status, onRefresh, onRetry, header, tabs }: QmPageProps & {
    catalog: QmCatalogItem[];
    status: QmCatalogStatus;
    onRefresh: () => void;
    onRetry: () => void;
}) {
    const [adding, setAdding] = useState(false);
    return (
        <>
            {header(QM_PAGE_VIEW.catalogue, {
                more: can.admin ? [{ key: 'add', label: 'Add an item', icon: 'fa-plus', onSelect: () => setAdding(true), testId: 'qm-catalogue-add-open' }] : undefined,
            })}
            <LogisticsBody tabs={tabs(QM_PAGE_VIEW.catalogue)}>
                <QmCatalogTab catalog={catalog} status={status} canAdmin={can.admin} onRefresh={onRefresh} onRetry={onRetry} adding={adding} onAdding={setAdding} />
            </LogisticsBody>
        </>
    );
}
