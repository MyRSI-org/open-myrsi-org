import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';
import type { HolderMatch } from '../lib/permissionHolders';

// =============================================================================
// Owed work goes only to the verifiers who can read what it is about
// =============================================================================
// The data is never spilled or sent to a member who does not have the access or the clearance. An owed-work row is itself
// a statement ("a report you cannot open is waiting", "someone asked for eyes on a file you cannot see") and one the
// member cannot settle or delete, so.
//   - a report waiting for review (intel_report) is owed by the intel:verify holders who clear it, its level and every
//     caveat (or intel:manage), never its filer; an edit of its classification while it waits closes the rows and asks the
//     verifiers who clear it NOW;
//   - an ask for eyes (intel_eyes) is owed by the verifiers who can read its subject, never the asker;
//   - both read their subject again once the rows exist: one settled in between is closed at once.
// Every signal still names the verifiers' whole audience, whoever was told.

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb,
    notices: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    onNotify: null as null | (() => void),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => {
        h.notices.push(input);
        const run = h.onNotify;
        h.onNotify = null;
        run?.();
        return { recipientIds: [], notificationIds: [] };
    }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 1; }),
}));
// The world's holders (tests/fixtures/intelWorld.ts): the verifiers are LOW (level 1), HIGH (level 3, caveat 7) and MANAGE
// (intel:manage, the one bypass); FILER and ADMIN read Intelligence but do not verify. Each member's ROLE grants, decided by
// the walk's own rule (lib/permissionHolders.ts grantsHold: the ladder by default, `{ anyOf }` exact), so an audience that
// narrows to an exact grant answers as the real walk would. MANAGE's role has intel:manage and NOT intel:verify ticked
// (Manage includes Verify), so MANAGE is a verifier only through the rung.
const { holdersOf } = vi.hoisted(() => {
    const ROLE_GRANTS: ReadonlyArray<readonly [number, readonly string[]]> = [
        [11, ['intel:view', 'intel:create']],
        [12, ['intel:view', 'intel:create', 'intel:verify']],
        [13, ['intel:view', 'intel:create', 'intel:verify', 'warrant:create', 'warrant:manage']],
        [14, ['intel:view', 'intel:create', 'intel:manage', 'warrant:create', 'warrant:manage']],
        [15, ['admin:access', 'intel:view', 'intel:create', 'warrant:create', 'warrant:manage']],
    ];
    return {
        holdersOf: async (_org: string, permission: string, opts?: { match?: HolderMatch }) => {
            const { grantsHold } = await import('../lib/permissionHolders');
            return { ids: ROLE_GRANTS.filter(([, grants]) => grantsHold(grants, permission, opts?.match)).map(([id]) => id), saturated: false };
        },
    };
});
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: vi.fn(holdersOf) }));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));

