import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// advisories: who may write one, at what classification, and the open rule they keep true
// =============================================================================
// Issuing sits on warrant:create and the rest on warrant:manage (the dispatcher's map), and EVERY advisory act also needs
// intel:view (the 09-19 annex) and, for an existing advisory, that the actor READS it (level and caveats, or issued it, or
// intel:manage): anyone else gets its ONE 404 and nothing is written. Level and caveats are held to the actor's own ceiling,
// warrant_limiting_markers included. `status` is half of lib/intelVocab.ts isAdvisoryOpen (and intel_index_page's is_open),
// so an open advisory is written Active and a closed one Cancelled whatever its severity, level or caveats (nothing is
// written for v15's sake; this is v16's own open rule). The Index's bulk delete refuses the WHOLE call, nothing deleted,
// when one advisory row is not the actor's to delete.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, resolves: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolves.push(input); return 0; }),
}));

const { issueAdvisory, amendAdvisory, rescindAdvisory, keepAdvisory, deleteAdvisory, addAdvisoryNote } = await import('../lib/db/intelAdvisories');
const { bulkDelete } = await import('../lib/db/intelRecords');
const { isAdvisoryOpen } = await import('../lib/intelVocab');
const { ORG, OTHER, FILER, LOW, HIGH, MANAGE, ADMIN, actor, seedWorld, subject, advisory, record } = await import('./fixtures/intelWorld');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const S1 = '00000000-0000-4000-8000-000000000101';
const A1 = '00000000-0000-4000-8000-000000000401';
const A_SECRET = '00000000-0000-4000-8000-000000000402';
const A_OTHER = '00000000-0000-4000-8000-000000000409';
const R1 = '00000000-0000-4000-8000-000000000201';

async function refused(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}
const httpOf = (e: Error) => (e as InstanceType<typeof RenderableDenial>).httpStatus;
const adv = (id: string) => h.db.rows('warrants').find((w) => w.id === id) as Record<string, unknown>;
const openOf = (id: string) => {
    const w = adv(id);
    const caveated = h.db.rows('warrant_limiting_markers').some((m) => m.warrant_id === id);
    return isAdvisoryOpen({ closedAt: w.closed_at as string | null, severity: w.severity as 'high', status: w.status as string, level: w.classification_level as number, caveated });
};

beforeEach(() => {
    h.resolves = [];
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target')],
        warrants: [
            advisory(A1, S1),
            advisory(A_SECRET, S1, { classification_level: 3, issued_by: MANAGE }),
            { ...advisory(A_OTHER, S1), organization_id: OTHER, subject_id: null },
        ],
    });
});

