import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// =============================================================================
// Tier C — cross-org FK-validation sweep (security-review backlog)
// =============================================================================
// Same class as Tier A: the service-role client bypasses RLS, so a by-id write
// that accepts a CLIENT-SUPPLIED foreign-key value (a user id, clearance level,
// marker, recruiter, sponsor position…) must confirm that id is in the caller's
// org before using it. These pin the newly-added in-org guards
//
// Behaviour-true Supabase stub (extends tests/handlerBolaScoping.test.ts with
// real .in()/.is() filtering). Each refusal case seeds the FK row in a FOREIGN
// org and asserts the helper throws AND performs no write (touched ledger = 0);
// accept cases (void-returning fns) seed it in-org and assert the write happens.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        touched: {} as Record<string, number>,
        lastUpdate: {} as Record<string, Record<string, unknown>>,
        // Every row handed to an INSERT/UPSERT, in order, per table. The id-validator
        // fix is only half done if the helper refuses a bad id but the caller then
        // persists its OWN raw array, so a test has to see the exact rows written.
        inserts: {} as Record<string, Array<Record<string, unknown>>>,
        // Last explicit column list per table — lets a test pin a RETURNING clause is
        // minimal, which the projection-less stub cannot show via its rows.
        lastSelect: {} as Record<string, string>,
        // The last call of each function, with its arguments.
        rpcArgs: {} as Record<string, Record<string, unknown>>,
    };

    type Pred = { op: 'eq' | 'in' | 'is'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        // 'is'
        return p.val === null ? (r[p.col] === null || r[p.col] === undefined) : r[p.col] === p.val;
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let insertRows: Array<Record<string, unknown>> = [];
        let countMode = false;

        const settle = (): Array<Record<string, unknown>> => {
            if (verb === 'insert') {
                state.touched[table] = (state.touched[table] || 0) + insertRows.length;
                state.inserts[table] = (state.inserts[table] || []).concat(insertRows);
                // Merge defaults so row-returning mappers don't choke on missing scalars.
                return insertRows.map((r, i) => ({ id: 1000 + i, created_at: '2026-01-01T00:00:00Z', ...r }));
            }
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            if (verb === 'update' || verb === 'delete') {
                state.touched[table] = (state.touched[table] || 0) + matched.length;
            }
            return matched;
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (typeof _cols === 'string') state.lastSelect[table] = _cols; if (opts?.head) countMode = true; return builder; },
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: (vals?: Record<string, unknown>) => { verb = 'update'; if (vals) state.lastUpdate[table] = vals; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            not: () => builder,
            ilike: () => builder,
            or: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: { data: Array<Record<string, unknown>> | null; count?: number; error: null }) => unknown) => {
                const data = settle();
                return resolve(countMode ? { data: null, count: data.length, error: null } : { data, error: null });
            },
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        // wiki_write_page, counted (a refusal must come before it).
        rpc: async (name: string, args: Record<string, unknown> = {}) => { state.touched.__rpc = (state.touched.__rpc || 0) + 1; state.rpcArgs[name] = args; return { data: { status: 'written', id: 'p', updatedAt: 't' }, error: null }; },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: () => undefined,
}));
// The push helpers are async (each is a wrapper over notify() and the HR sites chain `.catch` on the
// returned promise), so the stubs must return one too. Bills and motions are written from a live seat
// (lib/db/government/seatAuthority.ts, pinned by tests/govSeatAuthority.test.ts). This file is about the
// client-supplied keys, so the seat is granted here.
vi.mock('../lib/db/government/seatAuthority', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    assertSeatPower: async () => ({ positionId: 0, positionName: '', powers: new Set() }),
    assertMayRaiseMotion: async (_org: string, actor: { id?: number } | undefined) => actor?.id ?? 1,
}));
// The seats an interview names are judged through caseAccess (assertSeatsMayWork, tests/interviewSeatRecusal.test.ts). This
// file is about the client-supplied keys, so every seat passes here.
vi.mock('../lib/db/hrInterviews', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    assertSeatsMayWork: async () => undefined,
}));
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: async () => undefined,
    // The materials claim's pending payout tells the treasury desk through the spine.
    sendPushToPermission: async () => undefined,
    sendPushToStaff: async () => undefined,
    sendPushToCommand: async () => undefined,
}));

import { createUser, updateUser, updateUserClearance, bulkUpdateUserClearances } from '../lib/db/users';
import { assignRecruiter, createHRApplication, createHRInterview, updateHRInterview } from '../lib/db/hr';
import { createLegislation, updateLegislation, createMotion } from '../lib/db/government/legislation';
import { RECORD_GONE_WORDS as RECORD_GONE } from '../lib/db/recordGone';

const ORG = 'org-caller';
const FOREIGN = 'org-victim';

beforeEach(() => {
    h.state.rows = {};
    h.state.touched = {};
    h.state.lastUpdate = {};
    h.state.lastSelect = {};
    h.state.inserts = {};
});

