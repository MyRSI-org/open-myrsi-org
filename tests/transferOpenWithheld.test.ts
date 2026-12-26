// A transfer the opener may not see is never named to them. A member has one open transfer of their own at a time, and "A
// transfer is already open" is said only to an opener who may see the open one: one they opened, one whose stage they answer
// (they lead its losing or gaining unit), one they read at caseAccess full or row, or any about them when they are the member
// (every request about them is on their record). One withheld from them (a Sealed case they are not on) blocks nothing: the
// transfer opens beside it, and the answer is the one for a member with no open transfer. The v15 door (hr:create_application
// INTERNAL_TRANSFER) answers only the filer's own. Driven over the row store (the real query chain).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../lib/db/common', async (o) => {
    const base = (await import('./fixtures/sanctionsWorld')).mockCommon(await o()) as Record<string, unknown> & {
        supabase: { from: (t: string) => Record<string, unknown>; rpc: unknown };
    };
    const from = base.supabase.from;
    return {
        ...base,
        supabase: {
            ...base.supabase,
            from: (t: string) => {
                const q = from(t) as { insert: (r: unknown) => unknown; ilike: unknown; eq: (c: string, v: unknown) => unknown };
                if (t === 'hr_applications' || t === 'hr_transfer_requests') {
                    const insert = q.insert;
                    q.insert = (r: unknown) => insert(Array.isArray(r) ? r.map((x) => ({ id: randomUUID(), ...x })) : { id: randomUUID(), ...(r as object) });
                }
                // The handle lookup's ilike (escaped, no wildcard) as the exact match it is.
                if (t === 'users') q.ilike = (c: string, v: unknown) => q.eq(c, v);
                return q;
            },
        },
    };
});
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));
vi.mock('../lib/db/personnelChanges', async (o) => ({
    ...(await o() as Record<string, unknown>),
    recordChanges: async () => undefined,
}));

const { W, ORG, U, resetSanctionsWorld } = await import('./fixtures/sanctionsWorld');
const { rows, refusal } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const { createHRApplication } = await import('../lib/db/hr');
const { readCaseAccess } = await import('../lib/db/caseAccess');

/** The squad (the subject's) is led by U.lead; GAMMA by U.other. */
const UNIT = { squad: 101, gamma: 102 } as const;
const hr = { userId: U.owner, permissions: ['hr:manager'] };
const me = (userId: number) => ({ userId, permissions: [] as string[] });

