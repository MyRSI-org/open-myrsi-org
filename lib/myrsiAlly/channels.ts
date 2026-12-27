import type { AllyChannels } from './types.js';

/** What we share with an org on myrsi.org, from the row. Only the switches there are, and only `true` is on. */
export function allyChannels(raw: unknown): AllyChannels {
    const from = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return { reports: from.reports === true, warrants: from.warrants === true, bulletins: from.bulletins === true, places: from.places === true, operations: from.operations === true };
}