const records = await import('../lib/db/intelRecords');
const tasks = await import('../lib/db/intelTasks');
const { INTEL_NOTICE_SOURCES } = await import('../lib/db/intelNotices');
const { ORG, FILER, LOW, HIGH, MANAGE, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-000000000101';
const R1 = '00000000-0000-4000-8000-000000000201';

const owed = (source: string, sourceId?: string) =>
    h.notices.filter((n) => n.kind === 'action' && n.source === source && (sourceId === undefined || n.sourceId === sourceId));
const toOf = (n: Record<string, unknown> | undefined): number[] => [...((n?.to as { users?: number[] } | undefined)?.users ?? [])].sort((a, b) => a - b);
const resolvedFor = (source: string, sourceId: string) => h.resolves.filter((r) => r.source === source && r.sourceId === sourceId);

beforeEach(() => {
    h.notices = [];
    h.resolves = [];
    h.onNotify = null;
    seedWorld(h.db, { intel_subjects: [subject(S1, 'Target')] });
});

describe('a report waiting for review is owed only by the verifiers who clear it', () => {
    it('an unclassified filing: every verifier, never its filer, as owed work on the bell', async () => {
        const { id } = await records.fileRecord(ORG, actor(FILER), { subjectId: undefined, handle: 'Target', what: 'Two ships.', sureness: 'first_hand', suggestedLevel: 1 }, { kind: 'report' });
        const [n] = owed(INTEL_NOTICE_SOURCES.report, id);
        expect(toOf(n)).toEqual([LOW, HIGH, MANAGE]);
        expect(n).toMatchObject({ category: 'work', push: false, link: '?view=intel&page=queue', excludeUserIds: [FILER], signalAudience: { permission: 'intel:verify' } });
        // Generic words: nothing of the report, its subject or its filer.
        expect(`${String(n.title)} ${String(n.body)}`).not.toMatch(/Target|ships|member/i);
    });

    it('A report says a report waits, an encounter an encounter (the bell names them apart)', async () => {
        const { id: rep } = await records.fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'Two ships.', sureness: 'first_hand', suggestedLevel: 1 }, { kind: 'report' });
        const { id: enc } = await records.fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'Met them.', sureness: 'first_hand', suggestedLevel: 1 }, { kind: 'encounter' });
        expect(owed(INTEL_NOTICE_SOURCES.report, rep)[0]?.title).toBe('A report is waiting for review');
        expect(owed(INTEL_NOTICE_SOURCES.report, enc)[0]?.title).toBe('An encounter is waiting for review');
    });

    it('a filing at level 3: a level-1 verifier is never told it exists', async () => {
        const { id } = await records.fileRecord(ORG, actor(HIGH), { handle: 'Target', what: 'Fleet movements.', sureness: 'first_hand', suggestedLevel: 3 }, { kind: 'report' });
        expect(toOf(owed(INTEL_NOTICE_SOURCES.report, id)[0])).toEqual([MANAGE]);
    });

    it('a filing under a caveat: only the verifiers who hold it (or intel:manage)', async () => {
        // HIGH (holds 7) files at level 1 under caveat 7: LOW (level 1, no caveat 7) is not told.
        const caveated = await records.fileRecord(ORG, actor(HIGH), { handle: 'Target', what: 'Docked again.', sureness: 'first_hand', suggestedLevel: 1, markerIds: [7] }, { kind: 'report' });
        expect(toOf(owed(INTEL_NOTICE_SOURCES.report, caveated.id)[0])).toEqual([MANAGE]);
    });

    it('nobody else cleared: no row at all (never a row with nobody to settle it)', async () => {
        // HIGH files under caveat 7 at level 3; the only other who clears it is MANAGE. With MANAGE gone, nobody is owed it.
        const holders = await import('../lib/db/permissionHolders');
        vi.mocked(holders.usersHoldingPermission).mockImplementation(async (_org: string, permission: string) => ({
            ids: permission === 'intel:manage' ? [] : permission === 'intel:verify' ? [12, 13] : [11, 12, 13, 15],
            saturated: false,
        }) as never);
        try {
            await records.fileRecord(ORG, actor(HIGH), { handle: 'Target', what: 'Quiet.', sureness: 'first_hand', suggestedLevel: 3 }, { kind: 'report' });
            expect(owed(INTEL_NOTICE_SOURCES.report)).toEqual([]);
        } finally {
            vi.mocked(holders.usersHoldingPermission).mockImplementation(holdersOf as never);
        }
    });

    it('a head of Intelligence (intel:manage, Verify not ticked) is owed the report and the ask, once each', async () => {
        const holders = await import('../lib/db/permissionHolders');
        expect((await holders.usersHoldingPermission(ORG, 'intel:verify')).ids).toContain(MANAGE);
        const filed = await records.fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'Seen.', sureness: 'first_hand', suggestedLevel: 1 }, { kind: 'report' });
        expect(toOf(owed(INTEL_NOTICE_SOURCES.report, filed.id)[0])).toEqual([LOW, HIGH, MANAGE]);
        h.db.tables.intel_reports = [record(R1, S1, { created_by_id: HIGH, classification_level: 3, review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z' })];
        const eyes = await tasks.askForEyes(ORG, actor(HIGH), { subjectId: S1, note: 'Anyone near Yela?' });
        expect(toOf(owed(INTEL_NOTICE_SOURCES.eyes, eyes.id)[0])).toEqual([MANAGE]);
    });

    it('raised while it waits: the rows close and only the verifiers who clear it NOW are asked', async () => {
        const { id } = await records.fileRecord(ORG, actor(HIGH), { handle: 'Target', what: 'Seen.', sureness: 'first_hand', suggestedLevel: 1 }, { kind: 'report' });
        expect(toOf(owed(INTEL_NOTICE_SOURCES.report, id)[0])).toEqual([LOW, MANAGE]);
        h.notices = [];
        await records.updateReport(ORG, actor(HIGH), id, { suggestedLevel: 3 });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.report, id)).toEqual([expect.objectContaining({
            scope: 'group', resolvedBy: { by: 'system', reason: 'reclassified' }, signal: 'audience', signalAudience: { permission: 'intel:verify' },
        })]);
        expect(toOf(owed(INTEL_NOTICE_SOURCES.report, id)[0])).toEqual([MANAGE]);
    });

    it('an edit that leaves its classification as it was moves nobody\'s work', async () => {
        const { id } = await records.fileRecord(ORG, actor(HIGH), { handle: 'Target', what: 'Seen.', sureness: 'first_hand', suggestedLevel: 1 }, { kind: 'report' });
        h.notices = [];
        await records.updateReport(ORG, actor(HIGH), id, { what: 'Seen twice.', suggestedLevel: 1 });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.report, id)).toEqual([]);
        expect(owed(INTEL_NOTICE_SOURCES.report, id)).toEqual([]);
    });

    it('a review that lands while the rows are being written closes them at once (read again after they exist)', async () => {
        h.onNotify = () => {
            const row = h.db.rows('intel_reports').find((r) => r.record_kind === 'report');
            Object.assign(row as Record<string, unknown>, { review_state: 'accepted', accepted_by: LOW, accepted_at: '2026-10-14T00:00:00.000Z' });
        };
        const { id } = await records.fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'Seen.', sureness: 'first_hand', suggestedLevel: 0 }, { kind: 'report' });
        expect(owed(INTEL_NOTICE_SOURCES.report, id)).toHaveLength(1);
        expect(resolvedFor(INTEL_NOTICE_SOURCES.report, id)).toEqual([expect.objectContaining({ scope: 'group', resolvedBy: { by: 'user', userId: LOW } })]);
    });

    it('with no review in between, nothing is closed', async () => {
        const { id } = await records.fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'Seen.', sureness: 'first_hand', suggestedLevel: 0 }, { kind: 'report' });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.report, id)).toEqual([]);
    });
});

