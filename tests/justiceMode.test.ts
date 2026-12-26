import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb } from './fixtures/govClockDb';
import { ORG, M, OFFICE, justiceSeed } from './fixtures/justiceDb';

// =============================================================================
// The Justice mode and the office writers' Can judge
// =============================================================================
// gov:set_justice_mode is gov:admin's. A move to a hearing mode with no live judging office creates a Judicial branch
// (when there is none) and ONE Appointed office, "Tribunal member" with 3 seats or "Judge" with 1, through the existing
// branch and office writers; refused in words while no government is saved; a move to Off closes nothing; a missing
// government row reads Off. gov:create_position / gov:update_position accept canJudge.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, args: Record<string, unknown>) => h.db.client.rpc(fn, args) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, admin: { id: 4, name: 'Admin' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));

const { setJusticeMode, readJusticeSetting } = await import('../lib/db/government/justice/mode');
const { createGovernmentPosition, updateGovernmentPosition } = await import('../lib/db/government/structure');
const { fullPermissionMap } = await import('../api/services');

const GOV_ADMIN = { id: M.officer, roleId: 4, permissions: ['gov:view', 'gov:manage', 'gov:admin'] };

beforeEach(() => {
    h.db = makeGovDb(justiceSeed());
});

const judging = () => h.db.tables.government_positions.filter((p) => p.can_judge === true && p.archived_at == null);
const setMode = (mode: 'off' | 'tribunal' | 'court', hearsRemoval?: boolean) =>
    setJusticeMode(ORG, GOV_ADMIN, { mode, hearsRemoval }).then((r) => r, (e: unknown) => e as Error & { clientCode?: string; httpStatus?: number });

describe('gov:set_justice_mode', () => {
    it('is gov:admin\'s in the map', () => {
        expect(fullPermissionMap['gov:set_justice_mode']).toBe('gov:admin');
    });

    it('A move to a Tribunal with no judging office creates a Judicial branch and "Tribunal member" with 3 seats', async () => {
        h.db.tables.government_positions = h.db.tables.government_positions.filter((p) => p.can_judge !== true);
        h.db.tables.government_configs[0].justice_mode = 'off';
        const out = await setMode('tribunal');
        expect(out).toMatchObject({ mode: 'tribunal', createdOffice: { name: 'Tribunal member', seats: 3 } });
        const branch = h.db.tables.government_branches.find((b) => b.branch_type === 'Judicial');
        expect(branch).toMatchObject({ name: 'Judiciary' });
        expect(judging()).toEqual([expect.objectContaining({ name: 'Tribunal member', max_holders: 3, fill_method: 'Appointed', branch_id: branch!.id, permissions_granted: [] })]);
        expect(h.db.tables.government_configs[0].justice_mode).toBe('tribunal');
    });

    it('A Court gets "Judge" with 1 seat, in the Judicial branch the org already has', async () => {
        h.db.tables.government_positions = h.db.tables.government_positions.filter((p) => p.can_judge !== true);
        h.db.tables.government_branches.push({ id: 7, organization_id: ORG, name: 'Courts', branch_type: 'Judicial', archived_at: null, sort_order: 20 });
        const out = await setMode('court');
        expect(out).toMatchObject({ mode: 'court', createdOffice: { name: 'Judge', seats: 1, branchId: 7 } });
        expect(h.db.tables.government_branches.filter((b) => b.branch_type === 'Judicial')).toHaveLength(1);
        expect(judging()).toEqual([expect.objectContaining({ name: 'Judge', max_holders: 1, branch_id: 7 })]);
    });

    it('an org that already has a judging office gets nothing new', async () => {
        const before = h.db.tables.government_positions.length;
        expect(await setMode('court')).toMatchObject({ mode: 'court', createdOffice: null });
        expect(h.db.tables.government_positions).toHaveLength(before);
    });

    it('a move to Off creates nothing and closes nothing', async () => {
        h.db.tables.government_positions = h.db.tables.government_positions.filter((p) => p.can_judge !== true);
        h.db.tables.government_cases.push({ id: 'c1', organization_id: ORG, state: 'hearing' });
        expect(await setMode('off')).toMatchObject({ mode: 'off', createdOffice: null });
        expect(judging()).toEqual([]);
        expect(h.db.tables.government_cases[0].state).toBe('hearing');
        expect(h.db.writes('government_cases')).toEqual([]);
    });

    it('the removal setting is written only when sent', async () => {
        expect(await setMode('tribunal', true)).toMatchObject({ hearsRemoval: true });
        expect(await setMode('court')).toMatchObject({ hearsRemoval: true });
        expect(await setMode('court', false)).toMatchObject({ hearsRemoval: false });
    });

    it('refused in words while no government is saved; nothing is created', async () => {
        h.db.tables.government_configs = [];
        h.db.tables.government_positions = [];
        const out = await setMode('tribunal');
        expect(out).toMatchObject({ clientCode: 'NO_GOVERNMENT', httpStatus: 409, message: 'Set up the government first. Justice is part of it.' });
        expect(h.db.tables.government_positions).toEqual([]);
        expect(h.db.writes('government_branches')).toEqual([]);
    });

    it('an office already called "Tribunal member" that cannot judge is said in words, not duplicated', async () => {
        h.db.tables.government_positions = h.db.tables.government_positions.filter((p) => p.can_judge !== true);
        h.db.tables.government_positions.push({ id: 60, organization_id: ORG, name: 'Tribunal member', can_judge: false, archived_at: null });
        h.db.tables.government_configs[0].justice_mode = 'off';
        expect(await setMode('tribunal')).toMatchObject({ clientCode: 'OFFICE_NAME_TAKEN', httpStatus: 409 });
        expect(h.db.writes('government_positions')).toEqual([]);
        // The mode never moves on with no office that can judge.
        expect(h.db.tables.government_configs[0].justice_mode).toBe('off');
    });
});

