// lib/caseAccess.ts: the subject outranks every permission, the override never covers a party, break glass, the
// Restricted row and Sealed withheld, recusal capping every reader, the ban-appeal reader. Each rule's test was
// proved red with the rule undone.
import { describe, it, expect } from 'vitest';
import { caseAccess, type CaseAccessRow, type CaseViewer } from '../lib/caseAccess';
import type { RecusalReason } from '../lib/recusal';

const ME = 7;
const EVERYTHING = ['hr:admin', 'hr:recruiter', 'hr:case:break_glass', 'hr:case:override_recusal', 'admin:user:ban', 'admin:access'];
const viewer = (over: Partial<CaseViewer> = {}): CaseViewer => ({
    userId: ME, permissions: ['hr:recruiter'], isClient: false, departed: false, access: null, brokeGlass: false, overrode: false, recusal: [], ...over,
});
const row = (over: Partial<CaseAccessRow> = {}): CaseAccessRow => ({
    kind: 'conduct', sensitivity: 'routine', ownerId: null, subjectUserId: 50, applicantUserId: null, complainantUserId: null,
    outcome: null, ...over,
});
const CHAIN: RecusalReason[] = [{ code: 'commands_subject', unitId: 3 }];
const at = (v: CaseViewer, r: CaseAccessRow) => { const a = caseAccess(v, r); return `${a.level}${a.canWrite ? '+w' : ''}`; };

describe('the subject outranks every permission', () => {
    it('the subject reads none, holding everything, owning it, on its list, after break glass and an override', () => {
        const all = viewer({ permissions: EVERYTHING, access: { canWrite: true }, brokeGlass: true, overrode: true });
        for (const tier of ['routine', 'restricted', 'sealed'] as const) {
            expect(caseAccess(all, row({ subjectUserId: ME, ownerId: ME, sensitivity: tier }))).toEqual({ level: 'none', canWrite: false, why: 'subject' });
        }
    });
    it("an application's applicant is its subject", () => {
        const all = viewer({ permissions: EVERYTHING, access: { canWrite: true } });
        expect(caseAccess(all, row({ kind: 'application', subjectUserId: null, applicantUserId: ME })).why).toBe('subject');
    });
    it('the appellant of a ban appeal reads none of it, holding admin:user:ban', () => {
        expect(caseAccess(viewer({ permissions: ['admin:user:ban'] }), row({ kind: 'ban_appeal', subjectUserId: ME })).level).toBe('none');
    });
});

describe('a Client or a departed member reads no case', () => {
    it('holding everything, owning it, on its list, after break glass: none', () => {
        const all = { permissions: EVERYTHING, access: { canWrite: true }, brokeGlass: true, overrode: true };
        for (const tier of ['routine', 'restricted', 'sealed'] as const) {
            const r = row({ ownerId: ME, sensitivity: tier, outcome: 'referred_command' });
            expect(caseAccess(viewer({ ...all, isClient: true }), r)).toEqual({ level: 'none', canWrite: false, why: 'client' });
            expect(caseAccess(viewer({ ...all, departed: true }), r)).toEqual({ level: 'none', canWrite: false, why: 'departed' });
        }
    });
});

describe('the override never covers a party', () => {
    it('the complainant who reads casework is withheld, override or not', () => {
        const v = viewer({ permissions: EVERYTHING, overrode: true, recusal: [{ code: 'complainant' }] });
        expect(caseAccess(v, row({ complainantUserId: ME }))).toEqual({ level: 'withheld', canWrite: false, why: 'party' });
    });
    it("the complainant is a party from the case's own column, even if recusal was not passed", () => {
        expect(caseAccess(viewer({ permissions: EVERYTHING, overrode: true }), row({ complainantUserId: ME })).why).toBe('party');
    });
    it('an override lifts a non-party recusal, keeping the reader level it lifts', () => {
        const v = viewer({ permissions: ['hr:recruiter', 'hr:case:override_recusal'], overrode: true, recusal: CHAIN });
        expect(caseAccess(v, row())).toEqual({ level: 'full', canWrite: true, why: 'override' });
        expect(at(v, row({ sensitivity: 'restricted' })), 'the override opens no tier').toBe('row');
    });
    it('an override row without the permission, or the permission without the row, lifts nothing', () => {
        expect(caseAccess(viewer({ overrode: true, recusal: CHAIN }), row()).why).toBe('recused');
        expect(caseAccess(viewer({ permissions: ['hr:recruiter', 'hr:case:override_recusal'], recusal: CHAIN }), row()).why).toBe('recused');
    });
});

describe('recusal caps every reader at withheld', () => {
    it('owner, access list, caseworker, ban reader and break glass, each recused, are withheld', () => {
        const recused = { recusal: CHAIN };
        expect(at(viewer({ ...recused }), row({ ownerId: ME }))).toBe('withheld');
        expect(at(viewer({ ...recused, access: { canWrite: true } }), row())).toBe('withheld');
        expect(at(viewer({ ...recused }), row())).toBe('withheld');
        expect(at(viewer({ ...recused, permissions: ['admin:user:ban'] }), row({ kind: 'ban_appeal', sensitivity: 'restricted' }))).toBe('withheld');
        expect(at(viewer({ ...recused, permissions: ['hr:case:break_glass'], brokeGlass: true }), row({ sensitivity: 'sealed' }))).toBe('withheld');
    });
    it('a recused member who reads nothing still reads nothing', () => {
        expect(at(viewer({ permissions: [], recusal: CHAIN }), row())).toBe('none');
    });
});