describe('an ask for eyes is owed only by the verifiers who can read its subject', () => {
    it('a file whose only record is level 3: a level-1 verifier is never told, and holds nothing they could not settle', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { created_by_id: HIGH, classification_level: 3, review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z' })];
        const { id } = await tasks.askForEyes(ORG, actor(HIGH), { subjectId: S1, note: 'Anyone near Yela?' });
        const [n] = owed(INTEL_NOTICE_SOURCES.eyes, id);
        expect(toOf(n)).toEqual([MANAGE]);
        expect(n).toMatchObject({ signal: 'audience', signalAudience: { permission: 'intel:verify' } });
        // LOW cannot settle it (the ask names a file LOW cannot see): the reason LOW must never be owed it.
        await expect(tasks.dismissEyes(ORG, actor(LOW), { eyesId: id })).rejects.toThrow('That request is no longer available.');
    });

    it('a filer reads their own record: the verifiers who clear it, and never by a record they could not read', async () => {
        // FILER's own record is level 1 (LOW and HIGH clear it); a caveat-7 record at level 1 adds nobody (LOW lacks 7).
        h.db.tables.intel_reports = [
            record(R1, S1, { created_by_id: FILER, classification_level: 1, review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z' }),
        ];
        const { id } = await tasks.askForEyes(ORG, actor(FILER), { subjectId: S1, note: 'Seen him twice.' });
        expect(toOf(owed(INTEL_NOTICE_SOURCES.eyes, id)[0])).toEqual([LOW, HIGH, MANAGE]);
    });

    it('a verifier who filed a record on the file reads it by authorship, whatever its level', async () => {
        h.db.tables.intel_reports = [
            record(R1, S1, { created_by_id: LOW, classification_level: 3, review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z' }),
        ];
        const { id } = await tasks.askForEyes(ORG, actor(HIGH), { subjectId: S1, note: 'Where is he?' });
        expect(toOf(owed(INTEL_NOTICE_SOURCES.eyes, id)[0])).toEqual([LOW, MANAGE]);
    });

    it('an ask settled while its rows are being written is closed at once', async () => {
        h.db.tables.intel_reports = [record(R1, S1, { created_by_id: FILER, classification_level: 0, review_state: 'accepted', accepted_at: '2026-10-12T00:00:00.000Z' })];
        h.onNotify = () => {
            Object.assign(h.db.rows('intel_eyes_requests')[0], { dismissed_at: '2026-10-14T00:00:00.000Z', dismissed_by: HIGH });
        };
        const { id } = await tasks.askForEyes(ORG, actor(FILER), { subjectId: S1, note: 'Eyes?' });
        expect(resolvedFor(INTEL_NOTICE_SOURCES.eyes, id)).toEqual([expect.objectContaining({
            scope: 'group', resolvedBy: { by: 'user', userId: HIGH }, signal: 'audience', signalAudience: { permission: 'intel:verify' },
        })]);
    });
});
