// v16 Events EB, patch day (1d): who decides, the offer's read and the figures' rows, for PatchDayCard.
import apiService from '../../../services/apiService';
import type { LogisticsEraFigures } from '../../../types';
import { grouped } from '../logistics/logisticsModel';
import { landPatchOffer, type PatchOffer } from './eventsModel';

/** Who decides an era: admin:data:era alone, never an office's or a tier's. */
export const PATCH_DAY_PERMISSION = 'admin:data:era';

/** The patch offer read: the offer or none; anything else is a failed read, never "no offer". */
export async function fetchPatchOffer(): Promise<PatchOffer | null> {
    const offer = landPatchOffer(await apiService.getStateSubset('patch_offer'));
    if (offer === undefined) throw new Error('patch_offer: not the read');
    return offer;
}

/** What a new era would change, on today's figures (019 logistics_era_counts): kit, stock, issuances, withdrawals, listings. */
export function patchFigureRows(f: LogisticsEraFigures): Array<{ what: string; figure: string }> {
    return [
        { what: 'Kit held by members', figure: `${grouped(f.kit_units)} ${f.kit_units === 1 ? 'item' : 'items'}` },
        { what: 'Stock in the stores', figure: f.scu > 0 ? `${grouped(f.scu)} SCU` : `${grouped(f.stock_units)} ${f.stock_units === 1 ? 'unit' : 'units'}` },
        { what: 'Open issuances, closed as wiped', figure: grouped(f.issuances) },
        { what: 'Open withdrawals, denied', figure: grouped(f.withdrawals) },
        { what: 'Stock-linked listings, paused', figure: grouped(f.listings) },
    ];
}
