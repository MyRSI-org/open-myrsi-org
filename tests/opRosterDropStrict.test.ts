import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The roster drop judges each member from a STRICT read only. The member's role grants, clearance and markers come from the drop's
// own select (never getUserById's lighter fallback row, which carries no markers), and the REAL resolveActingUser runs strict: a
// failed office-grant policy read or a failed clearance-lapse read throws, so the member is `unchecked` and stays on the roster,
// never "no longer cleared". Positive twins: the same member is kept when every read answers, and an uncleared one is still taken
// off.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000aa';
const OP = '11111111-1111-4111-8111-111111111111';
const MARKED = 114;
const ELDER = 115;
const BARE = 116;

type Res = { data: unknown; error: { code: string; message?: string } | null };

const h = vi.hoisted(() => ({
    usersFail: false,
    policyFails: false,
    floorFails: false,
    reads: [] as string[],
}));

function answer(table: string, select: string, mode: 'maybe' | 'many'): Res {
    h.reads.push(table);
    if (table === 'operations') {
        return { data: { id: OP, status: 'Scheduled', type: 'Other', owner_id: 900, is_special: false, clearance_level: 3, limiting_markers: [{ marker_id: 7 }] }, error: null };
    }
    if (table === 'operation_participants') return { data: [{ user_id: MARKED }, { user_id: ELDER }, { user_id: BARE }], error: null };
    if (table === 'operation_intents' || table === 'operation_grants' || table === 'operation_slot_assignments') return { data: [], error: null };
    if (table === 'users') {
        if (h.usersFail) return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
        const base = (id: number, level: number, reviewedAt: string | null, markers: number[]) => ({
            id, organization_id: ORG, role_id: 2, clearance_reviewed_at: reviewedAt,
            role: { id: 2, role_permissions: [{ permission: { name: 'operations:view' } }] },
            clearance_level: level > 0 ? { id: level, level, name: `L${level}`, description: null } : null,
            limiting_markers: markers.map((m) => ({ marker: { id: m } })),
        });
        // MARKED holds level 3 and marker 7 (meets it); ELDER holds level 5 unreviewed for two years (may have lapsed) and marker 7;
        // BARE holds neither (taken off whenever the reads answer).
        return { data: [base(MARKED, 3, '2026-11-01T00:00:00Z', [7]), base(ELDER, 5, '2024-01-01T00:00:00Z', [7]), base(BARE, 0, null, [])], error: null };
    }
    if (table === 'office_grant_policy') {
        if (h.policyFails) return { data: null, error: { code: '57014' } };
        return { data: null, error: null };
    }
    if (table === 'release_notices') {
        if (h.floorFails) return { data: null, error: { code: '57014' } };
        // The uplift ran a month ago: ELDER's twelve months run from it, so the clearance has not lapsed.
        return { data: [{ created_at: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString() }], error: null };
    }
    if (table === 'security_clearances') return { data: [{ id: 3, level: 3, name: 'L3', description: null }], error: null };
    // The org's seeded roles: the Client role placed.
    if (table === 'roles') return { data: [{ id: 9, name: 'Client', is_system: true }, { id: 2, name: 'Member', is_system: true }], error: null };
    void select; void mode;
    return { data: null, error: { code: 'XX000', message: `not in this test: ${table}` } };
}

function client() {
    return {
        from(table: string) {
            let select = '';
            const api: Record<string, unknown> = {
                select(s: string) { select = s; return api; },
                eq() { return api; }, gt() { return api; }, is() { return api; }, in() { return api; }, lt() { return api; }, order() { return api; }, limit() { return api; },
                maybeSingle() { return Promise.resolve(answer(table, select, 'maybe')); },
                single() { return Promise.resolve(answer(table, select, 'maybe')); },
                then(ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) { return Promise.resolve(answer(table, select, 'many')).then(ok, bad); },
            };
            return api;
        },
        rpc() { return Promise.resolve({ data: null, error: { code: 'XX000' } }); },
    };
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: client(),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { dropRosterWhoNoLongerSee } = await import('../lib/db/opRosterDrop');
const { resetClearanceFloors } = await import('../lib/db/clearanceLapse');

beforeEach(() => {
    h.usersFail = false;
    h.policyFails = false;
    h.floorFails = false;
    h.reads = [];
    resetClearanceFloors();
});

describe('the roster drop judges from a strict read: a failed read is never a drop', () => {
    it('control: every read answers; the cleared marker holders stay, the bare member is taken off', async () => {
        const leave = vi.fn(async (..._a: unknown[]) => true);
        expect(await dropRosterWhoNoLongerSee(ORG, OP, 1, leave)).toEqual({ dropped: 1, unchecked: 0 });
        expect(leave.mock.calls.map((c) => c[1])).toEqual([BARE]);
    });

    it('the members read times out: nobody is taken off, every member is unchecked (no lighter row without markers is judged)', async () => {
        h.usersFail = true;
        const leave = vi.fn(async (..._a: unknown[]) => true);
        expect(await dropRosterWhoNoLongerSee(ORG, OP, 1, leave)).toEqual({ dropped: 0, unchecked: 3 });
        expect(leave).not.toHaveBeenCalled();
        expect(h.reads.filter((t) => t === 'users')).toHaveLength(1);
    });

    it('the office grant policy cannot be read: an office-granted manager is never judged on role grants alone', async () => {
        h.policyFails = true;
        const leave = vi.fn(async (..._a: unknown[]) => true);
        expect(await dropRosterWhoNoLongerSee(ORG, OP, 1, leave)).toEqual({ dropped: 0, unchecked: 3 });
        expect(leave).not.toHaveBeenCalled();
    });

    it('the clearance floor cannot be read: a clearance that may have lapsed is unchecked, never cleared', async () => {
        h.floorFails = true;
        const leave = vi.fn(async (..._a: unknown[]) => true);
        expect(await dropRosterWhoNoLongerSee(ORG, OP, 1, leave)).toEqual({ dropped: 1, unchecked: 1 });
        expect(leave.mock.calls.map((c) => c[1])).toEqual([BARE]);
    });
});