describe('issuing (warrant:create, plus intel:view)', () => {
    it('needs intel:view too: warrant:create alone is refused in words, nothing written', async () => {
        const err = await refused(issueAdvisory(ORG, actor(HIGH, { permissions: ['warrant:create'] }), { handle: 'Target', severity: 'high', reason: 'x' }));
        expect(httpOf(err)).toBe(403);
        expect(err.message).toMatch(/require access to Intelligence/);
        expect(h.db.writes('warrants')).toHaveLength(0);
    });

    it('a level above the issuer\'s own, or a caveat they lack, is refused; another org\'s caveat is a cross-org denial', async () => {
        expect((await refused(issueAdvisory(ORG, actor(LOW, { permissions: ['intel:view', 'warrant:create'] }), { handle: 'Target', severity: 'high', reason: 'x', level: 2 }))).message)
            .toBe('You cannot classify content above your own clearance level.');
        expect((await refused(issueAdvisory(ORG, actor(LOW, { permissions: ['intel:view', 'warrant:create'] }), { handle: 'Target', severity: 'high', reason: 'x', markerIds: [7] }))).message)
            .toBe('You cannot apply a limiting marker you do not hold.');
        const foreign = await refused(issueAdvisory(ORG, actor(HIGH), { handle: 'Target', severity: 'high', reason: 'x', markerIds: [70] }));
        // Another org's caveat is the one 404.
        expect((foreign as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.not_found.denied');
        expect(h.db.writes('warrants')).toHaveLength(0);
    });

    it('admin:access is no bypass: a level-0 admin cannot issue at level 1', async () => {
        const err = await refused(issueAdvisory(ORG, actor(ADMIN), { handle: 'Target', severity: 'high', reason: 'x', level: 1 }));
        expect(err.message).toBe('You cannot classify content above your own clearance level.');
    });

    it('writes an open advisory Active at its level and caveats (sealed until they are on), NOT NULL columns filled, no reward', async () => {
        const out = await issueAdvisory(ORG, actor(HIGH), { handle: 'Target', severity: 'extreme', reason: 'Fired on a medevac.', instruction: 'Do not engage single-ship.', level: 3, markerIds: [7] });
        const w = adv(out.id);
        expect(w).toMatchObject({ status: 'Active', action: 'Extreme Caution', uec_reward: 0, issued_by: HIGH, severity: 'extreme', classification_level: 3, subject_id: S1, target_rsi_handle: 'Target' });
        expect(openOf(out.id)).toBe(true);
        expect(h.db.rows('warrant_limiting_markers')).toEqual([{ warrant_id: out.id, marker_id: 7, organization_id: ORG }]);
        expect(h.db.writes('warrants')[0].rows?.[0].classification_level).toBe(2147483647);
        // A NOTICE is open too (the one open rule, whatever the severity).
        const notice = await issueAdvisory(ORG, actor(HIGH), { subjectId: S1, severity: 'notice', reason: 'Paid on time.' });
        expect(adv(notice.id).status).toBe('Active');
        expect(openOf(notice.id)).toBe(true);
    });

    it('refuses a severity or a review date outside the rule, in words', async () => {
        expect((await refused(issueAdvisory(ORG, actor(HIGH), { handle: 'Target', severity: 'kill', reason: 'x' }))).message).toMatch(/Extreme, High, Caution or Notice/);
        expect((await refused(issueAdvisory(ORG, actor(HIGH), { handle: 'Target', severity: 'high', reason: 'x', reviewDueAt: '2020-01-01T00:00:00Z' }))).message).toBe('A review date is in the future.');
    });
});

describe('every other act reads the advisory first: anyone who cannot is its ONE 404', () => {
    const acts = {
        amend: (a: ReturnType<typeof actor>) => amendAdvisory(ORG, a, { advisoryId: A_SECRET, severity: 'caution' }),
        rescind: (a: ReturnType<typeof actor>) => rescindAdvisory(ORG, a, { advisoryId: A_SECRET, reason: 'Stood down.' }),
        keep: (a: ReturnType<typeof actor>) => keepAdvisory(ORG, a, { advisoryId: A_SECRET }),
        delete: (a: ReturnType<typeof actor>) => deleteAdvisory(ORG, a, { advisoryId: A_SECRET }),
        note: (a: ReturnType<typeof actor>) => addAdvisoryNote(ORG, a, { advisoryId: A_SECRET, content: 'Seen again.' }),
    };
    for (const [name, run] of Object.entries(acts)) {
        it(`${name}: below its level (admin:access included) is the 404; another org's id is the same 404`, async () => {
            for (const who of [actor(LOW, { permissions: ['intel:view', 'warrant:manage'] }), actor(ADMIN)]) {
                const err = await refused(run(who));
                expect(httpOf(err)).toBe(404);
                expect(err.message).toBe('That advisory is no longer available.');
            }
            const foreign = await refused(name === 'amend' ? amendAdvisory(ORG, actor(MANAGE), { advisoryId: A_OTHER, severity: 'caution' }) : deleteAdvisory(ORG, actor(MANAGE), { advisoryId: A_OTHER }));
            expect(foreign.message).toBe('That advisory is no longer available.');
            expect(adv(A_SECRET)).toMatchObject({ severity: 'high', closed_at: null });
            expect(h.db.rows('warrants')).toHaveLength(3);
            expect(h.db.rows('warrant_notes')).toHaveLength(0);
        });
    }

    it('without intel:view the act is refused even by the advisory\'s own reader', async () => {
        const err = await refused(rescindAdvisory(ORG, actor(HIGH, { permissions: ['warrant:manage'] }), { advisoryId: A1, reason: 'x' }));
        expect(httpOf(err)).toBe(403);
        expect(adv(A1).closed_at).toBeNull();
    });

    it('an imported advisory is nobody\'s own: the member who synced the feed is held to its level like anyone else', async () => {
        const syncer = actor(LOW, { permissions: ['intel:view', 'warrant:manage'] });
        Object.assign(adv(A_SECRET), { issued_by: LOW, source_feed_id: '00000000-0000-4000-8000-000000000f01' });
        for (const act of [
            rescindAdvisory(ORG, syncer, { advisoryId: A_SECRET, reason: 'x' }),
            deleteAdvisory(ORG, syncer, { advisoryId: A_SECRET }),
            addAdvisoryNote(ORG, syncer, { advisoryId: A_SECRET, content: 'x' }),
        ]) expect(httpOf(await refused(act))).toBe(404);
        expect(adv(A_SECRET).closed_at).toBeNull();
        expect(h.db.rows('warrants')).toHaveLength(3);
        // The same member's own local advisory at that level stays theirs.
        adv(A_SECRET).source_feed_id = null;
        await rescindAdvisory(ORG, syncer, { advisoryId: A_SECRET, reason: 'Stood down.' });
        expect(adv(A_SECRET).status).toBe('Cancelled');
    });
});

describe('the open rule stays true, and the review work resolves', () => {
    it('rescind closes it Cancelled with a reason (isAdvisoryOpen false); a second rescind is a 409', async () => {
        await rescindAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'Stood down.' });
        expect(adv(A1)).toMatchObject({ status: 'Cancelled', closed_by: HIGH, closed_reason: 'Stood down.' });
        expect(openOf(A1)).toBe(false);
        expect(httpOf(await refused(rescindAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'again' })))).toBe(409);
        expect(h.resolves.some((r) => r.source === 'intel_advisory' && r.sourceId === A1)).toBe(true);
    });

    it('amend reclassifies within the actor\'s ceiling, caveats on before, off after; a closed one is refused', async () => {
        await amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, level: 2, markerIds: [7] });
        expect(adv(A1)).toMatchObject({ classification_level: 2, status: 'Active' });
        expect((await refused(amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, level: 4 }))).message).toBe('You cannot classify content above your own clearance level.');
        await rescindAdvisory(ORG, actor(HIGH), { advisoryId: A1, reason: 'x' });
        expect(httpOf(await refused(amendAdvisory(ORG, actor(HIGH), { advisoryId: A1, severity: 'caution' })))).toBe(409);
    });

    it('a partner\'s advisory is never amended or kept here, and keep resets the review', async () => {
        adv(A1).source_feed_id = '00000000-0000-4000-8000-000000000f01';
        expect((await refused(amendAdvisory(ORG, actor(MANAGE), { advisoryId: A1, severity: 'caution' }))).message).toBe("A partner's advisory changes at its source.");
        expect((await refused(keepAdvisory(ORG, actor(MANAGE), { advisoryId: A1 }))).message).toMatch(/not reviewed here/);
        adv(A1).source_feed_id = null;
        adv(A1).review_flagged_at = '2026-11-30T00:00:00.000Z';
        const out = await keepAdvisory(ORG, actor(HIGH), { advisoryId: A1 });
        expect(adv(A1).review_flagged_at).toBeNull();
        expect(Date.parse(out.reviewDueAt)).toBeGreaterThan(Date.now());
    });
});

