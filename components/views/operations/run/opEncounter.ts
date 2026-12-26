import type { HydratedOperation } from '../../../../types';
import type { EncounterContext } from '../../intel/collection/LogSightingModal';

/**
 * What an operation hands the one encounter gesture: its place (the free-text location the op was planned at, else its
 * org location's name), said as the op's, and, from the debrief, when it happened (the op's end). No subject is
 * guessed: the ops log is free text, so the member says who.
 */
export function opEncounterContext(op: Pick<HydratedOperation, 'locationText' | 'location'>, occurredAt?: string | null): EncounterContext {
    const where = (op.locationText ?? '').trim() || op.location?.name?.trim() || '';
    return {
        ...(where ? { place: { text: where }, placeFrom: occurredAt ? 'From the op you were on' : 'From the op you are on' } : {}),
        ...(occurredAt ? { occurredAt } : {}),
    };
}

/**
 * The debrief card's line under its head: the op it files from, as the sheet will fill it in: its name, its place, and when
 * it ran ("21:00 to 22:40" in the reader's own clock). Each part only when the op has it; null when it has none of them.
 */
export function opEncounterLine(
    op: Pick<HydratedOperation, 'name' | 'locationText' | 'location' | 'activeStartTime' | 'activeEndTime'>,
    clock: (iso: string) => string,
): string | null {
    const name = (op.name ?? '').trim();
    const where = (op.locationText ?? '').trim() || op.location?.name?.trim() || '';
    const from = op.activeStartTime ? clock(op.activeStartTime) : '';
    const to = op.activeEndTime ? clock(op.activeEndTime) : '';
    const when = from && to ? `${from} to ${to}` : to ? `Ended ${to}` : from ? `From ${from}` : '';
    const parts = [name, where, when].filter((p) => p !== '');
    return parts.length > 0 ? parts.join(' · ') : null;
}
