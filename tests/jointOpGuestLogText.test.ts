import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A name never crosses between orgs inside a WORD either
// =============================================================================
// The server writes its own log lines with the actor's name first ("<name> joined the operation", "<name> set personal
// status to Engaged", "<name> added a seat"), and an ADD_MEMBER line names a second person. The guest projection
// (lib/operations/guestProjection.ts) rebuilds those words for a reader of another org (the label for the name), an
// ADD_MEMBER line naming someone not the reader's own reads in words naming nobody, the writer never names a guest it
// adds, the mirror carries ORDER lines only (a CHANGE line is the host's log), and the AI draft's prompt names nobody on
// an operation another org is on. World: tests/fixtures/opGuestWorld.ts.

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined, clear: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
const ai = vi.hoisted(() => ({ inputs: [] as unknown[] }));
vi.mock('../lib/ai.js', () => ({
    generateAARSummary: async (input: unknown) => { ai.inputs.push(input); return { summary: 's', lessonsLearned: 'l' }; },
}));

const { world, resetOpGuestWorld, HOST, ALLY, OP, U, VIEWER } = await import('./fixtures/opGuestWorld');
const ops = await import('../lib/db/ops');
const { ADD_MEMBER_NEUTRAL } = await import('../lib/operations/guestProjection');
const { guestKeyOf } = await import('../lib/db/opGuests');
import type { HydratedOperation, OperationLogEntry, User } from '../types';

const host = VIEWER.hostStaff as unknown as User;
const ally = VIEWER.allyMember as unknown as User;
const T1 = '2026-10-20T19:00:00.000Z';

/** What PostgREST's `log:operation_log_entries(..., author:users(...))` embed hands back for the rows the writers inserted. */
function embedWrittenLog(): void {
    const opRow = world.rows.operations[0] as { log: Array<Record<string, unknown>> };
    let id = 100;
    for (const r of world.rows.operation_log_entries ?? []) {
        const a = world.rows.users.find((u) => u.id === r.author_id)!;
        opRow.log.push({
            id: id++, operation_id: OP, entry_type: r.entry_type, section: r.section ?? null, log_entry: r.log_entry, author_id: r.author_id,
            uec_amount: r.uec_amount ?? null, created_at: T1, cost_category: null, cost_description: null,
            author: { id: a.id, name: a.name, avatar_url: a.avatar_url },
        });
    }
}

/** A stored line, as an older writer left it. */
function storedLine(id: number, entryType: string, logEntry: string, authorId: number): void {
    const a = world.rows.users.find((u) => u.id === authorId)!;
    (world.rows.operations[0] as { log: Array<Record<string, unknown>> }).log.push({
        id, operation_id: OP, entry_type: entryType, section: null, log_entry: logEntry, author_id: authorId,
        uec_amount: null, created_at: T1, cost_category: null, cost_description: null, author: { id: a.id, name: a.name, avatar_url: a.avatar_url },
    });
}

const reads = async (viewer: User): Promise<HydratedOperation[]> =>
    [await ops.getOperationById(OP, viewer), await ops.getFullOperationDetails(OP, HOST, viewer)] as HydratedOperation[];
const lineOf = (op: HydratedOperation, id: number): OperationLogEntry | undefined => op.log.find((l) => l.id === id);

beforeEach(() => { resetOpGuestWorld(); world.rows.operation_log_entries = []; ai.inputs = []; });

describe('the host reads a guest\'s server-written line under their label', () => {
    it('operation:update_participant_live_status by the ally\'s member: the words kept, the name the label, on both reads', async () => {
        await ops.updateParticipantLiveStatus(OP, U.alice, 'Engaged', ALLY);
        embedWrittenLog();
        expect(world.rows.operation_log_entries.at(-1)?.log_entry).toBe('Alice Ally set personal status to Engaged');
        for (const op of await reads(host)) {
            const line = lineOf(op, 100)!;
            expect(JSON.stringify(op)).not.toContain('Alice Ally');
            expect(line.logEntry).toMatch(/^Sparrow\b.* set personal status to Engaged$/);
            expect(line.author?.id).toBe(guestKeyOf(OP, U.alice));
        }
    });

    it('a stored line not led by the guest\'s name as the read holds it (renamed since) reads as its kind, never the old name', async () => {
        storedLine(200, 'JOIN', 'Alicia Formerly joined the operation', U.alice);
        for (const op of await reads(host)) {
            expect(lineOf(op, 200)?.logEntry).toMatch(/^Sparrow\b.* joined the operation$/);
            expect(JSON.stringify(op)).not.toContain('Alicia Formerly');
        }
    });

    it('a guest\'s own words (a note) stay theirs, under the label', async () => {
        storedLine(201, 'NOTE', 'Contact bearing 090.', U.alice);
        for (const op of await reads(host)) expect(lineOf(op, 201)?.logEntry).toBe('Contact bearing 090.');
    });
});