describe('gov:set_justice_mode when the offices cannot be read', () => {
    it('refuses in words (503), creates no office and leaves the mode where it was', async () => {
        h.db.tables.government_configs[0].justice_mode = 'off';
        h.db.fail = (call) => (call.table === 'government_positions' && call.verb === 'select' ? { code: '57014', message: 'timeout' } : null);
        expect(await setMode('tribunal')).toMatchObject({ clientCode: 'JUSTICE_UNREAD', httpStatus: 503, message: "Couldn't check which judges can sit. Try again." });
        expect(h.db.writes('government_positions')).toEqual([]);
        expect(h.db.tables.government_configs[0].justice_mode).toBe('off');
    });
});

describe('the mode read', () => {
    it('a missing government row reads Off, not saved', async () => {
        h.db.tables.government_configs = [];
        expect(await readJusticeSetting(ORG)).toEqual({ saved: false, mode: 'off', hearsRemoval: false });
    });

    it('a row without a mode word, or a failed read, is a 503 in words', async () => {
        h.db.tables.government_configs[0].justice_mode = 'maybe';
        await expect(readJusticeSetting(ORG)).rejects.toMatchObject({ httpStatus: 503, message: "Couldn't check whether Justice is on." });
        h.db.tables.government_configs[0].justice_mode = 'court';
        h.db.fail = () => ({ code: '08006', message: 'gone' });
        await expect(readJusticeSetting(ORG)).rejects.toMatchObject({ httpStatus: 503 });
    });
});

describe('the office writers accept canJudge', () => {
    it('gov:create_position writes can_judge and maps canJudge', async () => {
        const made = await createGovernmentPosition({ name: 'Magistrate', branchId: 1, canJudge: true }, ORG, GOV_ADMIN);
        expect(made?.canJudge).toBe(true);
        expect(h.db.tables.government_positions.find((p) => p.name === 'Magistrate')).toMatchObject({ can_judge: true });
        const plain = await createGovernmentPosition({ name: 'Clerk', branchId: 1 }, ORG, GOV_ADMIN);
        expect(plain?.canJudge).toBe(false);
    });

    it('gov:update_position turns it on and off; off takes its holders off the benches of the cases being heard', async () => {
        await updateGovernmentPosition(OFFICE.title, { canJudge: true }, ORG, GOV_ADMIN);
        expect(h.db.tables.government_positions.find((p) => p.id === OFFICE.title)).toMatchObject({ can_judge: true });
        h.db.tables.government_cases.push({ id: 'c-hear', organization_id: ORG, state: 'hearing' });
        h.db.tables.government_case_bench.push({ id: 'b1', organization_id: ORG, case_id: 'c-hear', member_id: M.j1, position_id: OFFICE.judging, left_at: null, left_reason: null });
        await updateGovernmentPosition(OFFICE.judging, { canJudge: false }, ORG, GOV_ADMIN);
        expect(h.db.tables.government_positions.find((p) => p.id === OFFICE.judging)).toMatchObject({ can_judge: false });
        expect(h.db.tables.government_case_bench[0]).toMatchObject({ left_reason: 'seat_ended' });
    });
});