describe('the Index\'s bulk delete: all or nothing', () => {
    beforeEach(() => { h.db.tables.intel_reports = [record(R1, S1, { review_state: 'accepted', accepted_at: '2026-10-10T00:00:00.000Z' })]; });

    it('an advisory row without warrant:manage refuses the whole call in words, nothing deleted', async () => {
        const err = await refused(bulkDelete(ORG, actor(MANAGE, { permissions: ['intel:view', 'intel:manage'] }), { reportIds: [R1], advisoryIds: [A1] }));
        expect(httpOf(err)).toBe(403);
        expect(err.message).toMatch(/Nothing was deleted/);
        expect(h.db.rows('intel_reports')).toHaveLength(1);
        expect(h.db.rows('warrants')).toHaveLength(3);
    });

    it('an advisory of another org refuses the whole call, nothing deleted', async () => {
        const err = await refused(bulkDelete(ORG, actor(MANAGE), { reportIds: [R1], advisoryIds: [A1, A_OTHER] }));
        expect(httpOf(err)).toBe(409);
        expect(h.db.rows('intel_reports')).toHaveLength(1);
        expect(h.db.rows('warrants')).toHaveLength(3);
    });

    it('a record the actor cannot read refuses the whole call (its 404), nothing deleted', async () => {
        h.db.rows('intel_reports')[0].classification_level = 4;
        // A level-3 reader who is not its filer (the dispatcher's intel:manage gate aside: this is the row's own read rule).
        const err = await refused(bulkDelete(ORG, actor(HIGH, { permissions: ['intel:view', 'warrant:manage'] }), { reportIds: [R1] }));
        expect(httpOf(err)).toBe(404);
        expect(h.db.rows('intel_reports')).toHaveLength(1);
    });

    it('with both permissions every row goes, and the review work on the advisories resolves', async () => {
        const out = await bulkDelete(ORG, actor(MANAGE), { reportIds: [R1], advisoryIds: [A1, A_SECRET] });
        expect(out).toEqual({ reports: 1, advisories: 2 });
        expect(h.db.rows('warrants').map((w) => w.id)).toEqual([A_OTHER]);
        expect(h.resolves.filter((r) => r.source === 'intel_advisory').map((r) => r.sourceId).sort()).toEqual([A1, A_SECRET].sort());
    });

    // The count is the advisories deleted, not those read; one another delete took between the read and the delete is
    // neither counted nor resolved here.
    it('answers the advisories it deleted, not the ones it read', async () => {
        h.db.beforeWrite.push({ table: 'warrants', verb: 'delete', run: () => { h.db.tables.warrants = h.db.tables.warrants.filter((w) => w.id !== A_SECRET); } });
        const out = await bulkDelete(ORG, actor(MANAGE), { advisoryIds: [A1, A_SECRET] });
        expect(out).toEqual({ reports: 0, advisories: 1 });
        expect(h.resolves.filter((r) => r.source === 'intel_advisory').map((r) => r.sourceId)).toEqual([A1]);
    });
});

