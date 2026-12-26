import { describe, it, expect } from 'vitest';
import { ALL_NAV_ITEMS, OFF_SIDEBAR_PLACES } from '../lib/navManifest';
import { HELP_ANSWER_ENTRIES } from '../lib/help/answerIds';
import { noteForView, noteOn, type HowItWorksNote, type NoteGate } from '../lib/help/howItWorksNotes';

// =============================================================================
// The How it works note each screen's Help here draws. Every sidebar place, every place off it and every screen an answer
// names is walked, for a member and for a Client, against the note its module's card is. A new view fails here until it is
// given its note (or none).
// =============================================================================

/** [a member's note, a Client's note]; null where the screen is no module's. */
const EXPECTED: Record<string, readonly [HowItWorksNote | null, HowItWorksNote | null]> = {
    // dispatch-6: a Client's Home and requests read no card; their requests are answers.
    dashboard: ['staff-home', null],
    requests: ['dispatch', null],
    'request-detail': ['dispatch', null],
    dispatch: ['dispatch', 'dispatch'],
    operations: ['operations', 'operations'],
    'operation-detail': ['operations', 'operations'],
    'radio-control': ['radio', 'radio'],
    broadcasts: ['admin', 'admin'],
    admin: ['admin', 'admin'],
    roster: ['personnel', 'personnel'],
    'org-chart': ['personnel', 'personnel'],
    'people-ops': ['personnel', 'personnel'],
    me: ['personnel', 'personnel'],
    academy: ['academy', 'academy'],
    alliances: ['alliances', 'alliances'],
    fleet: ['logistics', 'logistics'],
    logistics: ['logistics', 'logistics'],
    quartermaster: ['logistics', 'logistics'],
    finances: ['trade', 'trade'],
    marketplace: ['trade', 'trade'],
    government: ['government', 'government'],
    intel: ['intel', 'intel'],
    wiki: ['wiki', 'wiki'],
    'external-tools': ['wiki', 'wiki'],
    account: ['notifications', 'notifications'],
    help: [null, null],
    status: [null, null],
    // Its own card (it reads every module's dated rows); noteOn keeps it from a Client.
    week: ['week', 'week'],
};

const VIEWS = [...new Set([
    ...ALL_NAV_ITEMS.map((i) => i.view),
    ...OFF_SIDEBAR_PLACES.map((i) => i.view),
    ...HELP_ANSWER_ENTRIES.flatMap((a) => a.screens),
])];

describe('the How it works note for every screen', () => {
    it('walks every sidebar place, every place off it and every screen an answer names', () => {
        expect([...VIEWS].sort()).toEqual(Object.keys(EXPECTED).sort());
    });

    it.each(VIEWS)('%s draws its module\'s note', (view) => {
        const [member, client] = EXPECTED[view] ?? [undefined, undefined];
        expect(noteForView(view, false)).toBe(member);
        expect(noteForView(view, true)).toBe(client);
    });

    it("a record a place lights (its alsoActive) reads the place's card: the old People Ops addresses, an event, the comms log", () => {
        const off: string[] = [];
        for (const item of [...ALL_NAV_ITEMS, ...OFF_SIDEBAR_PLACES]) {
            for (const alias of item.alsoActive ?? []) {
                if (noteForView(alias, false) !== noteForView(item.view, false)) off.push(`${alias} (${item.view})`);
            }
        }
        expect(off).toEqual([]);
        expect(noteForView('comms-log', false)).toBe('radio');
    });

    it('a module\'s list and its records read the same card (the list is no prefix of itself plus a hyphen)', () => {
        expect(noteForView('operations', false)).toBe(noteForView('operation-new', false));
        expect(noteForView('alliances', false)).toBe('alliances');
    });
});

// A Blueprints page reads the logistics card, so the card is on while Blueprints is, even with nothing else on.
describe('the logistics note is on for Blueprints', () => {
    const gate = (on: readonly string[], isClient = false): NoteGate => ({
        isClient, moduleOn: (k) => on.includes(k), governmentsEnabled: false, canOpenConsole: false, marketplaceOpen: false,
    });

    it('an org with only Blueprints on draws it; with nothing of Logistics on it does not', () => {
        expect(noteForView('blueprints-craftable', false)).toBe('logistics');
        expect(noteOn('logistics', gate(['blueprints']))).toBe(true);
        expect(noteOn('logistics', gate([]))).toBe(false);
    });

    it('never for a Client (by the Client role id), Blueprints on or not', () => {
        expect(noteOn('logistics', gate(['blueprints', 'quartermaster'], true))).toBe(false);
    });
});