describe('Reference FKs must be in-org', () => {
    it('refuses a foreign clearance level (no user write)', async () => {
        h.state.rows.security_clearances = [{ id: 5, organization_id: FOREIGN }];
        await expect(updateUser(7, { clearanceLevelId: 5 }, ORG)).rejects.toThrow(/no longer available/i);
        expect(h.state.touched.users || 0).toBe(0);
    });

    it('a reference of no organisation is never taken for the caller\'s: refused with the denial, by the one and the bulk helper', async () => {
        const { SecurityDenial } = await import('../lib/errors');
        const { bulkAssignUsersUnit } = await import('../lib/db/users');
        h.state.rows.users = [{ id: 7, organization_id: ORG, unit_id: null }];
        h.state.rows.units = [{ id: 9, organization_id: null }];
        await expect(updateUser(7, { unitId: 9 }, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(bulkAssignUsersUnit([7], 9, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        h.state.rows.units = [{ id: 9, organization_id: FOREIGN }];
        await expect(bulkAssignUsersUnit([7], 9, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.state.touched.users || 0).toBe(0);
        h.state.rows.units = [{ id: 9, organization_id: ORG }];
        await expect(bulkAssignUsersUnit([7], 9, ORG)).resolves.toMatchObject({ updated: 1 });
    });

    it('refuses a foreign unit (no user write)', async () => {
        h.state.rows.units = [{ id: 9, organization_id: FOREIGN }];
        await expect(updateUser(7, { unitId: 9 }, ORG)).rejects.toThrow(/no longer available/i);
        expect(h.state.touched.users || 0).toBe(0);
    });

    it('NEVER writes clearance_level_id — clearance is settable only via updateUserClearance (privesc fix)', async () => {
        // Even a SAME-org clearance id (passes the cross-org guard) must not be written
        // here: admin:update_user requires only the weaker admin:user:update perm, so
        // honouring clearanceLevelId would let that role self-elevate classified access.
        h.state.rows.users = [{ id: 7, organization_id: ORG, clearance_level_id: null }];
        h.state.rows.security_clearances = [{ id: 5, organization_id: ORG }];
        await updateUser(7, { clearanceLevelId: 5, name: 'Renamed' }, ORG);
        expect(h.state.lastUpdate.users).toBeDefined();
        expect(h.state.lastUpdate.users).not.toHaveProperty('clearance_level_id');
        expect(h.state.lastUpdate.users).toHaveProperty('name', 'Renamed');
    });

    it('NEVER writes rsi_handle — the handle is an identity claim, not a profile field', async () => {
        // Exactly the clearance case one rung along. rsi_handle ties the row to a Star
        // Citizen account, and pending ad-hoc client requests, HR case files and prospect
        // records are all reconciled against it, so writing it reassigns who the row IS.
        // The supported path (initiateRsiHandleUpdate -> verifyRsiUpdate) validates the
        // shape, mints a CSPRNG code and requires it to appear in the target's PUBLIC RSI
        // bio. This path had none of that — no validation, no proof, no uniqueness check
        // and no audit row — on the weaker admin:user:update perm.
        h.state.rows.users = [{ id: 7, organization_id: ORG, rsi_handle: 'RealOwner' }];
        await updateUser(7, { rsiHandle: 'VictimHandle', name: 'Renamed' } as never, ORG);
        expect(h.state.lastUpdate.users).toBeDefined();
        expect(h.state.lastUpdate.users).not.toHaveProperty('rsi_handle');
        // The legitimate fields on the same call still land — this is a targeted
        // removal, not a refusal of the whole update.
        expect(h.state.lastUpdate.users).toHaveProperty('name', 'Renamed');
    });

    it('strips both identity fields at the ACTION boundary too', () => {
        // Defence in depth, pinned as a pair so a future edit cannot drop one and leave
        // the other looking deliberate. Source-level because importing api/actions/admin.ts
        // pulls the whole dispatcher; the behavioural half is the two tests above.
        const HERE = path.dirname(fileURLToPath(import.meta.url));
        const ADMIN_TS = readFileSync(path.join(HERE, '..', 'api', 'actions', 'admin.ts'), 'utf8');
        const handler = ADMIN_TS.slice(ADMIN_TS.indexOf("'admin:update_user':"));
        const body = handler.slice(0, handler.indexOf('return db.updateUser('));
        expect(body, "admin:update_user handler not found").not.toBe('');
        for (const field of ['clearanceLevelId', 'rsiHandle']) {
            expect(body, `admin:update_user must delete ${field} before calling updateUser`)
                .toContain(`delete (safe as Record<string, unknown>).${field};`);
        }
    });
});

describe('createUser — the handle is shape-checked at the write', () => {
    it.each(['', '   ', 'has space', 'bad%wildcard', 'x'.repeat(61), 'semi;colon'])(
        'refuses %j before it costs a single query',
        async (handle) => {
            await expect(createUser({
                discordId: '1', name: 'N', avatarUrl: '', rsiHandle: handle, isAdmin: false, organizationId: ORG,
            })).rejects.toThrow(/not a valid RSI handle/i);
            // The guard runs FIRST, so nothing was read or written on the way to it.
            expect(h.state.touched.users || 0).toBe(0);
            expect(h.state.touched.roles || 0).toBe(0);
        },
    );

    it('refuses a LIKE wildcard, which would otherwise become a pattern not a name', async () => {
        // rsi_handle is fed straight into .ilike() to claim pending ad-hoc requests.
        await expect(createUser({
            discordId: '1', name: 'N', avatarUrl: '', rsiHandle: '%', isAdmin: false, organizationId: ORG,
        })).rejects.toThrow(/not a valid RSI handle/i);
        expect(h.state.touched.service_requests || 0).toBe(0);
    });
});

describe('Level + markers must be in-org', () => {
    it('refuses a foreign clearance level', async () => {
        h.state.rows.users = [{ id: 7, organization_id: ORG, clearance_level_id: null }];
        h.state.rows.security_clearances = [{ id: 5, organization_id: FOREIGN }];
        await expect(updateUserClearance(7, 1, 5, [], ORG)).rejects.toThrow(/no longer available/i);
        expect(h.state.touched.users || 0).toBe(0);
    });

    it('refuses a foreign limiting marker', async () => {
        h.state.rows.users = [{ id: 7, organization_id: ORG, clearance_level_id: null }];
        h.state.rows.security_limiting_markers = [{ id: 9, organization_id: FOREIGN }];
        await expect(updateUserClearance(7, 1, null, [9], ORG)).rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.user_limiting_markers || 0).toBe(0);
    });

    it('accepts an in-org level (writes the user row)', async () => {
        h.state.rows.users = [{ id: 7, organization_id: ORG, clearance_level_id: null }, { id: 1, organization_id: ORG, clearance_level_id: 3 }];
        h.state.rows.security_clearances = [{ id: 3, organization_id: ORG, level: 1 }];
        await updateUserClearance(7, 1, 3, [], ORG);
        expect(h.state.touched.users).toBe(1);
    });

    it('bulk refuses a foreign clearance level before touching anyone', async () => {
        h.state.rows.security_clearances = [{ id: 5, organization_id: FOREIGN }];
        await expect(bulkUpdateUserClearances([7, 8], 1, 5, [], 'replace', ORG))
            .rejects.toThrow(/no longer available/i);
        expect(h.state.touched.users || 0).toBe(0);
    });
});

describe('HR recruiter must be in-org', () => {
    it('assignRecruiter refuses a foreign recruiter (no application write)', async () => {
        h.state.rows.users = [{ id: 42, organization_id: FOREIGN, name: 'X' }];
        await expect(assignRecruiter('app-1', 42, 1, ORG)).rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.hr_applications || 0).toBe(0);
    });

    it('assignRecruiter accepts an in-org recruiter (writes the application)', async () => {
        h.state.rows.users = [{ id: 42, organization_id: ORG, name: 'R' }];
        h.state.rows.hr_applications = [{ id: 'app-1', organization_id: ORG }];
        await assignRecruiter('app-1', 42, 1, ORG);
        expect(h.state.touched.hr_applications).toBe(1);
    });

    it('createHRApplication refuses a foreign assigned recruiter (no insert)', async () => {
        h.state.rows.users = [{ id: 42, organization_id: FOREIGN, name: 'X', discord_id: 'd' }];
        await expect(
            createHRApplication({ rsiHandle: 'h', assignedRecruiterId: 42, userId: 1, user: RECRUITER } as any, ORG),
        ).rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.hr_applications || 0).toBe(0);
    });
});

// A recruiter-tier caller; the self-scope guard lets these through to the FK legs above.
const RECRUITER = { rsiHandle: 'recruiter', permissions: ['hr:recruiter'] };

describe('createHRApplication — self-scope (Discord-ID oracle)', () => {
    // Both entry points are gated on the user:manage:self pseudo-perm, so without a
    // self-scope guard ANY member could file for ANY roster handle — and the lookup
    // resolves that user's permission-gated discord_id into the row.
    it('refuses a non-recruiter filing for someone ELSE\'s handle (no insert)', async () => {
        h.state.rows.users = [{ id: 42, organization_id: ORG, name: 'Victim', discord_id: 'secret-snowflake' }];
        await expect(
            createHRApplication(
                { rsiHandle: 'victim', userId: 1, user: { rsiHandle: 'attacker', permissions: ['user:manage:self'] } } as any,
                ORG,
            ),
        ).rejects.toThrow(/only file an application for your own RSI handle/i);
        expect(h.state.touched.hr_applications || 0).toBe(0);
    });

    it('refuses when the actor has no resolvable handle (fail closed)', async () => {
        await expect(
            createHRApplication({ rsiHandle: 'victim', userId: 1 } as any, ORG),
        ).rejects.toThrow(/only file an application for your own RSI handle/i);
        expect(h.state.touched.hr_applications || 0).toBe(0);
    });

    // The stub assigns id 1000 on insert but does not persist it, so the post-insert
    // addApplicationLog existence check needs the row seeded for the success paths.
    const seedInsertedApp = () => { h.state.rows.hr_applications = [{ id: 1000, organization_id: ORG }]; };

    it('allows a non-recruiter filing for their OWN handle (case-insensitive)', async () => {
        seedInsertedApp();
        await createHRApplication(
            { rsiHandle: 'MyHandle', userId: 1, user: { rsiHandle: 'myhandle', permissions: ['user:manage:self'] } } as any,
            ORG,
        );
        expect(h.state.touched.hr_applications).toBe(1);
    });

    it('allows a recruiter filing for another handle (the staff flows)', async () => {
        seedInsertedApp();
        await createHRApplication({ rsiHandle: 'prospect', userId: 1, user: RECRUITER } as any, ORG);
        expect(h.state.touched.hr_applications).toBe(1);
    });

    it('returns only the id — applicant_discord_id is never echoed back', async () => {
        seedInsertedApp();
        h.state.rows.users = [{ id: 42, organization_id: ORG, name: 'Victim', discord_id: 'secret-snowflake' }];
        await createHRApplication({ rsiHandle: 'victim', userId: 1, user: RECRUITER } as any, ORG);
        // The stub cannot project columns, so pin the RETURNING clause itself.
        expect(h.state.lastSelect.hr_applications).toBe('id');
    });
});

describe('position/legislation FKs must be in-org', () => {
    it('createLegislation refuses a foreign sponsor position (no insert)', async () => {
        h.state.rows.government_positions = [{ id: 5, organization_id: FOREIGN }];
        await expect(
            createLegislation({ title: 'T', sponsorPositionId: 5, userId: 1 } as any, ORG),
        ).rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.government_legislation || 0).toBe(0);
    });

    it('updateLegislation refuses a foreign sponsor position (no update)', async () => {
        h.state.rows.government_legislation = [{ id: 1, organization_id: ORG, status: 'Draft', author_id: 1 }];
        h.state.rows.government_positions = [{ id: 5, organization_id: FOREIGN }];
        await expect(
            updateLegislation(1, { sponsorPositionId: 5 } as any, ORG, 1),
        ).rejects.toThrow(RECORD_GONE);
        // Only the status-probe select ran; no UPDATE was issued.
        expect(h.state.touched.government_legislation || 0).toBe(0);
    });
});

// =============================================================================
// Caller-side half of the shared id validator (lib/db/assertIds.ts)
// =============================================================================
// The guards above all check an id and then the caller writes it. The bug was in
// the SECOND step: the helpers narrowed the client array with
// `typeof id === 'number'` and DROPPED the rest from the check, while the caller
// went on to persist its OWN raw array. PostgREST casts a numeric STRING into an
// int4 column, so ['4211'] was never org-checked and still landed — a cross-tenant
// write, plus a read oracle on the foreign row through the FK-resolved embeds.
//
// assertIdsInOrg now REFUSES a non-id and RETURNS the validated set. The unit
// matrix for the helper lives in tests/assertIdsInOrg.test.ts; what follows is the
// part that actually bled — that each call site refuses the write outright and
// persists the VALIDATED array, never the caller's raw one. `h.state.inserts`
// records the exact rows, because a passing "it threw" assertion says nothing
// about what the child table received.

/** Rows the child table actually received (empty when it was never written). */
const insertedInto = (table: string) => h.state.inserts[table] || [];

describe('assertIds — updateUserClearance markers (user_limiting_markers)', () => {
    const seedTarget = () => {
        h.state.rows.users = [{ id: 7, organization_id: ORG, clearance_level_id: null }, { id: 1, organization_id: ORG, clearance_level_id: 3 }];
        // The actor's own clearance + held markers — the ceiling the grant clamp
        // compares against. Seeded at the same level/marker the tests grant.
        h.state.rows.user_limiting_markers = [{ user_id: 1, marker_id: 3 }];
    };

    it('refuses a numeric-STRING marker id — nothing is written to user_limiting_markers', async () => {
        // Pre-fix: '9' was filtered OUT of the org check, then written raw and cast
        // into marker_id — attaching another org's marker to our user.
        seedTarget();
        h.state.rows.security_limiting_markers = [{ id: 9, organization_id: FOREIGN }];
        await expect(updateUserClearance(7, 1, null, ['9'] as unknown as number[], ORG))
            .rejects.toThrow(RECORD_GONE);
        expect(insertedInto('user_limiting_markers')).toEqual([]);
        expect(h.state.touched.users || 0).toBe(0);
    });

    it('refuses a MIXED [3, "9"] array even though the in-org 3 satisfies the count check', async () => {
        // The exact shape the old count-based check could not see: the survivor
        // count matched, so the whole raw array was persisted.
        seedTarget();
        h.state.rows.security_limiting_markers = [
            { id: 3, organization_id: ORG },
            { id: 9, organization_id: FOREIGN },
        ];
        await expect(updateUserClearance(7, 1, null, [3, '9'] as unknown as number[], ORG))
            .rejects.toThrow(RECORD_GONE);
        expect(insertedInto('user_limiting_markers')).toEqual([]);
    });

    it('writes exactly ONE row for an in-org duplicate [3, 3] (the returned set is de-duplicated)', async () => {
        seedTarget();
        h.state.rows.security_limiting_markers = [{ id: 3, organization_id: ORG }];
        await updateUserClearance(7, 1, null, [3, 3], ORG);
        expect(insertedInto('user_limiting_markers')).toEqual([{ user_id: 7, marker_id: 3 }]);
    });

    it('an absent marker list stays legal (level-only change, no marker rows)', async () => {
        seedTarget();
        h.state.rows.security_clearances = [{ id: 3, organization_id: ORG, level: 1 }];
        await updateUserClearance(7, 1, 3, [], ORG);
        expect(h.state.touched.users).toBe(1);
        expect(insertedInto('user_limiting_markers')).toEqual([]);
    });
});

describe('assertIds — bulkUpdateUserClearances markers (both marker modes)', () => {
    const seedTargets = () => {
        h.state.rows.users = [{ id: 7, organization_id: ORG, clearance_level_id: null }, { id: 1, organization_id: ORG, clearance_level_id: 3 }];
        h.state.rows.user_limiting_markers = [{ user_id: 1, marker_id: 3 }];
    };

    for (const mode of ['replace', 'add'] as const) {
        it(`${mode}: refuses a numeric-STRING marker id before touching anyone`, async () => {
            seedTargets();
            h.state.rows.security_limiting_markers = [{ id: 9, organization_id: FOREIGN }];
            await expect(bulkUpdateUserClearances([7], 1, undefined, ['9'] as unknown as number[], mode, ORG))
                .rejects.toThrow(RECORD_GONE);
            expect(insertedInto('user_limiting_markers')).toEqual([]);
            expect(h.state.touched.users || 0).toBe(0);
        });

        it(`${mode}: refuses a MIXED [3, "9"] array (the in-org 3 does not launder it)`, async () => {
            seedTargets();
            h.state.rows.security_limiting_markers = [
                { id: 3, organization_id: ORG },
                { id: 9, organization_id: FOREIGN },
            ];
            await expect(bulkUpdateUserClearances([7], 1, undefined, [3, '9'] as unknown as number[], mode, ORG))
                .rejects.toThrow(RECORD_GONE);
            expect(insertedInto('user_limiting_markers')).toEqual([]);
        });

        it(`${mode}: writes exactly ONE row per user for an in-org duplicate [3, 3]`, async () => {
            seedTargets();
            h.state.rows.security_limiting_markers = [{ id: 3, organization_id: ORG }];
            const res = await bulkUpdateUserClearances([7], 1, undefined, [3, 3], mode, ORG);
            expect(res).toEqual({ updated: 1, total: 1 });
            expect(insertedInto('user_limiting_markers')).toEqual([{ user_id: 7, marker_id: 3 }]);
        });

        it(`${mode}: an absent marker list stays legal`, async () => {
            seedTargets();
            const res = await bulkUpdateUserClearances([7], 1, undefined, [], mode, ORG);
            // User 7 holds no marker: Replace with none and Add with none, no level sent, change nothing, so count nobody.
            expect(res).toEqual({ updated: 0, total: 1 });
            expect(insertedInto('user_limiting_markers')).toEqual([]);
        });
    }
});

describe('assertIds — HR interview panel (hr_interview_panel)', () => {
    const APP = 'app-1';
    const seedApp = () => { h.state.rows.hr_applications = [{ id: APP, organization_id: ORG }]; };
    const seedPanelCandidates = () => {
        h.state.rows.users = [
            { id: 4, organization_id: ORG },
            { id: 5, organization_id: ORG },
            { id: 9, organization_id: FOREIGN },
        ];
    };
    // Interview row the update path resolves its org through (embed is pre-baked:
    // the stub does not join).
    const seedInterview = () => {
        h.state.rows.hr_interviews = [{
            id: 'int-1', application: { organization_id: ORG }, application_id: APP, interviewer_id: 4,
        }];
    };
    const newInterview = (panelMemberIds: unknown[]) => ({
        organizationId: ORG, applicationId: APP, interviewerId: 4,
        scheduledAt: '2026-09-01T10:00:00Z', panelMemberIds,
    } as any);

    it('createHRInterview refuses a numeric-STRING panel member (no interview, no panel row)', async () => {
        // A foreign panel member would see this org's applicant PII on their interview list.
        seedApp(); seedPanelCandidates();
        await expect(createHRInterview(newInterview(['9'])))
            .rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.hr_interviews || 0).toBe(0);
        expect(insertedInto('hr_interview_panel')).toEqual([]);
    });

    it('createHRInterview refuses a MIXED [5, "9"] panel', async () => {
        seedApp(); seedPanelCandidates();
        await expect(createHRInterview(newInterview([5, '9'])))
            .rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.hr_interviews || 0).toBe(0);
        expect(insertedInto('hr_interview_panel')).toEqual([]);
    });

    it('createHRInterview writes the VALIDATED panel — one row for a duplicate [5, 5]', async () => {
        seedApp(); seedPanelCandidates();
        await createHRInterview(newInterview([5, 5]));
        expect(insertedInto('hr_interview_panel')).toEqual([{ interview_id: 1000, user_id: 5 }]);
    });

    it('createHRInterview with no panel writes no panel rows', async () => {
        seedApp(); seedPanelCandidates();
        await createHRInterview({ organizationId: ORG, applicationId: APP, interviewerId: 4, scheduledAt: '2026-09-01T10:00:00Z' } as any);
        expect(h.state.touched.hr_interviews).toBe(1);
        expect(insertedInto('hr_interview_panel')).toEqual([]);
    });

    it('updateHRInterview refuses a numeric-STRING panel member (hr_interview_panel untouched)', async () => {
        seedApp(); seedPanelCandidates(); seedInterview();
        await expect(updateHRInterview('int-1', { panelMemberIds: ['9'] } as any, 0, ORG))
            .rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.hr_interviews || 0).toBe(0);
        expect(h.state.touched.hr_interview_panel || 0).toBe(0);
        expect(insertedInto('hr_interview_panel')).toEqual([]);
    });

    it('updateHRInterview refuses a MIXED [5, "9"] panel', async () => {
        seedApp(); seedPanelCandidates(); seedInterview();
        await expect(updateHRInterview('int-1', { panelMemberIds: [5, '9'] } as any, 0, ORG))
            .rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.hr_interviews || 0).toBe(0);
        expect(insertedInto('hr_interview_panel')).toEqual([]);
    });

    it('updateHRInterview replaces the panel with the VALIDATED set (duplicate [5, 5] → one row)', async () => {
        seedApp(); seedPanelCandidates(); seedInterview();
        await updateHRInterview('int-1', { panelMemberIds: [5, 5] } as any, 0, ORG);
        expect(insertedInto('hr_interview_panel')).toEqual([{ interview_id: 'int-1', user_id: 5 }]);
    });
});

