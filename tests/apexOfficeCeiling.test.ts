import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Apex offices — seating and unseating a head of state is not an operational act
// =============================================================================
// THE BUG: appointPositionHolder checked the appointee was in-org, max_holders,
// and no-double-hold. It never read `fill_method` and never read the apex flags.
// removePositionHolder read nothing but the org. Both actions are gated on
// `gov:manage` — "Manage Governance", carried by the seeded DISPATCHER role, not
// an admin — and `targetUserId` is deliberately NOT dispatcher-forced.
//
// The seeded government templates create Elected apex seats: President
// (fill_method Elected, canVetoLegislation, canCallElections), Prime Minister,
// Captain. So a Dispatcher could unseat a duly elected head of state — nullifying
// a completed election with no gov:admin and no electoral step — and appoint
// anyone, themselves included, in their place.
//
// SCOPE, verified rather than assumed: the seat does not confer an immediate veto.
// gov:veto_legislation is separately gated on gov:elected_official, which the Dispatcher
// defaults lack, and in v16.0 permissions_granted confers nothing: the resolver
// (lib/permissionResolver.ts) adds office grants only behind the org's office_grant_policy
// switch, which defaults OFF with no writer. The day that switch ships, seating becomes
// granting and this ceiling needs revisiting (the scope note above the apex predicate in
// lib/db/government/internal.ts). What transfers today is the office and the flags
// legislation.ts reads off the HOLDER row — a governance-authority escalation. That is why
// the fix is a ceiling on WHO may perform the act, not a blanket refusal: interim
// appointments into an elected seat (a resignation before a by-election) are a real workflow
// the by-election support implies.

const h = vi.hoisted(() => ({
    positions: [] as any[],
    holders: [] as any[],
    users: [{ id: 42, organization_id: 'org-1' }] as any[],
    inserted: [] as any[],
    updated: [] as any[],
    selects: {} as Record<string, string>,
    elections: [] as any[],
    candidates: [] as any[],
    rpcCalls: [] as Array<{ fn: string; args: any }>,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, any]> = [];
        const rowsFor = () => {
            const src = table === 'government_positions' ? h.positions
                : table === 'government_position_holders' ? h.holders
                : table === 'users' ? h.users
                : table === 'government_elections' ? h.elections
                : table === 'government_election_candidates' ? h.candidates : [];
            return src.filter((r: any) => filters.every(([c, v]) => c.includes('.') || r?.[c] === v));
        };
        // A RETURNING select after a write is not a read of the columns the ceiling decides on: only reads are recorded.
        let writing = false;
        const builder: any = {
            // Every read of a table is kept.
            select: (cols?: string) => { if (!writing) h.selects[table] = [h.selects[table], cols ?? ''].filter(Boolean).join(' | '); return builder; },
            eq: (c: string, v: any) => { filters.push([c, v]); return builder; },
            is: () => builder,
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            range: () => builder,
            not: () => builder,
            gt: () => builder,
            // liveSeatFilter's `term_ends_at IS NULL OR > now` arm; this fake does not model it.
            or: () => builder,
            update: (row: any) => { writing = true; h.updated.push({ table, row }); return builder; },
            insert: (row: any) => {
                h.inserted.push(row);
                const res: any = Promise.resolve({ data: null, error: null });
                res.select = () => ({ single: () => Promise.resolve({ data: { id: 7, ...row }, error: null }) });
                return res;
            },
            single: () => Promise.resolve({ data: rowsFor()[0] ?? null, error: null }),
            maybeSingle: () => Promise.resolve({ data: rowsFor()[0] ?? null, error: null }),
            then: (onF: any, onR: any) =>
                Promise.resolve({ data: rowsFor(), count: rowsFor().length, error: null }).then(onF, onR),
        };
        return builder;
    };
    return {
        supabase: {
            from: (t: string) => makeBuilder(t),
            // gov_certify_election: recorded; the seat itself is its own suite's.
            rpc: async (fn: string, args: any) => { h.rpcCalls.push({ fn, args }); return { data: true, error: null }; },
        },
        handleSupabaseError: ({ error, message }: any) => { if (error) throw new Error(message); },
        safeFetch: async (_q: any, fb: any) => fb,
        broadcastToOrg: () => {},
        // A placed Client role nobody here holds: an unplaced one refuses every appointment and certification (fail closed).
        getSystemRoles: async () => ({ client: { id: 999_999, name: 'Client' } }),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));