describe('break glass', () => {
    it('opens a sealed case read only', () => {
        const v = viewer({ permissions: ['hr:recruiter', 'hr:case:break_glass'], brokeGlass: true });
        expect(caseAccess(v, row({ sensitivity: 'sealed' }))).toEqual({ level: 'full', canWrite: false, why: 'break_glass' });
    });
    it('the permission alone opens nothing: the act does', () => {
        expect(at(viewer({ permissions: ['hr:recruiter', 'hr:case:break_glass'] }), row({ sensitivity: 'sealed' }))).toBe('withheld');
        expect(at(viewer({ permissions: ['hr:case:break_glass'] }), row({ sensitivity: 'sealed' }))).toBe('none');
    });
    it('the read lasts only while they hold the permission: the glass row alone opens nothing', () => {
        // A member who broke glass and then lost hr:case:break_glass (a demotion, a lapsed office) reads what their other
        // paths give, never the case in full.
        expect(at(viewer({ permissions: [], brokeGlass: true }), row({ sensitivity: 'sealed' }))).toBe('none');
        expect(at(viewer({ permissions: [], brokeGlass: true }), row({ sensitivity: 'restricted' }))).toBe('none');
        expect(at(viewer({ permissions: ['hr:recruiter'], brokeGlass: true }), row({ sensitivity: 'sealed' }))).toBe('withheld');
        expect(at(viewer({ permissions: ['hr:recruiter'], brokeGlass: true }), row({ sensitivity: 'restricted' }))).toBe('row');
        // The read-only list row break glass wrote (lib/db/hrCases.ts breakGlass) opens nothing without it either.
        expect(at(viewer({ permissions: [], brokeGlass: true, access: { canWrite: false } }), row({ sensitivity: 'sealed' }))).toBe('none');
        expect(at(viewer({ brokeGlass: true, access: { canWrite: false } }), row({ sensitivity: 'sealed' }))).toBe('withheld');
        // Still held, the same rows read it as before.
        expect(at(viewer({ permissions: ['hr:case:break_glass'], brokeGlass: true, access: { canWrite: false } }), row({ sensitivity: 'sealed' }))).toBe('full');
        // A writable list row is never break glass's: it stands on its own.
        expect(at(viewer({ permissions: [], brokeGlass: true, access: { canWrite: true } }), row({ sensitivity: 'sealed' }))).toBe('full+w');
        // A read-only list row of a member who never broke glass stands too.
        expect(at(viewer({ permissions: [], access: { canWrite: false } }), row({ sensitivity: 'sealed' }))).toBe('full');
    });
    it('a case referred to command is open to the break-glass holders, to decide', () => {
        const v = viewer({ permissions: ['hr:case:break_glass'] });
        expect(caseAccess(v, row({ sensitivity: 'sealed', outcome: 'referred_command' }))).toEqual({ level: 'full', canWrite: true, why: 'referral' });
        expect(at(v, row({ sensitivity: 'sealed', outcome: 'closed' }))).toBe('none');
    });
});

describe('the Restricted row and Sealed withheld', () => {
    it('a caseworker reads Routine in full, Restricted as its row, Sealed withheld', () => {
        expect(caseAccess(viewer(), row())).toEqual({ level: 'full', canWrite: true, why: 'caseworker' });
        expect(caseAccess(viewer(), row({ sensitivity: 'restricted' }))).toEqual({ level: 'row', canWrite: false, why: 'restricted' });
        expect(caseAccess(viewer(), row({ sensitivity: 'sealed' }))).toEqual({ level: 'withheld', canWrite: false, why: 'sealed' });
    });
    it('the ladder counts: hr:manager and hr:admin are caseworkers', () => {
        expect(at(viewer({ permissions: ['hr:manager'] }), row())).toBe('full+w');
        expect(at(viewer({ permissions: ['hr:admin'] }), row({ sensitivity: 'restricted' }))).toBe('row');
    });
    it('the access list and the owner open a Restricted or Sealed case; the list says whether they write', () => {
        expect(at(viewer({ access: { canWrite: false } }), row({ sensitivity: 'sealed' }))).toBe('full');
        expect(at(viewer({ access: { canWrite: true } }), row({ sensitivity: 'restricted' }))).toBe('full+w');
        expect(at(viewer(), row({ sensitivity: 'sealed', ownerId: ME }))).toBe('full+w');
    });
    it('a member on the list reads it without the ladder; an owner who lost the ladder does not', () => {
        expect(at(viewer({ permissions: [], access: { canWrite: false } }), row({ sensitivity: 'sealed' }))).toBe('full');
        expect(at(viewer({ permissions: [] }), row({ ownerId: ME }))).toBe('none');
    });
    it('a member with no reading path reads none', () => {
        expect(caseAccess(viewer({ permissions: ['admin:access', 'admin:user:ban'] }), row())).toEqual({ level: 'none', canWrite: false, why: 'no_access' });
    });
});

describe("the ban appeal's reader", () => {
    it('admin:user:ban reads a Routine or Restricted appeal in full and decides it; a Sealed one withheld', () => {
        const v = viewer({ permissions: ['admin:user:ban'] });
        expect(caseAccess(v, row({ kind: 'ban_appeal', sensitivity: 'restricted' }))).toEqual({ level: 'full', canWrite: true, why: 'ban_reader' });
        expect(at(v, row({ kind: 'ban_appeal' }))).toBe('full+w');
        expect(at(v, row({ kind: 'ban_appeal', sensitivity: 'sealed' }))).toBe('withheld');
    });
    it('an HR reviewer without admin:user:ban reads a Restricted appeal as its row', () => {
        expect(at(viewer(), row({ kind: 'ban_appeal', sensitivity: 'restricted' }))).toBe('row');
    });
});