describe('assertIds — government position FKs (legislation + motions)', () => {
    it('createLegislation refuses a numeric-STRING sponsor position (no insert)', async () => {
        h.state.rows.government_positions = [{ id: 5, organization_id: FOREIGN }];
        await expect(createLegislation({ title: 'T', sponsorPositionId: '5', userId: 1 } as any, ORG))
            .rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.government_legislation || 0).toBe(0);
        expect(insertedInto('government_legislation')).toEqual([]);
    });

    it('createLegislation persists the VALIDATED sponsor id (a number, from the checked set)', async () => {
        h.state.rows.government_positions = [{ id: 3, organization_id: ORG }];
        await createLegislation({ title: 'T', sponsorPositionId: 3, userId: 1 } as any, ORG);
        expect(insertedInto('government_legislation')[0]).toMatchObject({ sponsor_position_id: 3 });
    });

    it('createLegislation with no sponsor stays legal (null, no denial)', async () => {
        await createLegislation({ title: 'T', userId: 1 } as any, ORG);
        expect(insertedInto('government_legislation')[0]).toMatchObject({ sponsor_position_id: null });
    });

    it('updateLegislation refuses a numeric-STRING sponsor position (no update)', async () => {
        h.state.rows.government_legislation = [{ id: 1, organization_id: ORG, status: 'Draft', author_id: 1 }];
        h.state.rows.government_positions = [{ id: 5, organization_id: FOREIGN }];
        await expect(updateLegislation(1, { sponsorPositionId: '5' } as any, ORG, 1))
            .rejects.toThrow(RECORD_GONE);
        expect(h.state.touched.government_legislation || 0).toBe(0);
    });

    it('createMotion refuses a numeric-STRING restricted position (no insert)', async () => {
        h.state.rows.government_positions = [{ id: 9, organization_id: FOREIGN }];
        await expect(createMotion({ title: 'M', restrictedToPositionIds: ['9'] } as any, ORG, { id: 1, permissions: ['gov:manage'] }))
            .rejects.toThrow(RECORD_GONE);
        expect(insertedInto('government_motions')).toEqual([]);
    });

    it('createMotion refuses a MIXED [3, "9"] restriction list', async () => {
        h.state.rows.government_positions = [
            { id: 3, organization_id: ORG },
            { id: 9, organization_id: FOREIGN },
        ];
        await expect(createMotion({ title: 'M', restrictedToPositionIds: [3, '9'] } as any, ORG, { id: 1, permissions: ['gov:manage'] }))
            .rejects.toThrow(RECORD_GONE);
        expect(insertedInto('government_motions')).toEqual([]);
    });

    it('createMotion persists the VALIDATED array, not the caller\'s raw one', async () => {
        h.state.rows.government_positions = [
            { id: 3, organization_id: ORG },
            { id: 4, organization_id: ORG },
        ];
        await createMotion({ title: 'M', restrictedToPositionIds: [3, 3, 4] } as any, ORG, { id: 1, permissions: ['gov:manage'] });
        // Raw would have been [3, 3, 4]; restricted_to_position_ids is read back as
        // the eligibility list, so a duplicate is a live correctness bug too.
        expect(insertedInto('government_motions')[0]).toMatchObject({ restricted_to_position_ids: [3, 4] });
    });

    it('createMotion with no restriction list stays open to everyone (null)', async () => {
        await createMotion({ title: 'M' } as any, ORG, { id: 1, permissions: ['gov:manage'] });
        expect(insertedInto('government_motions')[0]).toMatchObject({ restricted_to_position_ids: null });
    });
});

// The duty crew writes. Every crew id (join, set, both stand-downs) goes through assertElementInOrg and every hull id
// (duty:set_hull) through assertHullInOrg before anything is read through it or written; another org's id is a
// SecurityDenial (authz.cross_org.denied) and nothing is touched. The writers' own refusals are tests/crewLifecycle.test.ts
// and tests/crewHullBooking.test.ts (cross-org join and hull, against the duty fake).
describe('Crew and hull ids from the wire', () => {
    const CREW = 'c0c0c0c0-0000-4000-8000-0000000000aa';
    it("assertElementInOrg refuses another org's crew, and a malformed id, with no write", async () => {
        const { assertElementInOrg } = await import('../lib/db/dutyCrews');
        const { SecurityDenial } = await import('../lib/errors');
        h.state.rows.duty_elements = [{ id: CREW, organization_id: FOREIGN, kind: 'crew', callsign: 'Rescue 1', stood_down_at: null }];
        await expect(assertElementInOrg(ORG, CREW, 1)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertElementInOrg(ORG, "1' OR 1=1", 1)).rejects.toBeInstanceOf(SecurityDenial);
        expect(Object.values(h.state.touched).reduce((a, b) => a + b, 0)).toBe(0);
        h.state.rows.duty_elements[0].organization_id = ORG;
        await expect(assertElementInOrg(ORG, CREW, 1)).resolves.toMatchObject({ id: CREW });
    });

    it("assertHullInOrg refuses another org's hull with no write", async () => {
        const { assertHullInOrg } = await import('../lib/db/fleetBookings');
        const { SecurityDenial } = await import('../lib/errors');
        h.state.rows.user_ships = [{ id: 9, organization_id: FOREIGN, user_id: 1, status: 'Active', org_owned: false, archived_at: null, custom_name: null }];
        await expect(assertHullInOrg(ORG, 9, 1)).rejects.toBeInstanceOf(SecurityDenial);
        expect(Object.values(h.state.touched).reduce((a, b) => a + b, 0)).toBe(0);
        h.state.rows.user_ships[0].organization_id = ORG;
        await expect(assertHullInOrg(ORG, 9, 1)).resolves.toMatchObject({ id: 9 });
    });

    // A loan's id and a borrower's id from the wire (fleet:return_loan / extend / nudge / name_borrower, fleet:lend).
    it("assertLoanInOrg and assertBorrowerInOrg refuse another org's loan or member, and a malformed id, with no write", async () => {
        const { assertLoanInOrg, assertBorrowerInOrg } = await import('../lib/db/fleetLoans');
        const { SecurityDenial } = await import('../lib/errors');
        const LOAN = 'a1a1a1a1-0000-4000-8000-0000000000aa';
        h.state.rows.fleet_loans = [{ id: LOAN, organization_id: FOREIGN, user_ship_id: 9, source: 'issued', returned_at: null }];
        h.state.rows.users = [{ id: 44, organization_id: FOREIGN, role_id: 2, deleted_at: null, departed_at: null }];
        await expect(assertLoanInOrg(ORG, { id: 1 }, LOAN)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertLoanInOrg(ORG, { id: 1 }, "1' OR 1=1")).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertBorrowerInOrg(ORG, 1, 44)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertBorrowerInOrg(ORG, 1, '44 OR 1=1')).rejects.toBeInstanceOf(SecurityDenial);
        expect(Object.values(h.state.touched).reduce((a, b) => a + b, 0)).toBe(0);
        h.state.rows.fleet_loans[0].organization_id = ORG;
        h.state.rows.users[0].organization_id = ORG;
        await expect(assertLoanInOrg(ORG, { id: 1 }, LOAN)).resolves.toMatchObject({ id: LOAN });
        await expect(assertBorrowerInOrg(ORG, 1, 44)).resolves.toMatchObject({ id: 44 });
    });

    // A repair's id and an assignee's id from the wire (fleet:take_repair / assign / update / parts / close / withdraw).
    it("assertRepairInOrg and assertRepairAssignee refuse another org's repair or member, and a malformed id, with no write", async () => {
        const { assertRepairInOrg, assertRepairAssignee } = await import('../lib/db/fleetRepairs');
        const { SecurityDenial } = await import('../lib/errors');
        const REPAIR = 'a1a1a1a1-0000-4000-8000-0000000000ab';
        h.state.rows.fleet_repairs = [{ id: REPAIR, organization_id: FOREIGN, user_ship_id: 9, state: 'open', version: 0 }];
        h.state.rows.users = [{ id: 45, organization_id: FOREIGN, role_id: 2, deleted_at: null, departed_at: null }];
        await expect(assertRepairInOrg(ORG, { id: 1 }, REPAIR)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertRepairInOrg(ORG, { id: 1 }, "1' OR 1=1")).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertRepairAssignee(ORG, 1, 45)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertRepairAssignee(ORG, 1, '45 OR 1=1')).rejects.toBeInstanceOf(SecurityDenial);
        expect(Object.values(h.state.touched).reduce((a, b) => a + b, 0)).toBe(0);
        h.state.rows.fleet_repairs[0].organization_id = ORG;
        await expect(assertRepairInOrg(ORG, { id: 1 }, REPAIR)).resolves.toMatchObject({ id: REPAIR });
    });

    // A diagram's, element's and slot's id and a command group's id from the wire (fleet:rename_diagram …,
    // add_element / update_element's fleetGroupId, place_node's elementId, move_node's nodeId). An element of ANOTHER
    // diagram of this org is refused the same way (039's key admits only the slot's own diagram's elements).
    it("the diagram asserts refuse another org's diagram, element, slot and command group, an element of another diagram, and a malformed id, with no write", async () => {
        const { assertDiagramInOrg, assertElementInDiagram, assertNodeInOrg, assertDiagramGroupInOrg } = await import('../lib/db/fleetDiagrams');
        const { SecurityDenial } = await import('../lib/errors');
        const DGM = 'd1d1d1d1-0000-4000-8000-0000000000aa';
        const DGM2 = 'd1d1d1d1-0000-4000-8000-0000000000ab';
        const EL = 'd1d1d1d1-0000-4000-8000-0000000000ac';
        const NODE = 'd1d1d1d1-0000-4000-8000-0000000000ad';
        h.state.rows.fleet_diagrams = [
            { id: DGM, organization_id: FOREIGN, archived_at: null },
            { id: DGM2, organization_id: ORG, archived_at: null },
        ];
        h.state.rows.fleet_diagram_elements = [{ id: EL, organization_id: FOREIGN, diagram_id: DGM }];
        h.state.rows.fleet_diagram_nodes = [{ id: NODE, organization_id: FOREIGN, diagram_id: DGM }];
        h.state.rows.fleet_groups = [{ id: 31, organization_id: FOREIGN }];
        await expect(assertDiagramInOrg(ORG, { id: 1 }, DGM)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertDiagramInOrg(ORG, { id: 1 }, "1' OR 1=1")).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertElementInDiagram(ORG, { id: 1 }, DGM, EL)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertNodeInOrg(ORG, { id: 1 }, NODE)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertDiagramGroupInOrg(ORG, 1, 31)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertDiagramGroupInOrg(ORG, 1, '31 OR 1=1')).rejects.toBeInstanceOf(SecurityDenial);
        expect(Object.values(h.state.touched).reduce((a, b) => a + b, 0)).toBe(0);
        for (const t of ['fleet_diagrams', 'fleet_diagram_elements', 'fleet_diagram_nodes', 'fleet_groups']) for (const r of h.state.rows[t]) r.organization_id = ORG;
        // In this org now, but the element is still another diagram's.
        await expect(assertElementInDiagram(ORG, { id: 1 }, DGM2, EL)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertDiagramInOrg(ORG, { id: 1 }, DGM)).resolves.toMatchObject({ id: DGM });
        await expect(assertElementInDiagram(ORG, { id: 1 }, DGM, EL)).resolves.toMatchObject({ id: EL });
        await expect(assertNodeInOrg(ORG, { id: 1 }, NODE)).resolves.toMatchObject({ node: { id: NODE } });
        await expect(assertDiagramGroupInOrg(ORG, 1, 31)).resolves.toBe(31);
    });
});

