import type { EraConfirmRow } from '../../../shared/ui';
import type { LogisticsEraFigures } from '../../../../types';
import { grouped } from '../logisticsModel';

const plural = (n: number, one: string, many: string): string => `${grouped(n)} ${n === 1 ? one : many}`;

/** "You hold 312 kit items and 11,480 SCU": what the rebuild list starts from, from the live figures. */
export function holdingLine(f: LogisticsEraFigures): string | undefined {
    const parts: string[] = [];
    if (f.kit_units > 0) parts.push(plural(f.kit_units, 'kit item', 'kit items'));
    if (f.scu > 0) parts.push(`${grouped(f.scu)} SCU`);
    else if (f.stock_units > 0) parts.push(plural(f.stock_units, 'unit of stock', 'units of stock'));
    return parts.length > 0 ? `Current stock: ${parts.join(' and ')}` : undefined;
}

/** The confirm's three rows from the live figures (019 logistics_era_counts): zeroed, kept, handed over. */
export function eraRows(f: LogisticsEraFigures): EraConfirmRow[] {
    const zero: string[] = [];
    if (f.kit_lines > 0) zero.push(plural(f.kit_lines, 'kit line', 'kit lines'));
    if (f.scu > 0) zero.push(`${grouped(f.scu)} SCU`);
    else if (f.stock_lines > 0) zero.push(plural(f.stock_lines, 'stock line', 'stock lines'));
    const kept: string[] = [];
    if (f.issuances > 0) kept.push(`${plural(f.issuances, 'open issuance closes', 'open issuances close')} as wiped`);
    if (f.withdrawals > 0) kept.push(`${plural(f.withdrawals, 'open withdrawal is', 'open withdrawals are')} denied`);
    if (f.listings > 0) kept.push(`${plural(f.listings, 'stock-linked listing pauses', 'stock-linked listings pause')}`);
    return [
        {
            tone: 'risk',
            icon: 'fa-arrow-down-long',
            title: zero.length > 0 ? `${zero.join(' and ')} to zero` : 'No stock to zero',
            detail: zero.length > 0 ? 'One ledger entry per line, reason: wipe' : undefined,
        },
        { tone: 'ok', icon: 'fa-shield-halved', title: 'Q-Records, places, catalogue and levels kept', detail: kept.length > 0 ? kept.join(' · ') : undefined },
        { tone: 'neutral', icon: 'fa-list-check', title: 'Rebuild list generated from stock levels', detail: holdingLine(f) },
    ];
}

