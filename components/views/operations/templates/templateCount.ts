import type { ListMeta } from '../../../../types';
import { isKnownComplete } from '../../../../lib/listMeta';

/**
 * How many templates there are, in figures. The list is read to a cap (OPERATION_TEMPLATES_CAP), so the count held is the
 * count only where its window held them all; otherwise it is "N+" (the read reached its cap, or could not say).
 */
export function templateCountOf(held: number, meta: ListMeta | null | undefined): string {
    const n = held.toLocaleString('en-GB');
    return isKnownComplete(meta) ? n : `${n}+`;
}