// The slot ids from the wire. Every one (claim, drop, remove, duty:start's watchId) goes through
// assertWatchInOrg before the mode is read or anything is written; another org's slot, and a malformed id, is a
// SecurityDenial (authz.cross_org.denied) and nothing is touched. The writers' in-org behaviour is
// tests/watchClaimDrop.test.ts and tests/watchStartEndTime.test.ts (against the duty fake).
describe('Slot ids from the wire', () => {
    const SLOT = 'e1e1e1e1-0000-4000-8000-0000000000bb';
    const seedForeignSlot = () => {
        const at = Date.now();
        h.state.rows.duty_watches = [{
            id: SLOT, organization_id: FOREIGN, capability: null, holder_id: 1,
            starts_at: new Date(at + 3_600_000).toISOString(), ends_at: new Date(at + 7_200_000).toISOString(),
        }];
    };
    it("assertWatchInOrg refuses another org's slot, and a malformed id, with no write", async () => {
        const { assertWatchInOrg } = await import('../lib/db/dutyWatches');
        const { SecurityDenial } = await import('../lib/errors');
        seedForeignSlot();
        await expect(assertWatchInOrg(ORG, SLOT, 1)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assertWatchInOrg(ORG, "1' OR 1=1", 1)).rejects.toBeInstanceOf(SecurityDenial);
        expect(Object.values(h.state.touched).reduce((a, b) => a + b, 0)).toBe(0);
        h.state.rows.duty_watches[0].organization_id = ORG;
        await expect(assertWatchInOrg(ORG, SLOT, 1)).resolves.toMatchObject({ id: SLOT });
    });

    it("claim, drop, remove and duty:start's watchId refuse another org's slot before anything is written", async () => {
        const { claimWatch, dropWatch, removeWatch } = await import('../lib/db/dutyWatches');
        const { startShift } = await import('../lib/db/duty');
        const { SecurityDenial } = await import('../lib/errors');
        seedForeignSlot();
        await expect(claimWatch({ organizationId: ORG, userId: 1, watchId: SLOT })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(dropWatch({ organizationId: ORG, userId: 1, watchId: SLOT })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(removeWatch({ organizationId: ORG, removedBy: 1, watchId: SLOT })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(startShift({ organizationId: ORG, userId: 1, watchId: SLOT })).rejects.toBeInstanceOf(SecurityDenial);
        expect(Object.values(h.state.touched).reduce((a, b) => a + b, 0)).toBe(0);
        expect(h.state.rows.duty_watches[0]).toMatchObject({ organization_id: FOREIGN, holder_id: 1 });
    });
});

// The Academy's build side. Every id from the wire (a course's unit, minimum rank, each certificate and
// specialisation it asks for; a lesson and a competency to link or to link a new lesson to; a watch's course and run)
// is asserted this org's before anything is read through it or written; another org's id is a SecurityDenial
// (authz.cross_org.denied) and nothing is touched. The writers' in-org behaviour is tests/academyRequirementsAdvise,
// academyPhaseGatesWrites and academyWatchFires (against the Academy row store).
describe('Academy build ids from the wire', () => {
    const course = (id: string, org: string) => ({ id, organization_id: org, title: id, status: 'draft', access: 'gated', delivery: 'cohort', certification_id: null, created_by: 1 });
    beforeEach(() => {
        h.state.rows.academy_courses = [course('c-mine', ORG), { ...course('c-theirs', FOREIGN), status: 'published' }];
        h.state.rows.units = [{ id: 31, organization_id: FOREIGN }, { id: 32, organization_id: ORG }];
        h.state.rows.ranks = [{ id: 41, organization_id: FOREIGN }];
        h.state.rows.certifications = [{ id: 51, organization_id: FOREIGN }];
        h.state.rows.specialization_tags = [{ id: 61, organization_id: FOREIGN }];
        h.state.rows.academy_modules = [{ id: 7, course_id: 'c-theirs' }, { id: 8, course_id: 'c-mine' }];
        h.state.rows.academy_lessons = [{ id: 70, module_id: 7 }, { id: 90, module_id: 8 }];
        h.state.rows.academy_outcomes = [{ id: 80, course_id: 'c-theirs' }, { id: 91, course_id: 'c-mine' }];
        h.state.rows.academy_sessions = [{ id: 's-theirs', organization_id: FOREIGN, course_id: 'c-theirs', status: 'scheduled', enrollment_open: true, is_implicit: false }];
    });
    const nothingTouched = () => expect(Object.values(h.state.touched).reduce((a, b) => a + b, 0)).toBe(0);

    it("a course's unit, minimum rank, certificate and specialisation: another org's is refused, nothing written", async () => {
        const { setCourseRequirements } = await import('../lib/db/academy/build');
        const { SecurityDenial } = await import('../lib/errors');
        for (const input of [
            { unitId: 31 }, { minRankId: 41 }, { unitId: '31' },
            { requirements: [{ kind: 'certification', certificationId: 51 }] },
            { requirements: [{ kind: 'specialisation', specialisationId: 61 }] },
        ]) {
            await expect(setCourseRequirements(ORG, 'c-mine', 1, true, input), JSON.stringify(input)).rejects.toBeInstanceOf(SecurityDenial);
        }
        nothingTouched();
        await setCourseRequirements(ORG, 'c-mine', 1, true, { unitId: 32 });
        expect(h.state.lastUpdate.academy_courses).toMatchObject({ unit_id: 32 });
    });

    it("a lesson and a competency to link: another org's either one is refused, nothing written", async () => {
        const { linkLessonOutcome } = await import('../lib/db/academy/build');
        const { SecurityDenial } = await import('../lib/errors');
        await expect(linkLessonOutcome(ORG, 70, 91, true, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(linkLessonOutcome(ORG, 90, 80, true, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(linkLessonOutcome(ORG, 90, 80, false, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        nothingTouched();
    });

    it("a new lesson's competencies: another org's is refused before the lesson is written", async () => {
        const { createLesson } = await import('../lib/db/academy');
        const { SecurityDenial } = await import('../lib/errors');
        await expect(createLesson(ORG, 8, 1, true, { title: 'Lesson', outcomeIds: [80] })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(createLesson(ORG, 8, 1, true, { title: 'Lesson', outcomeIds: [999] })).rejects.toBeInstanceOf(SecurityDenial);
        nothingTouched();
    });

    it("a watch's course and run: another org's is refused, nothing written", async () => {
        const { watchCourse, unwatchCourse } = await import('../lib/db/academy/build');
        const { SecurityDenial } = await import('../lib/errors');
        await expect(watchCourse(ORG, 1, 'c-theirs')).rejects.toBeInstanceOf(SecurityDenial);
        await expect(watchCourse(ORG, 1, 'c-mine', 's-theirs')).rejects.toBeInstanceOf(SecurityDenial);
        await expect(unwatchCourse(ORG, 1, 'c-theirs')).rejects.toBeInstanceOf(SecurityDenial);
        await expect(unwatchCourse(ORG, 1, 'c-mine', 's-theirs')).rejects.toBeInstanceOf(SecurityDenial);
        nothingTouched();
    });
});

// The certificate's withdraw and its review take a client-supplied certificate id (and member id) and assert each
// in-org before anything is deleted, renewed or written to the history: another org's certificate, even one the
// member holds from before, is the cross-org denial with nothing touched (no holding deleted or renewed, no line).
describe('Withdraw and review assert the certificate and the member in-org', () => {
    beforeEach(() => {
        h.state.rows.users = [{ id: 7, organization_id: ORG }, { id: 8, organization_id: FOREIGN }];
        h.state.rows.certifications = [{ id: 51, organization_id: FOREIGN, name: 'Theirs' }, { id: 52, organization_id: ORG, name: 'Ours' }];
        h.state.rows.user_certifications = [{ user_id: 7, certification_id: 51 }, { user_id: 8, certification_id: 52 }];
    });

    it("another org's certificate: refused, nothing touched", async () => {
        const { SecurityDenial } = await import('../lib/errors');
        const { revokeCertification, reviewCertification } = await import('../lib/db/system');
        await expect(revokeCertification(7, 51, ORG, 1)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(reviewCertification(7, 51, 1, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.state.touched.user_certifications || 0).toBe(0);
        expect(h.state.touched.member_record_events || 0).toBe(0);
    });

    it("another org's member: refused, nothing touched", async () => {
        const { SecurityDenial } = await import('../lib/errors');
        const { revokeCertification, reviewCertification } = await import('../lib/db/system');
        await expect(revokeCertification(8, 52, ORG, 1)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(reviewCertification(8, 52, 1, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.state.touched.user_certifications || 0).toBe(0);
        expect(h.state.touched.member_record_events || 0).toBe(0);
    });
});

// The run side. Every id from the wire (a run, a competency, each enrolment in an attendance batch, a column or a Clear)
// is asserted this org's, and each enrolment on THIS run, before anything is written; one that is not refuses the whole
// batch (authz.cross_org.denied) with nothing touched. A member's answer and the run's reads give another org's run the
// one 404. In-org behaviour: tests/academyRunFacts, academyVerdictNotes, academyRunReaders (the Academy row store).
describe('Academy run ids from the wire', () => {
    beforeEach(() => {
        h.state.rows.academy_courses = [
            { id: 'c-mine', organization_id: ORG, title: 'Mine', status: 'published', access: 'gated', delivery: 'cohort', certification_id: null, created_by: 1 },
            { id: 'c-theirs', organization_id: FOREIGN, title: 'Theirs', status: 'published', access: 'gated', delivery: 'cohort', certification_id: null, created_by: 2 },
        ];
        h.state.rows.academy_sessions = [
            { id: 's-mine', organization_id: ORG, course_id: 'c-mine', title: 'Run', status: 'scheduled', enrollment_open: true, is_implicit: false },
            { id: 's-mine-2', organization_id: ORG, course_id: 'c-mine', title: 'Run two', status: 'scheduled', enrollment_open: true, is_implicit: false },
            { id: 's-theirs', organization_id: FOREIGN, course_id: 'c-theirs', title: 'Theirs', status: 'scheduled', enrollment_open: true, is_implicit: false },
        ];
        h.state.rows.academy_outcomes = [{ id: 80, course_id: 'c-theirs' }, { id: 91, course_id: 'c-mine' }];
        h.state.rows.academy_enrollments = [
            { id: 'e-mine', organization_id: ORG, session_id: 's-mine', student_id: 7, status: 'in_progress', recommended_at: null, attendance: 'present' },
            { id: 'e-other-run', organization_id: ORG, session_id: 's-mine-2', student_id: 8, status: 'in_progress', recommended_at: null, attendance: 'present' },
            { id: 'e-theirs', organization_id: FOREIGN, session_id: 's-theirs', student_id: 9, status: 'in_progress', recommended_at: null, attendance: 'present' },
        ];
    });
    const nothingTouched = () => expect(Object.values(h.state.touched).reduce((a, b) => a + b, 0)).toBe(0);

    it("attendance: another org's enrolment, another run's, or another org's run refuses the batch, nothing written", async () => {
        const { setAttendance } = await import('../lib/db/academy/runs');
        const { SecurityDenial } = await import('../lib/errors');
        for (const other of ['e-theirs', 'e-other-run']) {
            await expect(setAttendance(ORG, 's-mine', [{ enrollmentId: 'e-mine', attendance: 'present' }, { enrollmentId: other, attendance: 'absent' }], 1, true), other)
                .rejects.toBeInstanceOf(SecurityDenial);
        }
        await expect(setAttendance(ORG, 's-theirs', [{ enrollmentId: 'e-theirs', attendance: 'absent' }], 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        nothingTouched();
    });

    it("a verdict, a column and a Clear: another org's competency or enrolment, or another run's, is refused, nothing written", async () => {
        const { assessOutcome, assessOutcomesBulk, clearOutcomes } = await import('../lib/db/academy/verdicts');
        const { SecurityDenial } = await import('../lib/errors');
        await expect(assessOutcome(ORG, 'e-mine', 80, 'competent', 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assessOutcome(ORG, 'e-theirs', 91, 'competent', 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assessOutcomesBulk(ORG, { sessionId: 's-mine', outcomeId: 80, verdict: 'competent', enrollmentIds: ['e-mine'] }, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assessOutcomesBulk(ORG, { sessionId: 's-mine', outcomeId: 91, verdict: 'competent', enrollmentIds: ['e-mine', 'e-theirs'] }, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(assessOutcomesBulk(ORG, { sessionId: 's-mine', outcomeId: '91', verdict: 'competent', enrollmentIds: ['e-mine'] }, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(clearOutcomes(ORG, { sessionId: 's-mine', outcomeId: 91, enrollmentIds: ['e-mine', 'e-other-run'] }, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(clearOutcomes(ORG, { sessionId: 's-theirs', outcomeId: 80, enrollmentIds: ['e-theirs'] }, 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        nothingTouched();
    });

    it("another org's run: the answer and the reads are the one 404, Run it again and the nudge the cross-org denial; nothing written", async () => {
        const { confirmAttendance, cloneSession, nudgeUnconfirmed } = await import('../lib/db/academy/runs');
        const { getSessionDetail, getEnrollmentDetail } = await import('../lib/db/academy');
        const { SecurityDenial } = await import('../lib/errors');
        await expect(confirmAttendance(ORG, 's-theirs', 9, 'yes')).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        await expect(getSessionDetail(ORG, 's-theirs', 1, true, true)).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        await expect(getEnrollmentDetail(ORG, 'e-theirs', 1, true, true)).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        await expect(cloneSession(ORG, 's-theirs', 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(nudgeUnconfirmed(ORG, 's-theirs', 1, true)).rejects.toBeInstanceOf(SecurityDenial);
        nothingTouched();
    });
});

// ── The Wiki's client-supplied ids ─────────────────────────────────────────────────────────────────────────
// A page's parent and its caveats are asserted in the caller's org before the write (no wiki_write_page call on a
// refusal); a link target is asserted in the org by kind (the catalogues are the platform's), one query a kind, and a
// target of another org is simply not there (the save stores it as a red link or plain text: no throw, no oracle).
describe('parent, caveats and link targets per kind must be in-org', () => {
    const PAGE = '5a000000-0000-4000-8000-000000000001';
    const THEIRS = '5a000000-0000-4000-8000-0000000000ff';
    const WRITER = { id: 1, clearanceLevel: { level: 5 }, limitingMarkers: [{ id: 7 }, { id: 8 }], permissions: ['wiki:view'] };
    const rpcs = () => h.state.touched.__rpc || 0;

    beforeEach(() => {
        h.state.rows.wiki_pages = [
            { id: PAGE, organization_id: ORG, classification_level: 0, content: { type: 'doc', content: [] }, parent_page_id: null, menu_structure_locked: false },
            { id: THEIRS, organization_id: FOREIGN, classification_level: 0 },
        ];
        h.state.rows.security_limiting_markers = [{ id: 7, organization_id: ORG }, { id: 8, organization_id: FOREIGN }];
    });

    it('createWikiPage refuses another org\'s parent and another org\'s caveat before any write', async () => {
        const { createWikiPage } = await import('../lib/db/wiki');
        const { SecurityDenial } = await import('../lib/errors');
        await expect(createWikiPage({ title: 'x', parentPageId: THEIRS }, 1, ORG, WRITER)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(createWikiPage({ title: 'x', parentPageId: THEIRS }, 1, ORG, WRITER)).rejects.toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        await expect(createWikiPage({ title: 'x', markerIds: [8] }, 1, ORG, WRITER)).rejects.toBeInstanceOf(SecurityDenial);
        expect(rpcs()).toBe(0);
    });

    it('updateWikiPage refuses another org\'s parent and another org\'s caveat before any write', async () => {
        const { updateWikiPage } = await import('../lib/db/wiki');
        const { SecurityDenial } = await import('../lib/errors');
        await expect(updateWikiPage(PAGE, { overwrite: true, parentPageId: THEIRS }, 1, ORG, WRITER)).rejects.toBeInstanceOf(SecurityDenial);
        await expect(updateWikiPage(PAGE, { overwrite: true, parentPageId: THEIRS }, 1, ORG, WRITER)).rejects.toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        await expect(updateWikiPage(PAGE, { overwrite: true, markerIds: [8] }, 1, ORG, WRITER)).rejects.toBeInstanceOf(SecurityDenial);
        expect(rpcs()).toBe(0);
        // The in-org caveat goes through.
        await updateWikiPage(PAGE, { overwrite: true, markerIds: [7] }, 1, ORG, WRITER);
        expect(rpcs()).toBe(1);
    });

    it('assertLinkTargets keeps only this org\'s targets, kind by kind (the platform catalogues by their own scope)', async () => {
        const { assertLinkTargets } = await import('../lib/db/wikiLinks');
        const OP = '0b000000-0000-4000-8000-000000000001'; const OP_X = '0b000000-0000-4000-8000-0000000000ff';
        const SUBJ = '5b000000-0000-4000-8000-000000000001'; const SUBJ_X = '5b000000-0000-4000-8000-0000000000ff';
        const REC = '9e000000-0000-4000-8000-000000000001'; const REC_X = '9e000000-0000-4000-8000-0000000000ff';
        const CRS = 'c0000000-0000-4000-8000-000000000001'; const CRS_X = 'c0000000-0000-4000-8000-0000000000ff';
        const both = (mine: string | number, theirs: string | number) => [{ id: mine, organization_id: ORG }, { id: theirs, organization_id: FOREIGN }];
        Object.assign(h.state.rows, {
            operations: both(OP, OP_X), units: both(31, 32), user_ships: both(51, 52), intel_subjects: both(SUBJ, SUBJ_X),
            intel_reports: both(REC, REC_X), service_requests: both('SR-AAAAAA', 'SR-ZZZZZZ'), academy_courses: both(CRS, CRS_X),
            blueprints: both(61, 62),
            users: [{ id: 11, organization_id: ORG, role_id: 902, deleted_at: null }, { id: 12, organization_id: FOREIGN, role_id: 902, deleted_at: null }],
            roles: [901, 902, 903, 904].map((id) => ({ id, organization_id: ORG, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 901], is_system: true })),
            quartermaster_catalog: [{ id: 71, organization_id: null }, { id: 72, organization_id: FOREIGN }],
            platform_ships: [{ id: 41 }],
        });
        const refs = [
            ['page', PAGE, THEIRS], ['operation', OP, OP_X], ['member', '11', '12'], ['unit', '31', '32'], ['hull', '51', '52'],
            ['subject', SUBJ, SUBJ_X], ['record', REC, REC_X], ['request', 'SR-AAAAAA', 'SR-ZZZZZZ'], ['course', CRS, CRS_X],
            ['blueprint', '61', '62'], ['item', '71', '72'],
        ] as const;
        const ok = await assertLinkTargets(ORG, refs.flatMap(([kind, mine, theirs]) => [{ kind, id: mine }, { kind, id: theirs }]));
        for (const [kind, mine, theirs] of refs) {
            expect(ok.has(`${kind}:${mine}`), `${kind} in-org`).toBe(true);
            expect(ok.has(`${kind}:${theirs}`), `${kind} of another org`).toBe(false);
        }
    });

    // A mark's page id is the client's; another org's page is refused (the page's gate, org-scoped) before any mark is
    // written or withdrawn and before a check stamps anything.
    it('a mark, its withdrawal and Mark as checked refuse another org\'s page before any write', async () => {
        const { markWikiPage, unmarkWikiPage, markWikiPageChecked } = await import('../lib/db/wikiMarks');
        const { SecurityDenial } = await import('../lib/errors');
        await expect(markWikiPage(ORG, WRITER, 1, { pageId: THEIRS, kind: 'helped' })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(markWikiPage(ORG, WRITER, 1, { pageId: THEIRS, kind: 'helped' })).rejects.toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        await expect(unmarkWikiPage(ORG, WRITER, 1, { pageId: THEIRS, kind: 'helped' })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(markWikiPageChecked(ORG, WRITER, 1, { pageId: THEIRS })).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.state.touched.wiki_page_marks ?? 0).toBe(0);
        expect(h.state.touched.wiki_pages ?? 0).toBe(0);
        // The in-org page takes the mark.
        await markWikiPage(ORG, WRITER, 1, { pageId: PAGE, kind: 'helped' });
        expect(h.state.touched.wiki_page_marks).toBe(1);
    });

    // The home save's featured and Start here ids are the client's; another org's page is refused (the one answer a missing
    // or unreadable page gets, tests/wikiHomeConfigGate.test.ts) before anything is written.
    it('the home save refuses another org\'s page as featured or as Start here before any write', async () => {
        const { updateWikiHomeConfig, WIKI_HOME_PAGE_GONE_WORDS } = await import('../lib/db/system');
        const { SecurityDenial } = await import('../lib/errors');
        h.state.rows.organizations = [{ id: ORG, features: {} }];
        h.state.rows.settings = [];
        for (const config of [{ featuredPageIds: [THEIRS] }, { featuredPageIds: [PAGE, THEIRS] }, { startHerePageId: THEIRS }]) {
            const e = await updateWikiHomeConfig(config, ORG, WRITER).then(() => null, (x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', message: WIKI_HOME_PAGE_GONE_WORDS });
        }
        expect(h.state.touched.settings ?? 0).toBe(0);
        // The in-org page is taken.
        await updateWikiHomeConfig({ featuredPageIds: [PAGE] }, ORG, WRITER);
        expect(h.state.touched.settings).toBe(1);
    });

    // A path tick's path and step, and a draft's page and a new page's parent, are the client's; another org's page is
    // refused (the one answer a missing or unreadable page gets) before anything is written.
    it('a path tick refuses another org\'s path or step, and a draft another org\'s page or parent, before any write', async () => {
        const { setWikiPathStep, WIKI_PATH_STEP_GONE_WORDS } = await import('../lib/db/wikiPaths');
        const { saveWikiDraft, WIKI_DRAFT_PARENT_WORDS } = await import('../lib/db/wikiDrafts');
        const { SecurityDenial } = await import('../lib/errors');
        const { WIKI_GONE_WORDS, WIKI_WRITE_GONE_WORDS } = await import('../lib/db/wikiGate');
        const STEP = '5a000000-0000-4000-8000-000000000002';
        const linkTo = (id: string, nid: string) => ({ type: 'wikilink', attrs: { kind: 'page', id, nid } });
        Object.assign(h.state.rows.wiki_pages[0], { template: 'onboarding', content: { type: 'doc', content: [{ type: 'paragraph', content: [linkTo(STEP, 'nidStepIn01'), linkTo(THEIRS, 'nidStepX001')] }] } });
        h.state.rows.wiki_pages.push({ id: STEP, organization_id: ORG, classification_level: 0, title: 'Step', template: 'plain', reading_minutes: null, word_count: 0 });
        h.state.rows.wiki_page_links = [];
        h.state.rows.organizations = [{ id: ORG, features: {} }];
        h.state.rows.roles = [901, 902, 903, 904].map((id) => ({ id, organization_id: ORG, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 901], is_system: true }));
        h.state.rows.wiki_path_progress = [];
        h.state.rows.wiki_page_drafts = [];
        const EDITOR = { ...WRITER, permissions: ['wiki:view', 'wiki:edit_page', 'wiki:add_page'] };
        const refused = async (p: Promise<unknown>, words: string) => {
            const e = await p.then(() => null, (x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', message: words });
        };
        await refused(setWikiPathStep(ORG, WRITER, 1, { pathPageId: THEIRS, stepPageId: STEP, done: true }), WIKI_GONE_WORDS);
        await refused(setWikiPathStep(ORG, WRITER, 1, { pathPageId: PAGE, stepPageId: THEIRS, done: true }), WIKI_PATH_STEP_GONE_WORDS);
        await refused(saveWikiDraft(ORG, EDITOR, 1, { pageId: THEIRS, title: 'x' }), WIKI_WRITE_GONE_WORDS);
        await refused(saveWikiDraft(ORG, EDITOR, 1, { parentPageId: THEIRS, title: 'x' }), WIKI_DRAFT_PARENT_WORDS);
        expect(h.state.touched.wiki_path_progress ?? 0).toBe(0);
        expect(h.state.touched.wiki_page_drafts ?? 0).toBe(0);
        // The in-org path, step and page are taken.
        await setWikiPathStep(ORG, WRITER, 1, { pathPageId: PAGE, stepPageId: STEP, done: true });
        expect(h.state.touched.wiki_path_progress).toBe(1);
        await saveWikiDraft(ORG, EDITOR, 1, { pageId: PAGE, title: 'x' });
        expect(h.state.touched.wiki_page_drafts).toBe(1);
    });
});

describe("An operation's order and debrief: every linked id from the wire is this org's", () => {
    const OP = '0b000000-0000-4000-8000-000000000001';
    const OP_X = '0b000000-0000-4000-8000-0000000000ff';
    const THEIRS = '5a000000-0000-4000-8000-0000000000ff';
    const WRITER = { id: 1, organizationId: ORG, clearanceLevel: { level: 5 }, limitingMarkers: [], permissions: ['operations:view'] };

    beforeEach(() => {
        h.state.rows.organizations = [{ id: ORG, features: {} }];
        h.state.rows.operations = [{ id: OP, organization_id: ORG, name: 'Ours', status: 'Active' }, { id: OP_X, organization_id: FOREIGN, name: 'Theirs', status: 'Active' }];
        h.state.rows.wiki_pages = [{ id: THEIRS, organization_id: FOREIGN, classification_level: 0 }];
    });

    it("another org's operation or page in a token saves as words; this org's operation lives", async () => {
        const { planOperationOrder } = await import('../lib/db/opTextLinks');
        const plan = await planOperationOrder(ORG, WRITER, OP, { situation: `[[operation:${OP}|Ours]] [[operation:${OP_X}|Theirs]] [[page:${THEIRS}|Their page]]` });
        expect(plan.texts.situation).toMatch(/^\[\[operation:0b000000-0000-4000-8000-000000000001#[A-Za-z0-9_-]{12}\]\] Theirs \[\[page#[A-Za-z0-9_-]{12}\|Their page\]\]$/);
        expect(plan.rows.map((r) => [r.to_kind, r.to_id])).toEqual([['operation', OP], ['page', null]]);
    });

    it("the order's and the debrief's rows refuse another org's page before any write", async () => {
        const { writeOperationOrderLinks, writeOperationOrder, writeOperationDebrief } = await import('../lib/db/opTextLinks');
        const { SecurityDenial } = await import('../lib/errors');
        const rows = [{ nid: 'nidTheirs01', to_kind: 'page' as const, to_id: THEIRS, label: null, removed: false }];
        const writes = [
            () => writeOperationOrderLinks(ORG, OP, rows),
            () => writeOperationOrder(ORG, OP, { situation: 'x' }, rows),
            () => writeOperationDebrief(ORG, OP, 'x', rows),
        ];
        for (const write of writes) {
            await expect(write()).rejects.toBeInstanceOf(SecurityDenial);
            await expect(write()).rejects.toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        }
        expect(h.state.touched.wiki_page_links ?? 0).toBe(0);
        expect(h.state.touched.operations ?? 0).toBe(0);
        expect(h.state.touched.__rpc ?? 0).toBe(0);
    });
});

describe("A member's staff notes: every linked id from the wire is the member's org's", () => {
    const OP = '0b000000-0000-4000-8000-000000000001';
    const OP_X = '0b000000-0000-4000-8000-0000000000ff';
    const THEIRS = '5a000000-0000-4000-8000-0000000000ff';
    const WRITER = { id: 1, organizationId: ORG, clearanceLevel: { level: 5 }, limitingMarkers: [], permissions: ['operations:view', 'admin:user:update', 'user:manage:personnel_notes'] };

    beforeEach(() => {
        h.state.rows.organizations = [{ id: ORG, features: {} }];
        h.state.rows.operations = [{ id: OP, organization_id: ORG, name: 'Ours', status: 'Active' }, { id: OP_X, organization_id: FOREIGN, name: 'Theirs', status: 'Active' }];
        h.state.rows.wiki_pages = [{ id: THEIRS, organization_id: FOREIGN, classification_level: 0 }];
    });

    it("another org's operation or page in a note saves as words; this org's operation lives", async () => {
        const { planStaffNoteSave } = await import('../lib/db/staffNoteLinks');
        const plan = await planStaffNoteSave(ORG, WRITER, 2, { adminNotes: `[[operation:${OP}|Ours]] [[operation:${OP_X}|Theirs]] [[page:${THEIRS}|Their page]]` }, {});
        expect(plan.texts.adminNotes).toMatch(/^\[\[operation:0b000000-0000-4000-8000-000000000001#[A-Za-z0-9_-]{12}\]\] Theirs \[\[page#[A-Za-z0-9_-]{12}\|Their page\]\]$/);
        expect(plan.rows.adminNotes?.map((r) => [r.to_kind, r.to_id])).toEqual([['operation', OP], ['page', null]]);
    });

    it("a note's rows refuse another org's page before any write", async () => {
        const { writeStaffNotes } = await import('../lib/db/staffNoteLinks');
        const { SecurityDenial } = await import('../lib/errors');
        const rows = [{ nid: 'nidTheirs01', to_kind: 'page' as const, to_id: THEIRS, label: null, removed: false }];
        for (const field of ['adminNotes', 'personnelNotes'] as const) {
            const plan = { texts: { [field]: 'x' }, rows: { [field]: rows } };
            await expect(writeStaffNotes(ORG, 2, plan)).rejects.toBeInstanceOf(SecurityDenial);
            await expect(writeStaffNotes(ORG, 2, plan)).rejects.toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        }
        expect(h.state.touched.wiki_page_links ?? 0).toBe(0);
        expect(h.state.touched.users ?? 0).toBe(0);
        expect(h.state.touched.__rpc ?? 0).toBe(0);
    });

    it('a member of another org (a forged targetUserId) is never written, and no row is made for them', async () => {
        h.state.rows.users = [{ id: 2, organization_id: FOREIGN, admin_notes: null, personnel_notes: null }];
        await updateUser(2, { adminNotes: `[[operation:${OP}|Ours]]` }, ORG, WRITER as never);
        expect(h.state.touched.users ?? 0).toBe(0);
        expect(h.state.touched.wiki_page_links ?? 0).toBe(0);
    });
});

describe('An org listing\'s account, place and stock from the wire', () => {
    // createOrgListing / updateOrgListing take three client-supplied keys: the treasury account the listing pays into
    // (in the org, active), the catalogue place (platform_locations, the platform's own list) and the org's stock. Each
    // is checked before anything is written; another org's account or stock is a cross-org SecurityDenial.
    const MKT = 'org-mkt-caller';
    const LISTING = 'ab000000-0000-4000-8000-0000000000c1';
    const actor = { organizationId: MKT, userId: 51, permissions: ['marketplace:sell_as_org', 'warehouse:manage'] };
    const input = { kind: 'item', listingType: 'sell', title: 'Ore', quantity: 2, visibility: 'internal' };

    beforeEach(() => {
        Object.assign(h.state.rows, {
            organizations: [{ id: MKT, features: { marketplace: { enabled: true, org_selling: true }, finances: { enabled: true }, warehouse: { enabled: true } } }],
            roles: [911, 912, 913, 914].map((id) => ({ id, organization_id: MKT, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 911], is_system: true }))
                .concat([{ id: 915, organization_id: MKT, name: 'Traders', is_system: false }]),
            role_permissions: [{ role_id: 915, permission_id: 1, permission: { name: 'marketplace:sell_as_org' } }],
            users: [{ id: 51, organization_id: MKT, role_id: 915, deleted_at: null }],
            treasury_accounts: [{ id: 61, organization_id: MKT, is_active: true }, { id: 62, organization_id: FOREIGN, is_active: true }],
            platform_locations: [{ id: 700 }],
            warehouse_stock: [{ id: 71, organization_id: MKT, location_id: 1 }, { id: 72, organization_id: FOREIGN, location_id: 2 }],
            v_warehouse_stock_with_qty: [{ id: 71, organization_id: MKT, quantity_on_hand: 100, quantity_reserved: 0, min_level: null }],
            marketplace_listings: [{ id: LISTING, organization_id: MKT, by_org: true, seller_id: null, kind: 'item', listing_type: 'sell', status: 'active', quantity: 2, warehouse_stock_id: null }],
        });
    });

    it('createOrgListing refuses another org\'s account and stock, and a place not in the catalogue, before any write', async () => {
        const { createOrgListing } = await import('../lib/db/marketplace/orgListings');
        const { SecurityDenial } = await import('../lib/errors');
        for (const payload of [{ ...input, accountId: 62 }, { ...input, accountId: 61, warehouseStockId: 72 }]) {
            const e = await createOrgListing(payload, actor).catch((x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        }
        await expect(createOrgListing({ ...input, accountId: 61, placeId: 701 }, actor)).rejects.toThrow('That place is not in the catalogue.');
        expect(h.state.touched.marketplace_listings ?? 0).toBe(0);
    });

    it('updateOrgListing refuses the same three before any write, and writes the org\'s own', async () => {
        const { updateOrgListing } = await import('../lib/db/marketplace/orgListings');
        const { SecurityDenial } = await import('../lib/errors');
        for (const patch of [{ accountId: 62 }, { warehouseStockId: 72 }]) {
            const e = await updateOrgListing(LISTING, patch, actor).catch((x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        }
        await expect(updateOrgListing(LISTING, { placeId: 701 }, actor)).rejects.toThrow('That place is not in the catalogue.');
        expect(h.state.touched.marketplace_listings ?? 0).toBe(0);
        await updateOrgListing(LISTING, { accountId: 61, placeId: 700, warehouseStockId: 71 }, actor);
        expect(h.state.touched.marketplace_listings).toBe(1);
        expect(h.state.lastUpdate.marketplace_listings).toMatchObject({ account_id: 61, platform_location_id: 700, warehouse_stock_id: 71 });
    });
});

describe('An org listing\'s armoury line from the wire', () => {
    // The armoury line (qmInventoryId) is the fourth client-supplied key on an org listing: in the caller's org first, a
    // cross-org SecurityDenial for another org's line before qm:manage is even asked, and nothing written.
    const MKT = 'org-mkt-caller';
    const LISTING = 'ab000000-0000-4000-8000-0000000000c3';
    const actor = { organizationId: MKT, userId: 51, permissions: ['marketplace:sell_as_org', 'qm:manage'] };
    const input = { kind: 'item', listingType: 'sell', title: 'Pistols', quantity: 2, visibility: 'internal', accountId: 61 };

    beforeEach(async () => {
        // The org's switches are cached per org.
        (await import('../lib/db/common')).invalidateFeatureCache(MKT);
        Object.assign(h.state.rows, {
            organizations: [{ id: MKT, features: { marketplace: { enabled: true, org_selling: true }, finances: { enabled: true }, quartermaster: { enabled: true } } }],
            roles: [911, 912, 913, 914].map((id) => ({ id, organization_id: MKT, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 911], is_system: true }))
                .concat([{ id: 915, organization_id: MKT, name: 'Traders', is_system: false }]),
            role_permissions: [{ role_id: 915, permission_id: 1, permission: { name: 'marketplace:sell_as_org' } }],
            users: [{ id: 51, organization_id: MKT, role_id: 915, deleted_at: null }],
            treasury_accounts: [{ id: 61, organization_id: MKT, is_active: true }],
            quartermaster_inventory: [{ id: 81, organization_id: MKT, is_archived: false }, { id: 82, organization_id: FOREIGN, is_archived: false }],
            v_qm_inventory_with_qty: [
                { id: 81, organization_id: MKT, catalog_id: null, custom_name: 'Pistol', location_id: null, is_archived: false, quantity_on_hand: 10, quantity_held: 0 },
                { id: 82, organization_id: FOREIGN, catalog_id: null, custom_name: 'Pistol', location_id: null, is_archived: false, quantity_on_hand: 10, quantity_held: 0 },
            ],
            marketplace_listings: [{ id: LISTING, organization_id: MKT, by_org: true, seller_id: null, kind: 'item', listing_type: 'sell', status: 'active', quantity: 2, warehouse_stock_id: null, qm_inventory_id: null }],
        });
    });

    it('createOrgListing and updateOrgListing refuse another org\'s line, with or without qm:manage, before any write', async () => {
        const { createOrgListing, updateOrgListing } = await import('../lib/db/marketplace/orgListings');
        const { SecurityDenial } = await import('../lib/errors');
        for (const permissions of [actor.permissions, ['marketplace:sell_as_org']]) {
            const who = { ...actor, permissions };
            for (const attempt of [createOrgListing({ ...input, qmInventoryId: 82 }, who), updateOrgListing(LISTING, { qmInventoryId: 82 }, who)]) {
                const e = await attempt.catch((x: unknown) => x);
                expect(e).toBeInstanceOf(SecurityDenial);
                expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
            }
        }
        expect(h.state.touched.marketplace_listings ?? 0).toBe(0);
    });

    it('the org\'s own line is written', async () => {
        const { updateOrgListing } = await import('../lib/db/marketplace/orgListings');
        await updateOrgListing(LISTING, { qmInventoryId: 81 }, actor);
        expect(h.state.touched.marketplace_listings).toBe(1);
        expect(h.state.lastUpdate.marketplace_listings).toMatchObject({ qm_inventory_id: 81 });
    });
});

describe('An org listing\'s blueprint from the wire', () => {
    // The blueprint (blueprintId) is the workshop's key on an org listing: in the caller's org first, a cross-org
    // SecurityDenial for another org's blueprint before blueprint:manage is even asked, and nothing written.
    const MKT = 'org-mkt-workshop';
    const LISTING = 'ab000000-0000-4000-8000-0000000000c4';
    const actor = { organizationId: MKT, userId: 52, permissions: ['marketplace:sell_as_org', 'blueprint:manage'] };
    const input = { kind: 'item', listingType: 'sell', title: 'Pistols to order', quantity: 2, visibility: 'internal', accountId: 62, leadTimeDays: 3, buildCapacity: 2 };

    beforeEach(async () => {
        (await import('../lib/db/common')).invalidateFeatureCache(MKT);
        Object.assign(h.state.rows, {
            organizations: [{ id: MKT, features: { marketplace: { enabled: true, org_selling: true }, finances: { enabled: true }, blueprints: { enabled: true } } }],
            roles: [921, 922, 923, 924].map((id) => ({ id, organization_id: MKT, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 921], is_system: true }))
                .concat([{ id: 925, organization_id: MKT, name: 'Traders', is_system: false }]),
            role_permissions: [{ role_id: 925, permission_id: 1, permission: { name: 'marketplace:sell_as_org' } }],
            users: [{ id: 52, organization_id: MKT, role_id: 925, deleted_at: null }],
            treasury_accounts: [{ id: 62, organization_id: MKT, is_active: true }],
            blueprints: [
                { id: 91, organization_id: MKT, qm_catalog_id: null, item_name: 'Pistol', offers_crafting: true },
                { id: 92, organization_id: FOREIGN, qm_catalog_id: null, item_name: 'Pistol', offers_crafting: true },
            ],
            marketplace_listings: [{ id: LISTING, organization_id: MKT, by_org: true, seller_id: null, kind: 'item', listing_type: 'sell', status: 'active', quantity: 2, warehouse_stock_id: null, qm_inventory_id: null, blueprint_id: null }],
        });
    });

    it('createOrgListing and updateOrgListing refuse another org\'s blueprint, with or without blueprint:manage, before any write', async () => {
        const { createOrgListing, updateOrgListing } = await import('../lib/db/marketplace/orgListings');
        const { SecurityDenial } = await import('../lib/errors');
        for (const permissions of [actor.permissions, ['marketplace:sell_as_org']]) {
            const who = { ...actor, permissions };
            for (const attempt of [createOrgListing({ ...input, blueprintId: 92 }, who), updateOrgListing(LISTING, { blueprintId: 92, leadTimeDays: 3, buildCapacity: 2 }, who)]) {
                const e = await attempt.catch((x: unknown) => x);
                expect(e).toBeInstanceOf(SecurityDenial);
                expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
            }
        }
        expect(h.state.touched.marketplace_listings ?? 0).toBe(0);
    });

    it('the org\'s own blueprint is written', async () => {
        const { updateOrgListing } = await import('../lib/db/marketplace/orgListings');
        await updateOrgListing(LISTING, { blueprintId: 91, leadTimeDays: 3, buildCapacity: 2 }, actor);
        expect(h.state.touched.marketplace_listings).toBe(1);
        expect(h.state.lastUpdate.marketplace_listings).toMatchObject({ blueprint_id: 91, lead_time_days: 3, build_capacity: 2 });
    });
});

describe('A stage\'s contract, the stage and an offer\'s account from the wire', () => {
    // deliver_stage, receive_stage and retry_stage_money take a contract id and a stage id; an offer made for the org
    // takes an account id. Another org's contract and another contract's stage are the ONE 404 before any stage
    // function runs or any line is written; another org's account is a cross-org SecurityDenial before any contract.
    const MKT = 'org-mkt-k2';
    const MINE = 'cc000000-0000-4000-8000-0000000000a1';
    const THEIRS = 'cc000000-0000-4000-8000-0000000000b1';
    const LISTING = 'ab000000-0000-4000-8000-0000000000c2';
    const contractRow = (id: string, org: string, sellerId: number) => ({
        id, listing_id: null, listing_org_id: org, seller_id: sellerId, seller_org_id: org, seller_is_org: false, buyer_id: null,
        buyer_org_id: org, buyer_is_org: true, buyer_account_id: 61, kind: 'item', quantity: 1, status: 'delivered', proposed_by_id: sellerId,
    });

    beforeEach(() => {
        Object.assign(h.state.rows, {
            organizations: [{ id: MKT, name: 'Mkt', features: { marketplace: { enabled: true, org_selling: true }, finances: { enabled: true } } }],
            roles: [921, 922, 923, 924].map((id) => ({ id, organization_id: MKT, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 921], is_system: true }))
                .concat([{ id: 925, organization_id: MKT, name: 'Traders', is_system: false }]),
            role_permissions: [{ role_id: 925, permission_id: 1, permission: { name: 'marketplace:sell_as_org' } }],
            users: [{ id: 51, organization_id: MKT, role_id: 925, deleted_at: null }, { id: 52, organization_id: MKT, role_id: 922, deleted_at: null }],
            treasury_accounts: [{ id: 61, organization_id: MKT, is_active: true }, { id: 62, organization_id: FOREIGN, is_active: true }],
            marketplace_contracts: [contractRow(MINE, MKT, 52), contractRow(THEIRS, FOREIGN, 99)],
            marketplace_contract_milestones: [
                { id: 701, contract_id: MINE, sort_order: 0, quantity: 1, amount_uec: 10, delivered_at: '2026-10-01T00:00:00Z', received_at: null, unwound_at: null },
                { id: 702, contract_id: THEIRS, sort_order: 0, quantity: 1, amount_uec: 10, delivered_at: '2026-10-01T00:00:00Z', received_at: null, unwound_at: null },
            ],
            marketplace_listings: [{ id: LISTING, organization_id: MKT, by_org: false, seller_id: 52, kind: 'item', listing_type: 'sell', visibility: 'internal', status: 'active', quantity: 2, quantity_claimed: 0, price_uec: 10, price_type: 'fixed' }],
        });
    });

    it('another org\'s contract, or a stage of another contract, is the ONE 404 before the stage function or the ledger', async () => {
        const mkt = await import('../lib/db/marketplace');
        for (const run of [
            () => mkt.deliverContractStage(THEIRS, 702, 52, MKT),
            () => mkt.deliverContractStage(MINE, 702, 52, MKT),
            () => mkt.receiveContractStage(THEIRS, 702, 51, MKT),
            () => mkt.retryStageMoney(THEIRS, 702, 51, MKT),
            () => mkt.retryStageMoney(MINE, 702, 51, MKT),
        ]) {
            await expect(run()).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        }
        expect(h.state.touched.__rpc ?? 0).toBe(0);
        expect(h.state.touched.treasury_ledger_entries ?? 0).toBe(0);
    });

    it('an offer for the org naming another org\'s account is a cross-org denial before any contract is written', async () => {
        const mkt = await import('../lib/db/marketplace');
        const { SecurityDenial } = await import('../lib/errors');
        const e = await mkt.proposeMarketplaceContract({ listingId: LISTING, quantity: 1, asOrg: true, accountId: 62 }, 51, MKT).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        expect(h.state.touched.marketplace_contracts ?? 0).toBe(0);
    });
});

describe('The inbox\'s and the relationship\'s ids from the wire', () => {
    // A conversation id (no table of its own: our diplomatic_messages copies are its parent), a hand's target member, a
    // member line's partner and the diplomacy role are the client's. Each is asserted in the caller's org before anything
    // is written; another org's is a cross-org SecurityDenial (the line's partner the one 404, a SecurityDenial too).
    const US = '1c000000-0000-4000-8000-000000000001';
    const THEM = '1c000000-0000-4000-8000-000000000002';
    const THIRD = '1c000000-0000-4000-8000-000000000003';
    const OURS = '1c000000-0000-4000-8000-0000000000c1';
    const THEIRS = '1c000000-0000-4000-8000-0000000000c2';
    const message = (org: string, partner: string, conversationId: string) => ({
        id: `m-${org}-${conversationId}`, organization_id: org, partner_org_id: partner, conversation_id: conversationId, sender_org_id: partner,
    });

    beforeEach(() => {
        Object.assign(h.state.rows, {
            diplomatic_messages: [message(US, THEM, OURS), message(THEM, THIRD, THEIRS)],
            users: [{ id: 81, organization_id: US, role_id: 925, deleted_at: null }, { id: 82, organization_id: THEM, role_id: 935, deleted_at: null }],
            roles: [921, 922, 923, 924].map((id) => ({ id, organization_id: US, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 921], is_system: true }))
                .concat([{ id: 925, organization_id: US, name: 'Diplomats', is_system: false }, { id: 935, organization_id: THEM, name: 'Envoys', is_system: false }]),
            org_alliances: [{ id: 'pair-them-third', org_a_id: THEM, org_b_id: THIRD, status: 'Active' }],
            diplomatic_conversation_claims: [],
            diplomatic_reads: [],
            alliance_member_lines: [],
            settings: [],
        });
    });

    const crossOrg = async (p: Promise<unknown>, words?: string) => {
        const { SecurityDenial } = await import('../lib/errors');
        const e = await p.then(() => null, (x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', ...(words ? { message: words } : {}) });
    };

    it('a claim, a hand and a read refuse another org\'s conversation before any write, and take our own', async () => {
        const { claimConversation, handConversation, markReadBy } = await import('../lib/db/alliances/inbox');
        await crossOrg(claimConversation(US, THEIRS, 81));
        await crossOrg(handConversation(US, THEIRS, 81, 81));
        await crossOrg(markReadBy(US, THEIRS, 81));
        expect(h.state.touched.diplomatic_conversation_claims ?? 0).toBe(0);
        expect(h.state.touched.diplomatic_reads ?? 0).toBe(0);
        await claimConversation(US, OURS, 81);
        await markReadBy(US, OURS, 81);
        expect(h.state.inserts.diplomatic_conversation_claims).toEqual([expect.objectContaining({ organization_id: US, conversation_id: OURS, claimed_by: 81 })]);
        expect(h.state.inserts.diplomatic_reads).toEqual([expect.objectContaining({ organization_id: US, conversation_id: OURS, user_id: 81 })]);
    });

    it('a hand refuses another org\'s member as its target before any write', async () => {
        const { handConversation, HAND_TARGET_WORDS } = await import('../lib/db/alliances/inbox');
        await crossOrg(handConversation(US, OURS, 82, 81), HAND_TARGET_WORDS);
        expect(h.state.touched.diplomatic_conversation_claims ?? 0).toBe(0);
    });

    it('The sharing agreement\'s partner is asserted as an Active Alliance of ours (another pair\'s org is the one 404) before any write', async () => {
        const { signSharing, setSharing, withdrawSharing } = await import('../lib/db/alliances/sharing');
        const { SecurityDenial } = await import('../lib/errors');
        h.state.rows.org_alliances = [{ id: 'pair-them-third', org_a_id: THEM, org_b_id: THIRD, status: 'Active', type: 'Alliance' }];
        for (const act of [() => signSharing(US, THIRD, undefined, 81), () => setSharing(US, THIRD, { ceiling: 0 }, 81), () => withdrawSharing(US, THIRD, 81)]) {
            const e = await act().then(() => null, (x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        }
        for (const t of ['alliance_sharing', 'api_keys', 'org_alliances', 'trusted_intel_feeds', 'diplomatic_events']) expect(h.state.touched[t] ?? 0, t).toBe(0);
    });
});

describe('The bill of materials\' and the materials ask\'s ids from the wire', () => {
    // set_materials takes a blueprint id and, per line, a catalogue row or a platform commodity; request_materials takes a
    // craft request id and the bill's line ids. Each is asserted in the caller's org (a catalogue row: the org's or the
    // platform's; a commodity: the platform's) before anything is written; any miss is a cross-org SecurityDenial.
    const BOM = 'org-bom-caller';
    const crafter = { userId: 7, permissions: ['blueprint:craft', 'warehouse:request', 'qm:request'] };

    beforeEach(() => {
        Object.assign(h.state.rows, {
            blueprints: [{ id: 61, organization_id: BOM, owner_id: 7 }, { id: 62, organization_id: FOREIGN, owner_id: 99 }],
            quartermaster_catalog: [
                { id: 400, organization_id: null, name: 'Power Cell' },
                { id: 401, organization_id: BOM, name: 'Org Widget' },
                { id: 402, organization_id: FOREIGN, name: 'Their Widget' },
            ],
            warehouse_platform_commodities: [{ id: 300, name: 'Titanium' }],
            blueprint_materials: [
                { id: 81, organization_id: BOM, blueprint_id: 61, platform_commodity_id: 300, qm_catalog_id: null, quantity: 20, sort_order: 0 },
                { id: 84, organization_id: FOREIGN, blueprint_id: 62, platform_commodity_id: 300, qm_catalog_id: null, quantity: 1, sort_order: 0 },
            ],
            blueprint_requests: [
                { id: 91, organization_id: BOM, crafter_id: 7, status: 'claimed', blueprint_id: 61, quantity: 1 },
                { id: 93, organization_id: FOREIGN, crafter_id: 7, status: 'claimed', blueprint_id: 62, quantity: 1 },
            ],
        });
    });

    it('setBlueprintMaterials refuses another org\'s blueprint and catalogue row and an unknown commodity, then writes its own and the platform\'s', async () => {
        const { setBlueprintMaterials } = await import('../lib/db/blueprintMaterials');
        const { SecurityDenial } = await import('../lib/errors');
        for (const [blueprintId, lines] of [
            [62, [{ platformCommodityId: 300, quantity: 1 }]],
            [61, [{ qmCatalogId: 402, quantity: 1 }]],
            [61, [{ platformCommodityId: 399, quantity: 1 }]],
        ] as const) {
            const e = await setBlueprintMaterials(BOM, { userId: 7, canManage: true }, blueprintId, lines).catch((x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        }
        expect(h.state.touched.blueprint_materials ?? 0).toBe(0);
        expect(h.state.touched.__rpc ?? 0).toBe(0);
        await setBlueprintMaterials(BOM, { userId: 7, canManage: false }, 61, [{ qmCatalogId: 400, quantity: 2 }, { qmCatalogId: 401, quantity: 1 }, { platformCommodityId: 300, quantity: 5 }]);
        expect(h.state.rpcArgs.blueprint_set_materials).toEqual({
            p_org: BOM, p_blueprint: 61,
            p_lines: [{ qm_catalog_id: 400, quantity: 2 }, { qm_catalog_id: 401, quantity: 1 }, { platform_commodity_id: 300, quantity: 5 }],
        });
    });

    it('requestCraftMaterials refuses another org\'s craft and a line not on this craft\'s bill before any write', async () => {
        const { requestCraftMaterials } = await import('../lib/db/blueprints');
        const { SecurityDenial } = await import('../lib/errors');
        const { registerSecurityEventSink } = await import('../lib/audit');
        const audits: Record<string, unknown>[] = [];
        registerSecurityEventSink((f) => { audits.push(f); });
        try {
            const e = await requestCraftMaterials(BOM, crafter, 93, [84]).catch((x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
            // An id no row holds is the bill having moved, in words.
            const answer = (x: unknown) => { const r = x as { name: string; message: string; clientCode?: string; httpStatus?: number }; return { name: r.name, message: r.message, clientCode: r.clientCode, httpStatus: r.httpStatus }; };
            const gone = await requestCraftMaterials(BOM, crafter, 91, [81, 999]).catch((x: unknown) => x);
            expect(answer(gone)).toMatchObject({ clientCode: 'BILL_CHANGED', httpStatus: 409 });
            expect(audits).toEqual([]);
            // A line another org's bill holds answers exactly as a line gone (no oracle for which ids exist), and is audited.
            for (const lineIds of [[84], [81, 84, 999]]) {
                const held = await requestCraftMaterials(BOM, crafter, 91, lineIds).catch((x: unknown) => x);
                expect(answer(held)).toEqual(answer(gone));
            }
            expect(audits.map((a) => [a.event, a.organizationId, a.lineId])).toEqual([['authz.cross_org.denied', BOM, 84], ['authz.cross_org.denied', BOM, 84]]);
        } finally {
            registerSecurityEventSink(() => undefined);
        }
        // Nothing asked for either way.
        expect(h.state.touched.__rpc ?? 0).toBe(0);
    });

    it('claimCraftMaterials refuses another org\'s craft, a build another org sells and an account of another org before any write, then pays from its own', async () => {
        const { claimCraftMaterials } = await import('../lib/db/blueprints');
        const { SecurityDenial } = await import('../lib/errors');
        const sale = (n: number) => `bb000000-0000-4000-8000-00000000000${n}`;
        Object.assign(h.state.rows, {
            organizations: [{ id: BOM, features: { finances: { enabled: true } } }],
            users: [{ id: 7, organization_id: BOM }],
            treasury_accounts: [{ id: 11, organization_id: BOM, is_active: true }, { id: 13, organization_id: FOREIGN, is_active: true }],
            marketplace_contracts: [
                { id: sale(1), seller_org_id: BOM, seller_is_org: true, seller_account_id: 11 },
                { id: sale(2), seller_org_id: FOREIGN, seller_is_org: true, seller_account_id: 13 },
                { id: sale(3), seller_org_id: BOM, seller_is_org: true, seller_account_id: 13 },
            ],
            blueprint_requests: [
                { id: 91, organization_id: BOM, crafter_id: 7, status: 'claimed', marketplace_contract_id: sale(1) },
                { id: 92, organization_id: BOM, crafter_id: 7, status: 'claimed', marketplace_contract_id: sale(2) },
                { id: 93, organization_id: FOREIGN, crafter_id: 7, status: 'claimed', marketplace_contract_id: sale(1) },
                { id: 94, organization_id: BOM, crafter_id: 7, status: 'claimed', marketplace_contract_id: sale(3) },
            ],
            treasury_ledger_entries: [],
        });
        for (const requestId of [93, 92, 94]) {
            const e = await claimCraftMaterials(BOM, { userId: 7 }, requestId, 100, null).catch((x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', auditFields: { organizationId: BOM, requestId } });
        }
        expect(h.state.inserts.treasury_ledger_entries).toBeUndefined();
        await claimCraftMaterials(BOM, { userId: 7 }, 91, 100, null);
        expect(h.state.inserts.treasury_ledger_entries).toMatchObject([
            { organization_id: BOM, account_id: 11, counterparty_user_id: 7, source: 'blueprint', source_id: 'craft:91:materials:7', status: 'pending' },
        ]);
    });
});

describe('A term\'s partner, its id and its scope from the wire', () => {
    // The partner is asserted by our Active Alliance with them (another pair's org is the one 404); a term id only where our
    // org is its grantor or its receiver (another pair's term is the one 404, read again against the filter); every page
    // and stockroom of a scope in OUR org, the grantor's (a cross-org SecurityDenial), all before anything is written.
    const US = '1d000000-0000-4000-8000-000000000001';
    const THEM = '1d000000-0000-4000-8000-000000000002';
    const THIRD = '1d000000-0000-4000-8000-000000000003';
    const THEIR_TERM = '1d000000-0000-4000-8000-0000000000f1';
    const THEIR_PAGE = '1d000000-0000-4000-8000-0000000000f2';

    beforeEach(() => {
        Object.assign(h.state.rows, {
            org_alliances: [
                { id: 'pair-us-them', org_a_id: US, org_b_id: THEM, status: 'Active', type: 'Alliance' },
                { id: 'pair-them-third', org_a_id: THEM, org_b_id: THIRD, status: 'Active', type: 'Alliance' },
            ],
            alliance_terms: [{ id: THEIR_TERM, organization_id: THEM, partner_org_id: THIRD, alliance_id: 'pair-them-third', kind: 'written', state: 'in_force', inherited: false }],
            wiki_pages: [{ id: THEIR_PAGE, organization_id: THEM }],
            quartermaster_locations: [{ id: 77, organization_id: THEM }],
        });
    });
    const gone = async (p: Promise<unknown>) => {
        const { SecurityDenial } = await import('../lib/errors');
        const e = await p.then(() => null, (x: unknown) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
    };
    const untouched = () => {
        for (const t of ['alliance_terms', 'alliance_term_pages', 'alliance_term_stockrooms', 'diplomatic_events', 'notifications']) expect(h.state.touched[t] ?? 0, t).toBe(0);
    };

    it('a proposal to another pair\'s org is the one 404 before any write', async () => {
        const { proposeTerm } = await import('../lib/db/alliances/terms');
        await gone(proposeTerm(US, { partnerOrgId: THIRD, kind: 'written', body: 'Not ours to promise' }, 81));
        untouched();
    });

    it('a scope naming another org\'s page or stockroom is refused cross-org before any write', async () => {
        const { proposeTerm, TERMS_WORDS } = await import('../lib/db/alliances/terms');
        const { SecurityDenial } = await import('../lib/errors');
        // A signer who may use our Wiki at every level (lib/db/alliances/pageScope.ts refuses a page scope from anyone else
        // before any page is read), so what refuses here is the page's org alone. A page is refused in the words a page the
        // signer may not read gets too; a stockroom in the stockrooms' own.
        const signer = { id: 81, permissions: ['alliance:sign', 'wiki:view'], clearanceLevel: { level: 10 }, limitingMarkers: [] };
        for (const [kind, scope, message] of [
            ['wiki_pages', { pageIds: [THEIR_PAGE], ceiling: 0 }, TERMS_WORDS.SCOPE_PAGES],
            ['kit_on_request', { stockroomIds: [77] }, TERMS_WORDS.SCOPE_NOT_OURS],
        ] as const) {
            const e = await proposeTerm(US, { partnerOrgId: THEM, kind, scope }, 81, signer).then(() => null, (x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', message });
        }
        untouched();
    });

    it('accepting, declining, dropping or withdrawing another pair\'s term is the one 404 before any write', async () => {
        const { acceptTerm, declineTerm, dropTerm, withdrawWrittenTerm } = await import('../lib/db/alliances/terms');
        for (const act of [acceptTerm, declineTerm, dropTerm, withdrawWrittenTerm]) await gone(act(US, THEIR_TERM, 81));
        untouched();
    });

    it('withdrawing the written proposal THEY made to us (a row in their tenant) is the one 404, and the row is left as it was', async () => {
        // withdraw_written_term reads the term BY our org only; the receiving org's manager never reaches the
        // proposer's row.
        const TO_US = '1d000000-0000-4000-8000-0000000000f3';
        const theirs = { id: TO_US, organization_id: THEM, partner_org_id: US, alliance_id: 'pair-us-them', kind: 'written', state: 'proposed', inherited: false };
        h.state.rows.alliance_terms.push(theirs);
        const { withdrawWrittenTerm } = await import('../lib/db/alliances/terms');
        await gone(withdrawWrittenTerm(US, TO_US, 81));
        expect(theirs.state).toBe('proposed');
        untouched();
    });
});

describe('A kit ask\'s stock, its partner and a withdrawal from the wire', () => {
    // Every stock id is read in the GRANTOR's org and its stockroom in the term's scope before anything is written: our own
    // line or a third org's is a cross-org SecurityDenial; the grantor's line outside the scope is NOT_IN_SCOPE; a
    // withdrawal names only an ask our org filed (another org's is the one 404).
    const US = '1e000000-0000-4000-8000-000000000001';
    const THEM = '1e000000-0000-4000-8000-000000000002';
    const THIRD = '1e000000-0000-4000-8000-000000000003';
    const KIT = '1e000000-0000-4000-8000-0000000000c1';
    const THEIR_ASK = '1e000000-0000-4000-8000-0000000000d1';

    beforeEach(() => {
        Object.assign(h.state.rows, {
            roles: [1, 2, 3, 4].map((id) => ({ id, organization_id: US, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 1], is_system: true })),
            users: [{ id: 81, organization_id: US, role_id: 2, deleted_at: null }],
            organization_bans: [],
            org_alliances: [{ id: 'pair-kit', org_a_id: US, org_b_id: THEM, status: 'Active', type: 'Alliance' }],
            alliance_terms: [{ id: KIT, organization_id: THEM, partner_org_id: US, alliance_id: 'pair-kit', kind: 'kit_on_request', state: 'in_force' }],
            alliance_term_stockrooms: [{ organization_id: THEM, term_id: KIT, location_id: 77 }],
            organizations: [{ id: THEM, features: { warehouse: { enabled: true } } }],
            v_warehouse_stock_with_qty: [
                { id: 501, organization_id: THEM, catalog_id: 5, location_id: 78, quantity_on_hand: 10, quantity_reserved: 0 },
                { id: 502, organization_id: US, catalog_id: 6, location_id: 77, quantity_on_hand: 10, quantity_reserved: 0 },
                { id: 503, organization_id: THIRD, catalog_id: 7, location_id: 77, quantity_on_hand: 10, quantity_reserved: 0 },
            ],
            warehouse_catalog: [{ id: 5, organization_id: THEM, name: 'Ore', archived_at: null }],
            warehouse_requests: [{ id: THEIR_ASK, organization_id: THEM, requester_org_id: THIRD, requested_by_user_id: null, status: 'pending' }],
        });
    });
    const untouched = () => {
        for (const t of ['warehouse_requests', 'notifications', 'warehouse_movements']) expect(h.state.touched[t] ?? 0, t).toBe(0);
    };

    it('our own stock line or a third org\'s is refused cross-org before any write; theirs outside the term\'s stockrooms is NOT_IN_SCOPE', async () => {
        const { requestKit, KIT_WORDS } = await import('../lib/db/alliances/kit');
        const { SecurityDenial } = await import('../lib/errors');
        for (const stockId of [502, 503]) {
            const e = await requestKit(US, { partnerOrgId: THEM, stockId, quantity: 1, reason: 'Ours' }, 81).then(() => null, (x: unknown) => x);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', message: KIT_WORDS.STOCK_NOT_THEIRS });
        }
        await expect(requestKit(US, { partnerOrgId: THEM, stockId: 501, quantity: 1, reason: 'Theirs' }, 81)).rejects.toMatchObject({ clientCode: 'NOT_IN_SCOPE', httpStatus: 403 });
        untouched();
    });

    it('withdrawing another org\'s ask in a partner\'s queue is the one 404, and nothing is written', async () => {
        const { cancelKitRequest } = await import('../lib/db/alliances/kit');
        await expect(cancelKitRequest(US, THEIR_ASK, 81)).rejects.toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        untouched();
    });
});
