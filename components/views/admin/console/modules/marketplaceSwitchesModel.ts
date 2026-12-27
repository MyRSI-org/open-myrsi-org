// Admin › Modules' Marketplace row, the pure parts: each switch states what it commits the org to, never what it is. No
// React: tests/marketplaceSwitches.test.tsx drives the row.

import { moduleOn, switchOn } from '../../../../../lib/modules';
import type { SettingConsequence } from '../../../../shared/ui';

type Features = Parameters<typeof moduleOn>[0];

/** "Marketplace is on" (1l): the module's own row, in place of the registry's `does` on this page alone. */
export const MARKETPLACE_ON_WORDS = 'Member listings and contracts. Org assets and money are not involved.';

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
        name: 'Part-trade',
        explainer: 'Listings can ask for items as well as aUEC. Items are on trust and badged.',
        consequence: { audience: 'Members who can list or offer', gains: 'part-trade' },
    },
    {
        flag: 'org_selling',
        name: 'Org trading',
        explainer: 'Members with selling rights can list warehouse stock, armoury surplus and workshop output. Proceeds go to the treasury.',
        consequence: {
            audience: 'Members who can sell for the org',
            gains: "org listings",
            alsoTrue: 'Requires Finances and a treasury account. Contracts under way still finish.',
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
    return stored && !moduleOn(features, 'finances') ? 'Finances is off, so org trading is off.' : null;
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

export const accountLine = (chosen: number | null): string => (chosen === null ? 'No sales account set.' : 'Sales account set.');