const { appointPositionHolder } = await import('../lib/db/government/internal');
const { removePositionHolder } = await import('../lib/db/government/structure');
const { createElection, certifyElection } = await import('../lib/db/government/elections');
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-1';
const ORDINARY = { id: 3, organization_id: ORG, max_holders: 5, fill_method: 'Appointed', can_veto_legislation: false, can_call_elections: false };
const PRESIDENT = { id: 9, organization_id: ORG, max_holders: 1, fill_method: 'Elected', can_veto_legislation: true, can_call_elections: true };
const APPOINTED_APEX = { id: 11, organization_id: ORG, max_holders: 1, fill_method: 'Appointed', can_veto_legislation: true, can_call_elections: false };
// Apex by EXACTLY ONE signal each — so a mutation that drops one predicate arm is
// visible. With a fixture that trips two arms at once, removing either changes nothing.
const ELECTED_ONLY = { id: 12, organization_id: ORG, max_holders: 1, fill_method: 'Elected', can_veto_legislation: false, can_call_elections: false };
const CALLS_ELECTIONS_ONLY = { id: 13, organization_id: ORG, max_holders: 1, fill_method: 'Appointed', can_veto_legislation: false, can_call_elections: true };
// Apex ONLY by can_issue_orders — the arm added for report. A holder of such a seat
// issues binding org-wide directives (assertCanIssueOrders, ./orders.ts).
const ISSUES_ORDERS_ONLY = { id: 14, organization_id: ORG, max_holders: 1, fill_method: 'Appointed', can_veto_legislation: false, can_call_elections: false, can_issue_orders: true };

// The seeded Dispatcher: gov:manage, no gov:admin.
const DISPATCHER = { id: 99, permissions: ['gov:manage', 'gov:electoral_officer', 'admin:access'] };
const GOV_ADMIN = { id: 98, permissions: ['gov:manage', 'gov:admin'] };

beforeEach(() => {
    h.positions = [ORDINARY, PRESIDENT, APPOINTED_APEX, ELECTED_ONLY, CALLS_ELECTIONS_ONLY, ISSUES_ORDERS_ONLY];
    h.selects = {};
    h.holders = [];
    h.users = [{ id: 42, organization_id: ORG }];
    h.inserted = [];
    h.updated = [];
    h.elections = [];
    h.candidates = [];
    h.rpcCalls = [];
});

const denial = async (fn: () => Promise<any>) => {
    try { await fn(); } catch (e: any) { return e; }
    return null;
};