beforeEach(() => {
    resetSanctionsWorld();
    const t = W.db.tables;
    t.units = [...t.units, { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' }];
    t.hr_transfer_requests = [];
    t.personnel_positions = [];
    t.user_hr_position_history = [];
});

const caseOf = (id: string) => rows('hr_applications', { id })[0];
const openTransfers = () => rows('hr_applications', { kind: 'transfer', subject_user_id: U.subject }).filter((c) => c.outcome === null);
const request = () => T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'I fly with Gamma now.' });
const propose = () => T.proposeTransfer(ORG, hr, { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Rebalancing.' });
/** The answer with its one fresh id taken out, to compare two answers byte for byte. */
const shapeOf = (answer: { caseId: string }) => {
    expect(answer.caseId).toMatch(/^[0-9a-f-]{36}$/);
    return JSON.stringify({ ...answer, caseId: '<id>' });
};

describe('People Ops proposing while the member has an open transfer', () => {
    it('one they read (Routine full, Restricted row) is named: 409 in words, nothing opened', async () => {
        for (const tier of ['routine', 'restricted']) {
            resetSanctionsWorld();
            W.db.tables.units = [...W.db.tables.units, { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' }];
            W.db.tables.hr_transfer_requests = [];
            const { caseId } = await request();
            caseOf(caseId).sensitivity = tier;
            const r = await refusal(propose());
            expect(r).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_OPEN', message: T.TRANSFER_WORDS.alreadyOpen });
            expect(r.raw).toMatchObject({ auditEvent: 'hr.transfer.refused', outcome: 'refused' });
            expect(openTransfers()).toHaveLength(1);
        }
    });

    it('a Sealed one they are not on is never named: the answer is byte for byte the one for a member with none', async () => {
        const none = await propose();
        const noneShape = shapeOf(none);
        const noneCase = caseOf(none.caseId);

        resetSanctionsWorld();
        W.db.tables.units = [...W.db.tables.units, { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' }];
        W.db.tables.hr_transfer_requests = [];
        const { caseId: sealed } = await request();
        caseOf(sealed).sensitivity = 'sealed';
        const beside = await propose();
        expect(shapeOf(beside)).toBe(noneShape);
        expect(beside.caseId).not.toBe(sealed);
        // The case opened beside it as for a member with none: the same stage, origin and opener.
        const pick = (c: Record<string, unknown>) => ({ origin: c.origin, origin_id: c.origin_id, ladder_stage: c.ladder_stage, outcome: c.outcome, kind: c.kind });
        expect(pick(caseOf(beside.caseId))).toEqual(pick(noneCase));
        expect(openTransfers()).toHaveLength(2);
    });
});

describe('the member asking while a transfer they did not open is open about them', () => {
    it('a staff or lead proposal (any tier) is on their record, so it is named to them: 409 in words, nothing opened', async () => {
        for (const tier of ['routine', 'restricted', 'sealed']) {
            resetSanctionsWorld();
            W.db.tables.units = [...W.db.tables.units, { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' }];
            W.db.tables.hr_transfer_requests = [];
            const staff = await propose();
            caseOf(staff.caseId).sensitivity = tier;
            const r = await refusal(request());
            expect(r).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_OPEN', message: T.TRANSFER_WORDS.alreadyOpen });
            expect(openTransfers()).toHaveLength(1);
        }
    });

    it('their own request open is still theirs to be told of (409 in words)', async () => {
        await request();
        expect(await refusal(request())).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_OPEN', message: T.TRANSFER_WORDS.alreadyOpen });
        expect(openTransfers()).toHaveLength(1);
    });
});

describe('a unit lead proposing', () => {
    it('is told of an open transfer whose stage they answer, Sealed or not (they lead its losing unit)', async () => {
        const { caseId } = await request();
        caseOf(caseId).sensitivity = 'sealed';
        const r = await refusal(T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' }));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_OPEN' });
        expect(openTransfers()).toHaveLength(1);
    });
});

describe('the v15 door (hr:create_application INTERNAL_TRANSFER)', () => {
    const handleOf = (id: number) => String((W.db.tables.users.find((u: Record<string, unknown>) => u.id === id) as Record<string, unknown>).rsi_handle);
    const file = (filer: number, perms: string[], forId: number) => createHRApplication({
        name: 'x', rsiHandle: handleOf(forId), referral: 'INTERNAL_TRANSFER', notes: 'x', userId: filer,
        user: { id: filer, permissions: perms, rsiHandle: handleOf(filer) },
    } as never, ORG) as Promise<{ id: string }>;

    it("never answers another member's open transfer, a Sealed one included: refused in words, nothing written", async () => {
        const { caseId } = await request();
        caseOf(caseId).sensitivity = 'sealed';
        expect((await readCaseAccess(ORG, caseId, hr))?.access.level).toBe('withheld');
        const before = JSON.stringify(W.db.tables.hr_applications);
        const r = await refusal(file(U.owner, ['hr:manager'], U.subject));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_PROPOSE', message: T.TRANSFER_WORDS.proposeOnRecord });
        expect(JSON.stringify(W.db.tables.hr_applications)).toBe(before);
    });

    it('refuses alike for a member with no open transfer (the same words, nothing written)', async () => {
        const before = JSON.stringify(W.db.tables.hr_applications);
        const r = await refusal(file(U.owner, ['hr:manager'], U.subject));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_PROPOSE', message: T.TRANSFER_WORDS.proposeOnRecord });
        expect(JSON.stringify(W.db.tables.hr_applications)).toBe(before);
    });

    it("still answers the member's own open transfer to the member (v15's second call)", async () => {
        const { caseId } = await request();
        expect(await file(U.subject, [], U.subject)).toEqual({ id: caseId });
        expect(openTransfers()).toHaveLength(1);
    });
});
