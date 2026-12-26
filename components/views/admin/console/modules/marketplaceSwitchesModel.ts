// Admin › Modules' Marketplace row, the pure parts: each switch states what it commits the org to, never what it is. No
// React: tests/marketplaceSwitches.test.tsx drives the row.

import { moduleOn, switchOn } from '../../../../../lib/modules';
import type { SettingConsequence } from '../../../../shared/ui';

type Features = Parameters<typeof moduleOn>[0];

/** "Marketplace is on" (1l): the module's own row, in place of the registry's `does` on this page alone. */
export const MARKETPLACE_ON_WORDS = 'Members can list and contract with each other. Nothing touches org assets or org money.';

export interface MarketplaceSwitchWords {
    flag: 'barter_enabled' | 'org_selling';
    name: string;
    explainer: string;
    consequence: SettingConsequence;
}

/** The switches inside the row, each with the commitment it makes. */
export const MARKETPLACE_SWITCH_WORDS: readonly MarketplaceSwitchWords[] = Object.freeze([
    {
        flag: 'barter_enabled',
        name: 'Accept part-trade in goods',
        explainer: 'Listings can ask for items as well as aUEC. Those items are on trust, and badged as such.',
        consequence: { audience: 'Everyone who can list or offer', gains: 'part-trade in goods' },
    },
    {
        flag: 'org_selling',
        name: 'The org can trade as itself',
        explainer: 'This commits org assets. Members whose role may sell for the org can put warehouse stock, armoury surplus and workshop output on the market, and money from those sales lands in the treasury.',
        consequence: {
            audience: 'Anyone whose role may sell for the org',
            gains: "the org's stock and builds on the market",
            alsoTrue: 'It needs Finances on and a treasury account for the sales. Contracts under way finish whichever way it is set.',
        },
    },
]);

/**
 * What a switch shows: whether it is IN EFFECT (lib/modules.ts switchOn: Marketplace on, its own flag, every module it needs).
 * Org selling's flag is kept while Finances is off and reads off until Finances is back, so it shows off then; the row says
 * why (`heldOffBy`), and turning it on asks the server, which refuses in its own words.
 */
export const switchShown = (features: Features, flag: MarketplaceSwitchWords['flag']): boolean => switchOn(features, 'marketplace', flag);

/** Org selling stored on but read off because Finances is off: the line under the switch. */
export function heldOffBy(features: Features): string | null {
    const stored = (features?.marketplace as Record<string, unknown> | undefined)?.org_selling === true;
    return stored && !moduleOn(features, 'finances') ? 'Finances is off, so the org is not trading as itself.' : null;
}

/** The default account for the org's sales, as stored (an id), or null. */
export function defaultAccountOf(features: Features): number | null {
    const v = (features?.marketplace as Record<string, unknown> | undefined)?.default_account_id;
    return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
}

/**
 * The account picker (1l) is drawn for a viewer who may read the treasury's accounts (`finance:list_accounts`, finance:view,
 * Finances on). Anyone else is told whether one is chosen; the server decides a save that needs one, in its words.
 */
export const accountPickerShown = (has: (perm: string) => boolean, features: Features): boolean => has('finance:view') && moduleOn(features, 'finances');

export const accountLine = (chosen: number | null): string => (chosen === null ? 'No treasury account is chosen for the org\'s sales.' : 'Sales are paid into the account chosen for them.');