describe('hand-appointment into an apex office', () => {
    it('DENIES a Dispatcher seating anyone in an Elected office', async () => {
        const err = await denial(() => appointPositionHolder({ positionId: 9, userId: 42, appointedById: 99 }, ORG, DISPATCHER));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.apex_office.denied');
        expect(h.inserted).toEqual([]);
    });

    it('DENIES self-appointment specifically — targetUserId is not dispatcher-forced', async () => {
        h.users = [{ id: 99, organization_id: ORG }];
        const err = await denial(() => appointPositionHolder({ positionId: 9, userId: 99, appointedById: 99 }, ORG, DISPATCHER));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.inserted).toEqual([]);
    });

    it('DENIES an APPOINTED seat that still carries apex powers', async () => {
        // fill_method alone is not the test — a veto-holding seat is apex however
        // it is filled.
        const err = await denial(() => appointPositionHolder({ positionId: 11, userId: 42, appointedById: 99 }, ORG, DISPATCHER));
        expect(err).toBeInstanceOf(SecurityDenial);
    });

    it('ALLOWS a gov:admin to make the same appointment', async () => {
        // A ceiling, not a refusal: interim appointments remain possible.
        await appointPositionHolder({ positionId: 9, userId: 42, appointedById: 98 }, ORG, GOV_ADMIN);
        expect(h.inserted).toHaveLength(1);
    });

    it('ALLOWS a Dispatcher to fill an ORDINARY position — the operational case is untouched', async () => {
        await appointPositionHolder({ positionId: 3, userId: 42, appointedById: 99 }, ORG, DISPATCHER);
        expect(h.inserted).toHaveLength(1);
    });

    it('fails CLOSED with no actor at all', async () => {
        const err = await denial(() => appointPositionHolder({ positionId: 9, userId: 42, appointedById: 99 }, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
    });

    it('DENIES a seat that is apex ONLY by fill_method Elected', async () => {
        // Isolates that predicate arm: no veto flag, no election-calling power.
        const err = await denial(() => appointPositionHolder({ positionId: 12, userId: 42, appointedById: 99 }, ORG, DISPATCHER));
        expect(err).toBeInstanceOf(SecurityDenial);
    });

    it('DENIES a seat that is apex ONLY by can_call_elections', async () => {
        // The power to call elections is the power to schedule your own contest.
        const err = await denial(() => appointPositionHolder({ positionId: 13, userId: 42, appointedById: 99 }, ORG, DISPATCHER));
        expect(err).toBeInstanceOf(SecurityDenial);
    });

    it('reads the columns the ceiling depends on', async () => {
        // Asserted on the SELECT STRING: the fake cannot model PostgREST column
        // projection, so a row-shape assertion would pass even if the query stopped
        // fetching fill_method and the flags — leaving the predicate permanently
        // false and the ceiling silently inert.
        await appointPositionHolder({ positionId: 3, userId: 42, appointedById: 99 }, ORG, DISPATCHER);
        const cols = h.selects['government_positions'];
        expect(cols).toContain('fill_method');
        expect(cols).toContain('can_veto_legislation');
        expect(cols).toContain('can_call_elections');
        expect(cols).toContain('can_issue_orders');
        expect(cols).toContain('max_holders');
    });

    it('DENIES a seat that is apex ONLY by can_issue_orders', async () => {
        // Binding org-wide directive authority is the same class of power as a veto;
        // it was missing from the predicate, so such a seat stayed at gov:manage.
        const err = await denial(() => appointPositionHolder({ positionId: 14, userId: 42, appointedById: 99 }, ORG, DISPATCHER));
        expect(err).toBeInstanceOf(SecurityDenial);
    });

    it('does NOT accept admin:access as a substitute for gov:admin', async () => {
        // admin:access is a seeded DISPATCHER default and resolves to Admin TIER,
        // so keying on tier here would have been a widening dressed as a narrowing.
        const err = await denial(() => appointPositionHolder(
            { positionId: 9, userId: 42, appointedById: 1 }, ORG, { id: 1, permissions: ['gov:manage', 'admin:access'] },
        ));
        expect(err).toBeInstanceOf(SecurityDenial);
    });
});

// The clock only counts, and CERTIFICATION is the one way a result becomes a seat.
describe('the election path is the legitimate way to fill an elected seat — at certification', () => {
    /** A counted election for `positionId` with user 42 as its winner. */
    const counted = (positionId: number) => {
        h.elections = [{ id: 5, organization_id: ORG, position_id: positionId, status: 'Counted', is_by_election: false, certified_at: null }];
        h.candidates = [{ id: 1, organization_id: ORG, election_id: 5, user_id: 42, withdrawn_at: null, is_winner: true }];
    };

    it('ALLOWS certifying a winner into an Elected office, with no hand-seating permission', async () => {
        // Without this the ceiling would break elections outright: a winner could never be seated.
        counted(9);
        await certifyElection(5, 99, ORG);
        expect(h.rpcCalls).toHaveLength(1);
        expect(h.rpcCalls[0].fn).toBe('gov_certify_election');
        expect(h.rpcCalls[0].args.p_winner_user_ids).toEqual([42]);
    });

    // The exemption was keyed on HOW the call arrived, not on whether the electorate is
    // entitled to fill the seat. gov:create_election is a seeded DISPATCHER default, so an
    // electoral officer could run a one-vote election for a vacant APPOINTED apex office and be
    // seated with no gov:admin anywhere in the chain.
    it('DENIES certifying into an APPOINTED apex seat', async () => {
        counted(11);
        const err = await denial(() => certifyElection(5, 99, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.apex_office.denied');
        expect(h.rpcCalls).toEqual([]);
    });

    // The widened apex (vote, propose) reaches elections already running for a Merit or Appointed council seat. The
    // officer certifying one is told, as a 409 in words with the way out, never the hand-seating 403 or a 500.
    it('a certify the electorate may not make is a 409 in words that names the way out', async () => {
        counted(11);
        const err = await denial(() => certifyElection(5, 99, ORG));
        expect(err.name).toBe('RenderableDenial');
        expect(err.httpStatus).toBe(409);
        expect(err.clientCode).toBe('NOT_ELECTABLE');
        expect(err.message).toBe('This office carries power and is not filled by election, so this result cannot seat anyone. Void it with a reason.');
    });

    it('DENIES it for an order-issuing Appointed seat too', async () => {
        counted(14);
        const err = await denial(() => certifyElection(5, 99, ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.rpcCalls).toEqual([]);
    });

    it('the fill_method match is exact — a near-miss string must DENY, not exempt', async () => {
        // fill_method is free-form `text NOT NULL DEFAULT 'Appointed'` written straight from the
        // client, so 'elected' / '' / an unknown value must fail closed.
        for (const fill_method of ['elected', 'ELECTED', 'Elected ', '', 'Nominated']) {
            h.positions = [{ ...PRESIDENT, id: 20, fill_method }];
            counted(20);
            h.rpcCalls = [];
            const err = await denial(() => certifyElection(5, 99, ORG));
            expect(err, `fill_method ${JSON.stringify(fill_method)} must be denied`).toBeInstanceOf(SecurityDenial);
            expect(h.rpcCalls).toEqual([]);
        }
    });

    it('still ALLOWS an informal ballot for an ordinary non-apex seat', async () => {
        // isApexPosition is false there, so the ceiling returns early.
        counted(3);
        await certifyElection(5, 99, ORG);
        expect(h.rpcCalls).toHaveLength(1);
    });

    it('a hand appointment has no election exemption, whatever it carries', async () => {
        // A client-supplied electionId must not open a bypass: appointPositionHolder has no
        // election path at all now, so an Elected seat by hand is gov:admin's, full stop.
        const err = await denial(() => appointPositionHolder(
            { positionId: 9, userId: 42, electionId: 5, appointedById: 99 }, ORG, DISPATCHER,
        ));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.inserted).toEqual([]);
    });
});

describe('unseating is guarded too — otherwise the eviction half stays open', () => {
    beforeEach(() => {
        h.holders = [{ id: 55, organization_id: ORG, position_id: 9, ended_at: null, position: PRESIDENT }];
    });

    it('DENIES a Dispatcher unseating an elected head of state', async () => {
        const err = await denial(() => removePositionHolder(55, 'removed', ORG, DISPATCHER));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.apex_office.denied');
        expect(h.updated).toEqual([]);
    });

    it('fails CLOSED when the position embed is missing', async () => {
        // This was `if (position) { …assert… }`, so a select-narrowing regression
        // silently skipped the eviction ceiling while the unseat UPDATE still
        // committed — an invisible fail-open on a guard whose job is to be visible.
        h.holders = [{ id: 55, organization_id: ORG, position_id: 9, ended_at: null, position: null }];
        const err = await denial(() => removePositionHolder(55, 'removed', ORG, DISPATCHER));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditFields.reason).toBe('position_embed_missing');
        expect(h.updated, 'the unseat must NOT commit when the office cannot be verified').toEqual([]);
    });

    it('reads can_issue_orders on the eviction side too — or the ceiling is half blind', async () => {
        await removePositionHolder(55, 'removed', ORG, GOV_ADMIN);
        expect(h.selects['government_position_holders']).toContain('can_issue_orders');
    });

    it('ALLOWS a gov:admin to unseat', async () => {
        await removePositionHolder(55, 'removed', ORG, GOV_ADMIN);
        expect(h.updated.some(u => u.table === 'government_position_holders')).toBe(true);
    });

    it('ALLOWS a Dispatcher to unseat an ORDINARY position holder', async () => {
        h.holders = [{ id: 56, organization_id: ORG, position_id: 3, ended_at: null, position: ORDINARY }];
        await removePositionHolder(56, 'removed', ORG, DISPATCHER);
        expect(h.updated.some(u => u.table === 'government_position_holders')).toBe(true);
    });
});

// =============================================================================
// Second half: refuse to CALL an election for a seat the electorate may not fill
// =============================================================================
// Gate (a) above stops the seating. This stops the election existing at all, which
// matters for two reasons the seating gate cannot cover: createRunoffElection
// inserts election rows without going through createElection, and an officer who
// gets no error until conclusion has built a whole ballot that can never seat
// anyone. Refusing at the door is both the security boundary and the better error.
describe('calling an election is refused for a non-Elected apex seat', () => {
    const ELECTION = { title: 'Ballot', positionId: 11, userId: 99 } as any;
    // Calling an election needs the officer (or a calling seat); the actor is the dispatcher-injected user.
    const OFFICER = { id: 99, permissions: ['gov:electoral_officer'] };

    it('DENIES an election for an APPOINTED seat carrying apex powers', async () => {
        const err = await denial(() => createElection({ ...ELECTION, positionId: 11 }, ORG, OFFICER));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.apex_office.denied');
        expect(h.inserted).toEqual([]);
    });

    it('DENIES one for an order-issuing Appointed seat', async () => {
        const err = await denial(() => createElection({ ...ELECTION, positionId: 14 }, ORG, OFFICER));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.inserted).toEqual([]);
    });

    it('records the actor and the offending fill_method for the audit trail', async () => {
        const err = await denial(() => createElection({ ...ELECTION, positionId: 11 }, ORG, OFFICER));
        expect(err.auditFields.actorUserId).toBe(99);
        expect(err.auditFields.fillMethod).toBe('Appointed');
        expect(err.auditFields.positionId).toBe(11);
    });

    it('ALLOWS one for a properly Elected seat — the normal case', async () => {
        await createElection({ ...ELECTION, positionId: 9 }, ORG, OFFICER);
        expect(h.inserted).toHaveLength(1);
    });

    it('ALLOWS one for an ORDINARY non-apex seat — informal ballots keep working', async () => {
        await createElection({ ...ELECTION, positionId: 3 }, ORG, OFFICER);
        expect(h.inserted).toHaveLength(1);
    });

    it('still DENIES a cross-org positionId — the original BOLA guard survives', async () => {
        const err = await denial(() => createElection({ ...ELECTION, positionId: 999 }, ORG, OFFICER));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.cross_org.denied');
    });

    it('reads the columns the electable predicate depends on', async () => {
        await createElection({ ...ELECTION, positionId: 9 }, ORG, OFFICER);
        const cols = h.selects['government_positions'];
        expect(cols).toContain('fill_method');
        expect(cols).toContain('can_veto_legislation');
        expect(cols).toContain('can_call_elections');
        expect(cols).toContain('can_issue_orders');
    });
});
