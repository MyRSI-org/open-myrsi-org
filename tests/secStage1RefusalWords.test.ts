import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Refusal words that revealed a record and guard refusals that answered 500 naming our own functions (LOW 9). Each
// writer runs against a PostgREST-shaped fake holding orgs A (the caller's), B and C.
//   - another org's record and a missing id get the SAME answer, status and words, and nothing of theirs changes;
//   - a guard's refusal is plain words with its own status, never "fnName: ..." on a 500.
// The radio half (an operation this org is no ally of reads as a missing one) is in tests/radioTokenAuthz.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { assertCanAssignRole } from '../lib/db/users';
import { bulkAwardCertification } from '../lib/db/system';
import { updateAllianceType, agreeToBecomeAllies, respondToAllianceRequest, dissolveAlliance } from '../lib/db/alliances';
import { declineAllyAsk, withdrawAllyAsk } from '../lib/db/alliances/allyAsk';
import { validateWarehouseStockBelongsToOrg } from '../lib/db/marketplace';
import { RECORD_GONE_WORDS } from '../lib/db/recordGone';
import { RenderableDenial, ACTOR_UNKNOWN_WORDS, startsWithIdentifier } from '../lib/errors';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';
const C = 'cccccccc-0000-4000-8000-00000000000c';
const AL_AB = 'aaaaaaaa-a11a-4000-8000-0000000000ab';
const AL_BC = 'bbbbbbbb-a11a-4000-8000-0000000000bc';
const AL_BC_PENDING = 'bbbbbbbb-a11a-4000-8000-0000000000bd';
const AL_NONE = 'dddddddd-a11a-4000-8000-0000000000dd';
const ADMIN_A = 11;
const MEMBER_A = 12;
const MISSING = 987654;

const KEYS = { org_a_api_key_id: null, org_b_api_key_id: null, org_a_feed_id: null, org_b_feed_id: null };
const seed = (): Record<string, Row[]> => ({
    organizations: [
        { id: A, name: 'A', slug: 'a', features: {}, owner_id: null },
        { id: B, name: 'B', slug: 'b', features: {}, owner_id: null },
        { id: C, name: 'C', slug: 'c', features: {}, owner_id: null },
    ],
    users: [
        { id: ADMIN_A, organization_id: A, name: 'Admin A', role_id: 91, deleted_at: null },
        { id: MEMBER_A, organization_id: A, name: 'Member A', role_id: 91, deleted_at: null },
    ],
    roles: [{ id: 91, organization_id: A, name: 'Crew', is_system: false }, { id: 92, organization_id: B, name: 'Crew B', is_system: false }],
    certifications: [{ id: 501, organization_id: A, name: 'Pilot' }, { id: 701, organization_id: B, name: 'Gunner' }],
    user_certifications: [],
    org_alliances: [
        { id: AL_AB, org_a_id: A, org_b_id: B, type: 'Alliance', status: 'Active', initiated_by: A, sent_by_user_id: null, ...KEYS },
        { id: AL_BC, org_a_id: B, org_b_id: C, type: 'Alliance', status: 'Active', initiated_by: B, sent_by_user_id: null, ...KEYS },
        { id: AL_BC_PENDING, org_a_id: B, org_b_id: C, type: 'Neutral', status: 'Pending', initiated_by: B, sent_by_user_id: null, ...KEYS },
    ],
    warehouse_stock: [{ id: 801, organization_id: A, location_id: 61, catalog_id: 1 }, { id: 901, organization_id: B, location_id: 62, catalog_id: 1 }],
    notifications: [],
});

beforeEach(() => {
    h.world = makeWorld(seed());
});

type Answer = 'ok' | { status: number; words: string; code?: string };
const answer = (p: Promise<unknown>): Promise<Answer> => p.then(() => 'ok' as const, (e: unknown) => ({
    status: e instanceof RenderableDenial ? e.httpStatus : 500,
    words: (e as Error).message,
    ...(e instanceof RenderableDenial ? { code: e.clientCode } : {}),
}));
const GONE: Answer = { status: 404, words: RECORD_GONE_WORDS, code: 'RECORD_GONE' };
const snapshot = (table: string, id: unknown) => JSON.stringify((h.world.tables[table] ?? []).find((r) => String(r.id) === String(id)) ?? null);

