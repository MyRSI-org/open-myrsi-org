import React from 'react';
import { TabStrip, type TabItem } from '../../../shared/ui';
import { withViewTransition } from '../../../../lib/motion';
import type { FleetShellApi } from '../shell/FleetShell';
import RepairsTab from './RepairsTab';
import LoansTab from './LoansTab';
import CoverTab from './CoverTab';

/**
 * Maintenance, a Fleet page for fleet staff (fleet:manage; hidden without it, never greyed, never a Client: fleetPages.ts
 * and the shell decide), its pages the kit TabStrip: Repairs, Loans and Cover. The tab rides the address
 * (`?view=fleet&page=maintenance&tab=repairs|loans|cover`, replaced in place; the bare `page=maintenance` is Repairs);
 * each tab reads only its own subsets while it is shown.
 */
export type MaintenanceTab = 'repairs' | 'loans' | 'cover';

const TABS: TabItem[] = [
    { key: 'repairs', label: 'Repairs' },
    { key: 'loans', label: 'Loans' },
    { key: 'cover', label: 'Cover' },
];

const tabOf = (v: unknown): MaintenanceTab => (v === 'loans' || v === 'cover' ? v : 'repairs');

export default function MaintenancePage({ shell }: { shell: FleetShellApi }) {
    const tab = tabOf(shell.query?.tab);
    const choose = (k: string) => withViewTransition(() => shell.setQuery?.({ tab: tabOf(k) }));
    return (
        <div className="px-4 py-5 md:px-6 md:py-6 flex flex-col gap-5" data-testid="fleet-page-maintenance" data-maintenance-tab={tab}>
            <TabStrip items={TABS} value={tab} onChange={choose} idPrefix="maintenance" aria-label="Maintenance" data-testid="maintenance-tabs" />
            <div role="tabpanel" id="maintenance-panel" aria-labelledby={`maintenance-tab-${tab}`} className="flex flex-col gap-5"
                style={{ viewTransitionName: 'fleet-maintenance' } as React.CSSProperties}>
                {tab === 'cover' ? <CoverTab shell={shell} /> : tab === 'loans' ? <LoansTab shell={shell} /> : <RepairsTab shell={shell} />}
            </div>
        </div>
    );
}
