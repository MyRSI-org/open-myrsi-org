// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { canOpenPage, consolePage } from '../lib/adminConsole/pages';
import { canOpenConsolePage } from '../lib/navManifest';
import { NEVER_OFFICE_GRANTABLE } from '../lib/officeGrants';
import {
    CHOSEN, ON_THE_LIST, PERMISSIONS, NAMED_TAG, apexAfter, countWords, isGrantableName, landChange, mayHandOut, namedState, namesTurnedOn, officeOfItem, officeOffer,
    policyChanged, releaseOffer, turnOnRefused,
} from '../components/views/admin/console/structure/officeGrants/officeGrantsModel';
import type { CataloguedPermission, OfficeGrantsEditorRead } from '../lib/officeGrantContracts';

// =============================================================================
// What offices carry: the page's gate and the rules for what it OFFERS (pure). Each rule mirrors a server rule so
// nobody is shown a choice the save would refuse; the server stays the guard (tests/officeGrantReads*.test.ts,
// tests/officeGrantPolicyWriter.test.ts, tests/officeGrantsDelegation.test.ts).
// =============================================================================

const on = () => true;
const off = () => false;

describe('the page’s gate', () => {
    it('opens on admin:config:roles OR gov:admin while Government is on; never on anything else', () => {
        expect(consolePage('structure.office_grants')).toMatchObject({ area: 'structure', module: 'government', anyOf: ['admin:config:roles', 'gov:admin'], moduleWaivedFor: ['admin:config:roles'] });
        expect(canOpenPage(['admin:config:roles'], 'structure.office_grants', on)).toBe(true);
        expect(canOpenPage(['gov:admin'], 'structure.office_grants', on)).toBe(true);
        for (const held of [['gov:manage'], ['gov:view', 'gov:electoral_officer'], ['admin:access'], []]) {
            expect(canOpenPage(held, 'structure.office_grants', on), held.join(',')).toBe(false);
            expect(canOpenPage(held, 'structure.office_grants', off), held.join(',')).toBe(false);
        }
    });

    it('With Government off it opens for the owner of the switch (to turn it off before Government is back), never for gov:admin alone', () => {
        expect(canOpenPage(['admin:config:roles'], 'structure.office_grants', off)).toBe(true);
        expect(canOpenPage(['gov:admin', 'admin:config:roles'], 'structure.office_grants', off)).toBe(true);
        expect(canOpenPage(['gov:admin'], 'structure.office_grants', off)).toBe(false);
        const ctx = (perms: string[], governmentsEnabled: boolean) => ({ hasPermission: (p: string) => perms.includes(p), isClient: false, features: {}, governmentsEnabled });
        expect(canOpenConsolePage('structure.office_grants', ctx(['admin:config:roles'], false) as never)).toBe(true);
        expect(canOpenConsolePage('structure.office_grants', ctx(['gov:admin'], false) as never)).toBe(false);
        // The waiver is this page's alone: the Government page itself still needs the module.
        expect(canOpenPage(['gov:admin', 'admin:config:roles'], 'structure.government', off)).toBe(false);
        // Never a Client, Government on or off.
        expect(canOpenConsolePage('structure.office_grants', { ...ctx(['admin:config:roles'], false), isClient: true } as never)).toBe(false);
    });

    it('never a Client, by the Client role, whatever the role holds', () => {
        const ctx = (isClient: boolean) => ({ hasPermission: () => true, isClient, features: {}, governmentsEnabled: true });
        expect(canOpenConsolePage('structure.office_grants', ctx(false) as never)).toBe(true);
        expect(canOpenConsolePage('structure.office_grants', ctx(true) as never)).toBe(false);
    });
});

describe('what may be handed out (the delegation rule, as an offer)', () => {
    const roleHolds = { editorIsAdmin: false, roleGrants: new Set(['qm:manage', 'admin:config:roles', 'gov:elected_official']) };
    const admin = { editorIsAdmin: true, roleGrants: new Set<string>() };

    it('never a never-grantable or retired name, whoever asks', () => {
        for (const n of [...NEVER_OFFICE_GRANTABLE, 'gov:elected_official', 'gov:issue_orders']) {
            expect(isGrantableName(n), n).toBe(false);
            expect(mayHandOut(n, admin), n).toBe(false);
            expect(mayHandOut(n, roleHolds), n).toBe(false);
        }
    });

    it('the system Admin role (by id) may hand out any grantable name; anyone else only what their ROLE holds; unknown grants offer nothing', () => {
        expect(mayHandOut('warehouse:manage', admin)).toBe(true);
        expect(mayHandOut('qm:manage', roleHolds)).toBe(true);
        expect(mayHandOut('warehouse:manage', roleHolds)).toBe(false);
        expect(mayHandOut('qm:manage', { editorIsAdmin: false, roleGrants: null })).toBe(false);
    });

    it('the released list’s picker: what is on the list (to take away), plus what this editor may hand out', () => {
        const cat: CataloguedPermission[] = ['qm:manage', 'warehouse:manage', 'intel:view', 'admin:config:roles', 'gov:elected_official']
            .map((name) => ({ name, label: null, category: null }));
        expect(releaseOffer(cat, ['intel:view'], roleHolds).map((p) => p.name)).toEqual(['qm:manage', 'intel:view']);
        expect(releaseOffer(cat, [], admin).map((p) => p.name)).toEqual(['qm:manage', 'warehouse:manage', 'intel:view']);
    });

    it('turning offices on counts every released name it turns on; the ones this editor lacks are said before the save', () => {
        const stored = { grantsEnabled: false, released: ['qm:manage', 'warehouse:manage'] };
        const draft = { grantsEnabled: true, released: ['qm:manage', 'warehouse:manage'] };
        expect(namesTurnedOn(stored, draft)).toEqual(['qm:manage', 'warehouse:manage']);
        expect(turnOnRefused(stored, draft, roleHolds)).toEqual(['warehouse:manage']);
        // Switched on already: only a newly released name turns on; taking one away or switching off is open.
        expect(namesTurnedOn({ ...stored, grantsEnabled: true }, { grantsEnabled: true, released: ['qm:manage'] })).toEqual([]);
        expect(turnOnRefused(draft, { grantsEnabled: false, released: [] }, roleHolds)).toEqual([]);
        expect(policyChanged(stored, { grantsEnabled: false, released: ['warehouse:manage', 'qm:manage'] })).toBe(false);
    });
});