describe('an advisory about you is someone else\'s to change (lib/ownRecord.ts)', () => {
    const OWN = 'Someone else must change an advisory about you.';
    const S_ORG = '00000000-0000-4000-8000-000000000102';
    const A_ORG = '00000000-0000-4000-8000-000000000403';
    const me = (over = {}) => actor(MANAGE, over);
    const handled = (handle: string | null) => { (h.db.rows('users').find((u) => u.id === MANAGE) as Record<string, unknown>).rsi_handle = handle; };
    beforeEach(() => {
        h.db.rows('intel_subjects').push({ ...subject(S_ORG, 'Target'), kind: 'org' } as never);
        h.db.rows('warrants').push({ ...advisory(A_ORG, S_ORG), target_rsi_handle: 'Target' } as never);
        Object.assign(adv(A1), { target_rsi_handle: 'Target' });
        handled(' tarGET ');
    });
    const acts = (a: ReturnType<typeof actor>, id: string) => ({
        amend: () => amendAdvisory(ORG, a, { advisoryId: id, severity: 'caution' }),
        rescind: () => rescindAdvisory(ORG, a, { advisoryId: id, reason: 'Stood down.' }),
        delete: () => deleteAdvisory(ORG, a, { advisoryId: id }),
        'bulk delete': () => bulkDelete(ORG, a, { advisoryIds: [id] }),
    });

    it.each(['amend', 'rescind', 'delete', 'bulk delete'] as const)('%s: 403 in words, nothing written; Keep and a note stay theirs', async (name) => {
        const err = await refused(acts(me(), A1)[name]());
        expect([httpOf(err), err.message]).toEqual([403, OWN]);
        expect(adv(A1)).toMatchObject({ severity: 'high', closed_at: null });
        await keepAdvisory(ORG, me(), { advisoryId: A1 });
        await addAdvisoryNote(ORG, me(), { advisoryId: A1, content: 'Noted.' });
    });

    it('a mixed bulk delete is refused whole', async () => {
        const err = await refused(bulkDelete(ORG, me(), { advisoryIds: [A1, A_ORG] }));
        expect(err.message).toBe(OWN);
        expect(h.db.rows('warrants')).toHaveLength(4);
    });

    it.each(['amend', 'rescind', 'delete', 'bulk delete'] as const)('%s: an admin may, and so may anyone the advisory does not name', async (name) => {
        await acts(me({ permissions: [...(me().permissions as string[]), 'admin:config:roles'] }), A1)[name]();
        handled('Somebody');
        await acts(me(), A_ORG)[name]();
    });

    it('an org with the same letters is not the member', async () => {
        await acts(me(), A_ORG).rescind();
        expect(adv(A_ORG).closed_at).not.toBeNull();
    });

    it('one they cannot read stays the ONE 404 (the rule says nothing about it)', async () => {
        (h.db.rows('users').find((u) => u.id === LOW) as Record<string, unknown>).rsi_handle = 'Target';
        const err = await refused(rescindAdvisory(ORG, actor(LOW, { permissions: ['intel:view', 'warrant:manage'] }), { advisoryId: A_SECRET, reason: 'x' }));
        expect([httpOf(err), err.message]).toEqual([404, 'That advisory is no longer available.']);
    });
});