describe('ADD_MEMBER names a second person', () => {
    it('the host adding the ally\'s member writes a line naming nobody', async () => {
        await ops.addOperationParticipant(OP, U.bob, U.hana, HOST);
        const line = (world.rows.operation_log_entries ?? []).find((r) => r.entry_type === 'ADD_MEMBER');
        expect(line?.log_entry).toBe(ADD_MEMBER_NEUTRAL);
        expect(JSON.stringify(world.rows.operation_log_entries)).not.toContain('Bob Ally');
    });

    it('a stored line naming a guest reads in words naming nobody; one naming the reader\'s own roster member is kept', async () => {
        storedLine(202, 'ADD_MEMBER', 'Bob Ally added by Hana Host', U.hana);
        storedLine(203, 'ADD_MEMBER', 'Hana Host added by Hugo Host', U.hugo);
        for (const op of await reads(host)) {
            expect(lineOf(op, 202)?.logEntry).toBe(ADD_MEMBER_NEUTRAL);
            expect(lineOf(op, 203)?.logEntry).toBe('Hana Host added by Hugo Host');
            expect(JSON.stringify(op)).not.toContain('Bob Ally');
        }
    });

    it('a guest\'s ADD_MEMBER line reads in words naming nobody', async () => {
        storedLine(204, 'ADD_MEMBER', 'Bob Ally added by Alice Ally', U.alice);
        for (const op of await reads(host)) {
            expect(lineOf(op, 204)?.logEntry).toBe(ADD_MEMBER_NEUTRAL);
            expect(JSON.stringify(op)).not.toMatch(/Bob Ally|Alice Ally/);
        }
    });
});

describe('the mirror carries the logged orders, never a host CHANGE line', () => {
    it('logLiveChange by the host\'s deputy (section admin): the ally reads the ORDER line and not the change; the host reads both', async () => {
        await ops.logLiveChange(OP, 'Active' as never, 'admin', 'added a seat', U.hugo);
        embedWrittenLog();
        for (const op of await reads(ally)) {
            expect(op.mirror).toBe(true);
            expect(op.log.map((l) => l.entryType)).toContain('ORDER');
            expect(op.log.some((l) => l.entryType === 'CHANGE')).toBe(false);
            expect(JSON.stringify(op)).not.toContain('Hugo Host');
        }
        for (const op of await reads(host)) expect(lineOf(op, 100)?.logEntry).toBe('Hugo Host added a seat');
    });
});

describe('the AI draft (operation:generate_aar_summary)', () => {
    it('on an operation another org is on, the prompt names no author: the guest\'s name never, nor the host\'s for the mirror', async () => {
        await ops.generateAARDraftForOperation(OP, HOST);
        const entries = (ai.inputs[0] as { entries: Array<{ authorName?: string }> }).entries;
        expect(entries).toHaveLength(3);
        expect(entries.every((e) => e.authorName === undefined)).toBe(true);
        expect(JSON.stringify(ai.inputs)).not.toMatch(/Alice Ally|Hana Host|Hugo Host/);
    });

    it('the host\'s own operation (no ally, is_joint false) names its own authors, and still nobody of another org', async () => {
        world.rows.operation_allied_orgs = [];
        (world.rows.operations[0] as { is_joint: boolean }).is_joint = false;
        await ops.generateAARDraftForOperation(OP, HOST);
        const names = (ai.inputs[0] as { entries: Array<{ authorName?: string }> }).entries.map((e) => e.authorName);
        expect(names).toEqual(expect.arrayContaining(['Hugo Host', 'Hana Host']));
        expect(JSON.stringify(ai.inputs)).not.toContain('Alice Ally');
    });

    it('an ally invited but not yet answered (is_joint false, a pending row) already keeps every name out', async () => {
        world.rows.operation_allied_orgs = [{ id: 1, operation_id: OP, organization_id: ALLY, accepted: false }];
        (world.rows.operations[0] as { is_joint: boolean }).is_joint = false;
        await ops.generateAARDraftForOperation(OP, HOST);
        expect(JSON.stringify(ai.inputs)).not.toMatch(/Alice Ally|Hana Host|Hugo Host/);
    });
});
