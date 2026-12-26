import type { FleetHangarCan, FleetHull } from '../../../../types';

/** My hangar's row controls, by the read's per-row `can` only (pure). */
export type RowDialog = 'claim' | 'condition' | 'berth' | 'retire';

export type MenuItem = { key: RowDialog; label: string; risk?: boolean };

/**
 * The row's menu, from the read's flags only: condition and berth (reportOrMove), retire. A hull is lent, and comes
 * back, from its record and Out on loan.
 */
export function rowMenu(hull: Pick<FleetHull, 'condition' | 'archived'>, can: FleetHangarCan | null): MenuItem[] {
    if (!can || hull.archived) return [];
    const out: MenuItem[] = [];
    if (can.reportOrMove) {
        out.push({ key: 'condition', label: hull.condition === 'flyable' ? 'Report damage' : 'Set the condition' });
        out.push({ key: 'berth', label: 'Move berth' });
    }
    if (can.retire) out.push({ key: 'retire', label: 'Retire from the register', risk: true });
    return out;
}
