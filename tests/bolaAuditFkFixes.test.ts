import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// BOLA audit (2026) — client-supplied FK in-org asserts
// =============================================================================
// The service-role client bypasses RLS, so a write that persists a CLIENT-SUPPLIED foreign-key VALUE must
// confirm that id is in the caller's org before using it. These pin the in-org guards added for the 9 confirmed
// audit findings; hr-1 createTransferRequest; targetUnitId / currentUnitId (units) hr-2 createHRInterview;
// templateId (hr_interview_templates) hr-3 createJobPosting; allyOrgId (org_alliances accepted) sys-1
// updateRankMapping; rankId (ranks) sys-2 addLocation; parent_id (locations) wh-1 createPlace; parentId qm-1
// requestIssuance; operationId (operations) Each refusal seeds the FK row in a FOREIGN org and asserts the
// helper throws AND performs no write (touched table == 0). Behaviour-true Supabase stub mirrors
// tests/crossOrgFkValidation.test.ts (+ a no-op .or()/.rpc() for the ally + qm paths).

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        touched: {} as Record<string, number>,
    };

    type Pred = { op: 'eq' | 'in' | 'is'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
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
                return insertRows.map((r, i) => ({ id: 1000 + i, created_at: '2026-01-01T00:00:00Z', ...r }));
            }
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            if (verb === 'update' || verb === 'delete') {
                state.touched[table] = (state.touched[table] || 0) + matched.length;
            }
            return matched;
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            or: () => builder,   // canonical-pair filter — no-op: refusal cases seed NO alliance row
            not: () => builder,
            ilike: () => builder,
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
        rpc: async () => ({ data: null, error: null }),
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: () => undefined,
}));
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: () => undefined,
    sendPushToStaff: () => undefined,
    sendPushToCommand: () => undefined,
}));

import { createTransferRequest, createHRInterview, createJobPosting } from '../lib/db/hr';
import { inviteAllyToOperation } from '../lib/db/ops';
import { updateRankMapping, addLocation } from '../lib/db/system';
import { requestIssuance } from '../lib/db/quartermaster';
import { createPlace } from '../lib/db/places';

const ORG = 'org-caller';
const FOREIGN = 'org-victim';
const ALLY_UUID = '00000000-0000-0000-0000-000000000022';
// The invite asks our Intelligence whether the ally is withheld from the inviter, which takes a real org id.
const CALLER_UUID = '00000000-0000-0000-0000-000000000011';

beforeEach(() => {
    h.state.rows = {};
    h.state.touched = {};
});

describe('hr-1 createTransferRequest — unit FKs must be in-org', () => {
    it('refuses a foreign targetUnitId (no transfer-request write)', async () => {
        h.state.rows.units = [{ id: 9, organization_id: FOREIGN }];
        await expect(createTransferRequest({ userId: 1, targetUnitId: 9, reason: 'x', organizationId: ORG }))
            .rejects.toThrow(/access to that resource/i);
        expect(h.state.touched.hr_transfer_requests || 0).toBe(0);
    });

    it('accepts an in-org targetUnitId (the insert runs)', async () => {
        h.state.rows.units = [{ id: 9, organization_id: ORG }];
        await createTransferRequest({ userId: 1, targetUnitId: 9, reason: 'x', organizationId: ORG }).catch(() => {});
        expect(h.state.touched.hr_transfer_requests).toBe(1);
    });
});

describe('hr-2 createHRInterview — templateId must be in-org', () => {
    it('refuses a foreign templateId (no interview write)', async () => {
        h.state.rows.hr_applications = [{ id: 'app-1', organization_id: ORG }];
        h.state.rows.hr_interview_templates = [{ id: 5, organization_id: FOREIGN }];
        await expect(createHRInterview({ applicationId: 'app-1', organizationId: ORG, templateId: 5, panelMemberIds: [] } as any))
            .rejects.toThrow(/access to that resource/i);
        expect(h.state.touched.hr_interviews || 0).toBe(0);
    });
});

describe('hr-3 createJobPosting — positionId must be in-org', () => {
    it('refuses a foreign positionId (no job write)', async () => {
        h.state.rows.personnel_positions = [{ id: 5, organization_id: FOREIGN }];
        await expect(createJobPosting({ title: 'T', positionId: 5, organizationId: ORG } as any))
            .rejects.toThrow(/access to that resource/i);
        expect(h.state.touched.hr_job_postings || 0).toBe(0);
    });
});

describe('Ally must be an accepted ally + valid UUID', () => {
    it('refuses a non-allied org (no allied-org write)', async () => {
        // No org_alliances row seeded → the Active-alliance probe returns nothing.
        await expect(inviteAllyToOperation('op-1', ALLY_UUID, 1, CALLER_UUID))
            .rejects.toThrow(/not switched on for joint operations|no longer here/);
        expect(h.state.touched.operation_federated_orgs || 0).toBe(0);
    });

    it('refuses a non-UUID allyOrgId (PostgREST .or() injection guard)', async () => {
        await expect(inviteAllyToOperation('op-1', 'not-a-uuid),or(id.not.is.null', 1, ORG))
            .rejects.toThrow(/no longer here/);
        expect(h.state.touched.operation_federated_orgs || 0).toBe(0);
    });
});

describe('sys-1 updateRankMapping — rankId must be in-org', () => {
    it('refuses a foreign rankId (no rank-mapping write)', async () => {
        h.state.rows.ranks = [{ id: 5, organization_id: FOREIGN }];
        await expect(updateRankMapping('333333333333333333', 5, ORG, null, 7))
            .rejects.toThrow(/does not belong to this organization/i);
        expect(h.state.touched.rank_mappings || 0).toBe(0);
    });
});

describe('sys-2 addLocation — parent_id must be in-org', () => {
    it('refuses a foreign parent location (no location write)', async () => {
        h.state.rows.locations = [{ id: 5, organization_id: FOREIGN }];
        await expect(addLocation({ name: 'L', parent_id: 5 } as any, ORG))
            .rejects.toThrow(/does not belong to this organization/i);
        expect(h.state.touched.locations || 0).toBe(0);
    });
});

describe('wh-1 createPlace — parentId must be in-org', () => {
    it('refuses a foreign parent location (no qm-location write)', async () => {
        h.state.rows.quartermaster_locations = [{ id: 5, organization_id: FOREIGN }];
        await expect(createPlace(ORG, { name: 'L', parentId: 5 }))
            .rejects.toThrow(/does not belong to this organization/i);
        expect(h.state.touched.quartermaster_locations || 0).toBe(0);
    });
});

describe('qm-1 requestIssuance — operationId must be in-org', () => {
    it('refuses a foreign operationId (no issuance write)', async () => {
        const foreignOp = '7a7a7a7a-0000-4000-8000-000000000007';
        h.state.rows.quartermaster_inventory = [{ id: 1, organization_id: ORG }];
        h.state.rows.operations = [{ id: foreignOp, organization_id: FOREIGN }];
        await expect(requestIssuance(ORG, 1, { inventoryId: 1, quantity: 1, operationId: foreignOp } as any))
            .rejects.toThrow(/does not belong to this organization/i);
        expect(h.state.touched.quartermaster_issuances || 0).toBe(0);
    });
});
