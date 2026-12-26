// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `changelog_credits` (lib/db/support/credits.ts), Reported by on a changelog line. Opted in only (credit_ok); names from the
// reader's own org only, every read org-scoped; a Client, by the system Client ROLE ID, none (a Client role that cannot be placed
// counts as it). Through the fault the line fixed: a fixed thread's release line, a merged report through its root. Never a count of
// anyone else, and never a member who has left. Over tests/fixtures/supportDb.ts.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));

const { resetSupportWorld, world, ORG, OTHER_ORG, CLIENT_ROLE } = await import('./fixtures/supportDb');
const { readChangelogCredits } = await import('../lib/db/support/credits');

const MEMBER = { id: 11, roleId: 2 };
const CLIENT = { id: 12, roleId: CLIENT_ROLE };
const T_WIKI = '7a000000-0000-4000-8000-000000000001';
const T_FLEET = '7a000000-0000-4000-8000-000000000002';
const T_OPEN = '7a000000-0000-4000-8000-000000000003';
const T_SENTENCE = '7a000000-0000-4000-8000-000000000004';

let n = 0;
const rid = () => `5b000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
function person(id: number, name: string, over: Record<string, unknown> = {}, org = ORG) {
    world.tables.users.push({ id, organization_id: org, name, display_name: null, avatar_url: null, role_id: 2, departed_at: null, deleted_at: null, ...over });
}
function report(over: Record<string, unknown>): string {
    const id = rid();
    world.tables.support_reports.push({
        id, organization_id: ORG, kind: 'bug', reporter_id: 31, credit_ok: true, state: 'fixed', thread_id: T_WIKI, merged_into: null, ...over,
    });
    return id;
}

beforeEach(() => {
    n = 0;
    resetSupportWorld();
    world.tables.support_threads.push(
        { id: T_WIKI, kind: 'fault', state: 'fixed', release_line: 'open-justice', fixed_in_build: '16.0.1' },
        { id: T_FLEET, kind: 'fault', state: 'fixed', release_line: ' Open-Fleet-Loans ', fixed_in_build: '16.0.1' },
        { id: T_OPEN, kind: 'fault', state: 'reproduced', release_line: 'duty', fixed_in_build: null },
        { id: T_SENTENCE, kind: 'fault', state: 'fixed', release_line: 'Wiki fixes in 16.0.1', fixed_in_build: '16.0.1' },
    );
    person(11, 'Reader');
    person(31, 'Cutter');
    person(32, 'Mercer');
    person(33, 'Tallow');
    person(34, 'Gone', { departed_at: '2026-11-01T00:00:00.000Z' });
    person(35, 'Deleted', { deleted_at: '2026-11-01T00:00:00.000Z' });
    person(31, 'Stranger', {}, OTHER_ORG);
    person(36, 'Elsewhere', {}, OTHER_ORG);
});

const names = async (viewer = MEMBER) => Object.fromEntries((await readChangelogCredits(ORG, viewer)).changelogCredits.map((c) => [c.key, c.people.map((p) => p.name)]));

describe('opted in only', () => {
    it("names a reporter who ticked the credit on the line their fault's fix names, and never one who did not", async () => {
        report({ reporter_id: 31 });
        report({ reporter_id: 32, credit_ok: false });
        expect(await names()).toEqual({ 'open-justice': ['Cutter'] });
    });

    it('a line nobody opted in on is absent: no count, no "and others"', async () => {
        report({ reporter_id: 32, credit_ok: false });
        const read = await readChangelogCredits(ORG, MEMBER);
        expect(read).toEqual({ changelogCredits: [] });
    });
});

describe('own org only', () => {
    it("another org's report on the same thread names nobody here, and a name is read in this org alone", async () => {
        report({ reporter_id: 31 });
        report({ reporter_id: 36, organization_id: OTHER_ORG });
        // Their member 32 is not our Mercer: an id is only ever read inside its own org.
        report({ reporter_id: 32, organization_id: OTHER_ORG, thread_id: T_FLEET });
        const read = await readChangelogCredits(ORG, MEMBER);
        expect(read.changelogCredits).toEqual([{ key: 'open-justice', people: [{ id: 31, name: 'Cutter', avatarUrl: null }] }]);
        expect(JSON.stringify(read)).not.toMatch(/Elsewhere|Stranger|Mercer/);
        // Every read of a tenant table in the call named this org.
        for (const c of world.calls.filter((x) => x.table === 'support_reports' || x.table === 'users')) {
            expect(c.filters, `${c.table} ${c.filters.join(' ')}`).toContain(`organization_id=eq.${ORG}`);
        }
    });

    it("a merged report's root is followed inside the org, never into another org's row", async () => {
        const root = report({ reporter_id: 32, credit_ok: false });
        report({ reporter_id: 33, thread_id: null, merged_into: root });
        const foreignRoot = rid();
        world.tables.support_reports.push({ id: foreignRoot, organization_id: OTHER_ORG, kind: 'bug', reporter_id: 36, credit_ok: true, state: 'fixed', thread_id: T_FLEET, merged_into: null });
        report({ reporter_id: 31, thread_id: null, merged_into: foreignRoot });
        expect(await names()).toEqual({ 'open-justice': ['Tallow'] });
    });
});

describe('a Client none, by the role id', () => {
    it('a Client reads no names and nothing is read for them', async () => {
        report({ reporter_id: 31 });
        world.calls = [];
        expect(await readChangelogCredits(ORG, CLIENT)).toEqual({ changelogCredits: [] });
        expect(world.calls.filter((c) => c.table === 'support_reports')).toHaveLength(0);
    });

    it('an org whose Client role cannot be placed reads as a Client (fail closed)', async () => {
        report({ reporter_id: 31 });
        world.clientRole.delete(ORG);
        expect(await readChangelogCredits(ORG, MEMBER)).toEqual({ changelogCredits: [] });
    });
});

describe('through the fix', () => {
    it("only a fixed thread whose line is a key this build knows; spacing and case aside; a sentence names no line", async () => {
        report({ reporter_id: 31, thread_id: T_FLEET });
        report({ reporter_id: 32, thread_id: T_OPEN, state: 'reproduced' });
        report({ reporter_id: 33, thread_id: T_SENTENCE });
        expect(await names()).toEqual({ 'open-fleet-loans': ['Cutter'] });
    });

    it('a member who has left or been deleted is not named; the rest are, by name', async () => {
        report({ reporter_id: 34 });
        report({ reporter_id: 35 });
        report({ reporter_id: 33 });
        report({ reporter_id: 31 });
        report({ reporter_id: 31 });
        expect(await names()).toEqual({ 'open-justice': ['Cutter', 'Tallow'] });
    });

    it('strict: a read that fails throws, never a quiet empty', async () => {
        report({ reporter_id: 31 });
        world.faults['support_threads:select'] = { code: '08006', message: 'gone' };
        await expect(readChangelogCredits(ORG, MEMBER)).rejects.toThrow(/the fixed threads/);
        await expect(readChangelogCredits('', MEMBER)).rejects.toThrow(/organizationId is required/);
    });
});