const NO_POWERS = { elected: false, propose: false, vote: false, veto: false, call: false, issue: false };

describe('counts say what is there', () => {
    it('"5 on the list", "1 permission", "3 chosen"; the cap only within 5 of it', () => {
        expect(countWords(5, 64, ON_THE_LIST)).toBe('5 on the list');
        expect(countWords(59, 64, ON_THE_LIST)).toBe('59 of 64 on the list');
        expect(countWords(1, 32, PERMISSIONS)).toBe('1 permission');
        expect(countWords(0, 32, PERMISSIONS)).toBe('0 permissions');
        expect(countWords(28, 32, PERMISSIONS)).toBe('28 of 32 permissions');
        expect(countWords(3, 64, CHOSEN)).toBe('3 chosen');
        expect(countWords(64, 64, CHOSEN)).toBe('64 of 64 chosen');
    });
});

describe('one office', () => {
    const editor: OfficeGrantsEditorRead = {
        grantsEnabled: true, governmentOn: true,
        released: [{ name: 'qm:manage', label: 'Run the armoury', category: null }, { name: 'intel:view', label: null, category: null }],
        branches: [{ id: 1, name: 'Executive', offices: [{ id: 10, name: 'QM', icon: null, named: ['qm:manage', 'fleet:manage'], apex: true, apexByPowers: false, powers: NO_POWERS }] }],
        unbranched: [{ id: 12, name: 'Herald', icon: null, named: [], apex: false, apexByPowers: false, powers: NO_POWERS }],
        labels: {}, saturated: false,
    };

    it('offers only released names not on it already, and only what this editor may hand out', () => {
        expect(officeOffer(editor, ['qm:manage'], { editorIsAdmin: true, roleGrants: null }).map((p) => p.name)).toEqual(['intel:view']);
        expect(officeOffer(editor, [], { editorIsAdmin: false, roleGrants: new Set(['qm:manage']) }).map((p) => p.name)).toEqual(['qm:manage']);
    });

    it('a named permission gives (released, grants on), waits (released, grants off), or gives nothing (not released)', () => {
        expect(namedState('qm:manage', editor)).toBe('gives');
        expect(namedState('fleet:manage', editor)).toBe('not_released');
        expect(namedState('qm:manage', { ...editor, governmentOn: false })).toBe('off');
        expect(namedState('qm:manage', { ...editor, grantsEnabled: false })).toBe('off');
    });

    it('A never-grantable name a legacy office carries says it can never be given (every save refuses it until it is off)', () => {
        for (const n of NEVER_OFFICE_GRANTABLE) {
            expect(namedState(n, editor), n).toBe('never');
            // Even if a stale released list named it.
            expect(namedState(n, { ...editor, released: [...editor.released, { name: n, label: null, category: null }] }), n).toBe('never');
        }
        expect(NAMED_TAG.never.words).toBe('Can never be given: take it off to save');
        // The office record's own words for a permission that gives, and one that does not.
        expect(NAMED_TAG.gives.words).toBe('In force');
        expect(NAMED_TAG.off.words).toBe('Not in force');
    });

    it('naming a grantable permission makes a seat with power; naming none never lowers one its powers make', () => {
        expect(apexAfter({ apexByPowers: false }, [])).toBe(false);
        expect(apexAfter({ apexByPowers: false }, ['qm:manage'])).toBe(true);
        expect(apexAfter({ apexByPowers: false }, ['gov:elected_official'])).toBe(false);
        expect(apexAfter({ apexByPowers: true }, [])).toBe(true);
    });

    it('One office\'s preview lands with a seat count, or with null when who holds it could not be told (never 0)', () => {
        const base = { officeId: 10, live: true, members: [], saturated: true };
        expect(landChange({ ...base, seated: null })?.seated).toBeNull();
        expect(landChange({ ...base, seated: 2 })?.seated).toBe(2);
        expect(landChange({ ...base, seated: '2' })).toBeNull();
        expect(landChange({ ...base })).toBeNull();
    });

    it('an address item names an office only when it is a positive id the read lists', () => {
        expect(officeOfItem(editor, '10')?.name).toBe('QM');
        expect(officeOfItem(editor, '12')?.name).toBe('Herald');
        for (const item of [null, '99', '0', '-1', '1e3', 'abc', '10 ']) expect(officeOfItem(editor, item), String(item)).toBeNull();
    });
});