describe('LOW 7: a role, a certificate and an alliance of another org read as missing ones', () => {
    const roleAdmin = { id: ADMIN_A, roleId: 91, permissions: ['admin:user:update_role'] };

    it('assigning a role (admin:update_user, admin:update_rank_mapping): B\'s role and a missing one get the one 404', async () => {
        const foreign = await answer(assertCanAssignRole(roleAdmin, 92, A));
        const missing = await answer(assertCanAssignRole(roleAdmin, MISSING, A));
        expect(foreign).toEqual(GONE);
        expect(missing).toEqual(foreign);
    });

    it('awarding a certificate in bulk: B\'s, a missing one and a numeric string get the one 404, and nothing is awarded', async () => {
        const foreign = await answer(bulkAwardCertification([MEMBER_A], 701, ADMIN_A, A));
        const missing = await answer(bulkAwardCertification([MEMBER_A], MISSING, ADMIN_A, A));
        const asString = await answer(bulkAwardCertification([MEMBER_A], '701' as unknown as number, ADMIN_A, A));
        expect(foreign).toEqual(GONE);
        expect(missing).toEqual(foreign);
        expect(asString).toEqual(foreign);
        expect(h.world.tables.user_certifications).toEqual([]);
    });

    it('reclassifying, asking to become allies and answering or withdrawing that, answering a request and dissolving: another pair\'s alliance, a missing id and a non-uuid get the one 404', async () => {
        for (const act of [
            (id: unknown) => updateAllianceType(id as string, A, 'Neutral'),
            (id: unknown) => updateAllianceType(id as string, A, 'Alliance'),
            (id: unknown) => agreeToBecomeAllies(id as string, A),
            (id: unknown) => declineAllyAsk(id as string, A),
            (id: unknown) => withdrawAllyAsk(id as string, A),
            (id: unknown) => respondToAllianceRequest(id as string, A, 'as_asked'),
            (id: unknown) => dissolveAlliance(id as string, A),
        ]) {
            const foreign = await answer(act(AL_BC));
            const foreignPending = await answer(act(AL_BC_PENDING));
            const missing = await answer(act(AL_NONE));
            // Postgres refuses a non-uuid with 22P02: no such row, never a fault.
            h.world.failOn = (table, verb) => (table === 'org_alliances' && verb === 'select' ? { code: '22P02', message: 'invalid input syntax for type uuid' } : null);
            const malformed = await answer(act('not-a-uuid'));
            h.world.failOn = () => null;
            expect(foreign).toEqual(GONE);
            expect(foreignPending).toEqual(foreign);
            expect(missing).toEqual(foreign);
            expect(malformed).toEqual(foreign);
        }
        expect(snapshot('org_alliances', AL_BC)).toContain('"status":"Active"');
        expect(snapshot('org_alliances', AL_BC_PENDING)).toContain('"status":"Pending"');
    });

    it('linking warehouse stock to a listing: B\'s stock and a missing row get the one 404; A\'s own gives its place', async () => {
        const foreign = await answer(validateWarehouseStockBelongsToOrg(901, A));
        const missing = await answer(validateWarehouseStockBelongsToOrg(MISSING, A));
        expect(foreign).toEqual(GONE);
        expect(missing).toEqual(foreign);
        expect(await validateWarehouseStockBelongsToOrg(801, A)).toBe(61);
    });

    it('a party still passes the check: A reclassifying its own alliance to the standing it has is a no-op, never the 404', async () => {
        expect(await answer(updateAllianceType(AL_AB, A, 'Alliance'))).toBe('ok');
    });
});

describe('LOW 9: a guard\'s refusal is plain words with its own status', () => {
    it('no actor: 403 in words, never "Unauthorized: ..." on a 500', async () => {
        const r = await answer(assertCanAssignRole(null, 91, A));
        expect(r).toEqual({ status: 403, words: ACTOR_UNKNOWN_WORDS, code: 'REFUSED' });
        expect(startsWithIdentifier(ACTOR_UNKNOWN_WORDS)).toBe(false);
    });

    it('an actor without admin:user:update_role: 403 in words the console\'s mapping editor still reads', async () => {
        const r = await answer(assertCanAssignRole({ id: ADMIN_A, roleId: 91, permissions: [] }, 91, A));
        expect(r).not.toBe('ok');
        const refused = r as Exclude<Answer, 'ok'>;
        expect(refused.status).toBe(403);
        expect(startsWithIdentifier(refused.words)).toBe(false);
        expect(refused.words).toMatch(/missing admin:user:update_role/i);
    });
});
