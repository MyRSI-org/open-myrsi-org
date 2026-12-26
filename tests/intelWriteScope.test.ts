import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// The org, the member, the caveats, the hidden items
// =============================================================================
//   - another org's subject, task or bulletin is its kind's ONE 404 at every write that names one, and nothing is written
//     (the fixture's foreign rows are ones the actor WOULD read in their own org, so only the org filter refuses them);
//   - an item under several caveats needs every one of them (readerClears), at review, preview and watch;
//   - the watchlist is the member's own: one member's unwatch leaves everyone else's;
//   - a decision record is the request board's alone, and a blocked partner's record or advisory is hidden from
//     everyone, intel:manage included, the bulk delete's advisory leg too.
//   - the bounds a refusal sits on: a bulletin of 1 minute is a bulletin; an acceptance one level above the officer is not;
//   - a caveated bulletin is never shared with allies (their copy would carry no caveat).

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: vi.fn(async () => ({ ids: [], saturated: false })) }));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));

const records = await import('../lib/db/intelRecords');
const tasks = await import('../lib/db/intelTasks');
const bulletins = await import('../lib/db/intelBulletins');
const advisories = await import('../lib/db/intelAdvisories');
const sources = await import('../lib/db/intelSources');
const { shareBulletinWithAllies } = await import('../lib/db/intel');
const { readerClears } = await import('../lib/intelAccess');
const { ORG, OTHER, FILER, LOW, HIGH, MANAGE, actor, seedWorld, subject, record, advisory } = await import('./fixtures/intelWorld');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const S1 = '00000000-0000-4000-8000-000000000101';
const S2 = '00000000-0000-4000-8000-000000000102';
const S_OTHER = '00000000-0000-4000-8000-000000000109';
const R1 = '00000000-0000-4000-8000-000000000201';
const R2 = '00000000-0000-4000-8000-000000000202';
const R_OTHER = '00000000-0000-4000-8000-000000000209';
const T_OTHER = '00000000-0000-4000-8000-000000000301';
const T_OTHER_CLOSED = '00000000-0000-4000-8000-000000000302';
const E1 = '00000000-0000-4000-8000-000000000311';
const B_OTHER = '00000000-0000-4000-8000-000000000501';
const B_OTHER_ENDED = '00000000-0000-4000-8000-000000000502';
const B_CAVEATED = '00000000-0000-4000-8000-000000000503';
const FEED = '00000000-0000-4000-8000-000000000f01';
const ALLY = '00000000-0000-4000-8000-0000000000a1';

async function refused(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}
const httpOf = (e: Error) => (e as InstanceType<typeof RenderableDenial>).httpStatus;
const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const bulletinRow = (id: string, org: string, over: Record<string, unknown> = {}) => ({
    id, organization_id: org, title: 'Pirates', body: 'At Yela.', threat_level: 'hostile', location: null, created_by_id: null,
    classification_level: 0, expires_at: later(3_600_000), duration_minutes: 60, filed_at: null, renewals: 0, renewals_unsighted: 0,
    subject_id: null, source_organization_id: null, shared_with_allies: false, ...over,
});

beforeEach(() => {
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target'), subject(S2, 'Sealed'), { ...subject(S_OTHER, 'Elsewhere'), organization_id: OTHER }],
        intel_reports: [
            record(R1, S1),
            // OTHER's subject has a level-0 record in OTHER: an actor of ours WOULD read it, were the org not checked.
            { ...record(R_OTHER, S_OTHER), organization_id: OTHER, created_by_id: null },
        ],
        intel_collection_tasks: [
            { id: T_OTHER, organization_id: OTHER, question: 'Where?', classification_level: 0, closed_at: null, closed_reason: null, posted_by: null, priority: 'standing', window_ends_at: null, subject_id: null },
            { id: T_OTHER_CLOSED, organization_id: OTHER, question: 'When?', classification_level: 0, closed_at: '2026-10-01T00:00:00.000Z', closed_reason: 'withdrawn', posted_by: null, priority: 'standing', window_ends_at: null, subject_id: null },
        ],
        intel_eyes_requests: [{ id: E1, organization_id: ORG, subject_id: S1, asked_by: FILER, note: 'Eyes?', answered_at: null, dismissed_at: null }],
        intel_bulletins: [
            bulletinRow(B_OTHER, OTHER),
            bulletinRow(B_OTHER_ENDED, OTHER, { filed_at: '2026-10-01T00:00:00.000Z', expires_at: '2026-10-01T00:00:00.000Z' }),
        ],
    });
});

describe('another org\'s subject is the file\'s ONE 404 at every write that names one, nothing written', () => {
    const acts: Array<[string, () => Promise<unknown>, string]> = [
        ['file', () => records.fileRecord(ORG, actor(FILER), { subjectId: S_OTHER, what: 'Seen.', sureness: 'first_hand' }, { kind: 'report' }), 'intel_reports'],
        ['watch', () => tasks.watchSubject(ORG, actor(FILER), { subjectId: S_OTHER }), 'intel_watch'],
        ['ask for eyes', () => tasks.askForEyes(ORG, actor(FILER), { subjectId: S_OTHER, note: 'Eyes?' }), 'intel_eyes_requests'],
        ['override', () => records.overrideStanding(ORG, actor(MANAGE), { subjectId: S_OTHER, word: 'watch', reason: 'x' }), 'intel_subjects'],
        ['issue an advisory', () => advisories.issueAdvisory(ORG, actor(MANAGE), { subjectId: S_OTHER, severity: 'high', reason: 'x' }), 'warrants'],
        ['raise a bulletin', () => bulletins.raiseBulletin(ORG, actor(FILER), { title: 'x', body: 'y', severity: 'watch', durationMinutes: 60, subjectId: S_OTHER }), 'intel_bulletins'],
    ];
    for (const [what, run, table] of acts) {
        it(what, async () => {
            const err = await refused(run());
            expect(httpOf(err)).toBe(404);
            expect(err.message).toBe('That file is no longer available.');
            expect(h.db.writes(table)).toEqual([]);
            expect(h.db.writes()).toEqual([]);
        });
    }
});

describe('another org\'s task or bulletin is its ONE 404, nothing written', () => {
    it('a task: take, close, reopen, and an ask for eyes answered with it', async () => {
        for (const run of [
            () => tasks.takeTask(ORG, actor(FILER), { taskId: T_OTHER }),
            () => tasks.closeTask(ORG, actor(MANAGE), { taskId: T_OTHER }),
            () => tasks.reopenTask(ORG, actor(MANAGE), { taskId: T_OTHER_CLOSED }),
            () => tasks.answerEyes(ORG, actor(LOW), { eyesId: E1, taskId: T_OTHER }),
        ]) {
            const err = await refused(run());
            expect(httpOf(err)).toBe(404);
            expect(err.message).toBe('That task is no longer available.');
        }
        expect(h.db.writes()).toEqual([]);
    });

    it('a bulletin: renew, end, seen (running or ended: no state oracle) and delete, even to intel:manage', async () => {
        for (const run of [
            () => bulletins.renewBulletin(ORG, actor(MANAGE), { bulletinId: B_OTHER, durationMinutes: 60 }),
            () => bulletins.endBulletin(ORG, actor(MANAGE), { bulletinId: B_OTHER }),
            () => bulletins.bulletinSeen(ORG, actor(MANAGE), { bulletinId: B_OTHER }),
            () => bulletins.bulletinSeen(ORG, actor(MANAGE), { bulletinId: B_OTHER_ENDED }),
            () => bulletins.deleteBulletin(ORG, actor(MANAGE), { bulletinId: B_OTHER }),
        ]) {
            const err = await refused(run());
            expect(httpOf(err)).toBe(404);
            expect(err.message).toBe('That bulletin is no longer available.');
        }
        expect(h.db.writes()).toEqual([]);
    });
});

describe('every caveat, not any one of them', () => {
    it('readerClears: an item under two caveats needs both', () => {
        const item = { level: 0, markers: [7, 8] };
        expect(readerClears({ id: 1, permissions: [], clearanceLevel: { level: 5 }, limitingMarkers: [{ id: 7 }] }, item)).toBe(false);
        expect(readerClears({ id: 1, permissions: [], clearanceLevel: { level: 5 }, limitingMarkers: [{ id: 8 }] }, item)).toBe(false);
        expect(readerClears({ id: 1, permissions: [], clearanceLevel: { level: 5 }, limitingMarkers: [{ id: 7 }, { id: 8 }] }, item)).toBe(true);
    });

    it('HIGH holds caveat 7 alone: a report under 7 and 8 is the ONE 404 at accept, preview and watch', async () => {
        h.db.rows('intel_reports').push(record(R2, S2, { created_by_id: MANAGE, classification_level: 0 }));
        h.db.rows('intel_report_limiting_markers').push({ report_id: R2, marker_id: 7 }, { report_id: R2, marker_id: 8 });
        expect(httpOf(await refused(records.acceptReport(ORG, actor(HIGH), { reportId: R2 })))).toBe(404);
        expect(httpOf(await refused(records.previewAccept(ORG, actor(HIGH), { reportId: R2 })))).toBe(404);
        expect((await refused(tasks.watchSubject(ORG, actor(HIGH), { subjectId: S2 }))).message).toBe('That file is no longer available.');
        expect(h.db.writes()).toEqual([]);
    });
});

describe('the watchlist is the member\'s own', () => {
    it('one member\'s unwatch leaves every other member\'s watch on the subject', async () => {
        await tasks.watchSubject(ORG, actor(FILER), { subjectId: S1 });
        await tasks.watchSubject(ORG, actor(HIGH), { subjectId: S1 });
        await tasks.unwatchSubject(ORG, actor(FILER), { subjectId: S1 });
        expect(h.db.rows('intel_watch')).toEqual([expect.objectContaining({ subject_id: S1, user_id: HIGH })]);
    });
});

describe('hidden items stay hidden to the writers', () => {
    it('a decision record is the request board\'s: a verifier off the board is refused it as the ONE 404', async () => {
        h.db.rows('intel_reports').push(record(R2, S1, { record_kind: 'decision', created_by_id: null }));
        for (const run of [
            () => records.rejectReport(ORG, actor(LOW), { reportId: R2, reason: 'No.' }),
            () => records.askReport(ORG, actor(LOW), { reportId: R2, question: 'Why?' }),
        ]) expect(httpOf(await refused(run()))).toBe(404);
        expect(h.db.rows('intel_reports').find((r) => r.id === R2)).toMatchObject({ review_state: 'unverified' });
        expect(h.db.writes()).toEqual([]);
    });

    describe('a blocked partner\'s items, hidden from everyone (intel:manage included)', () => {
        const A_BLOCKED = '00000000-0000-4000-8000-000000000409';
        beforeEach(() => {
            h.db.tables.trusted_intel_feeds = [{ id: FEED, organization_id: ORG, partner_organization_id: null }];
            h.db.tables.intel_source_tiers = [{ id: 't1', organization_id: ORG, partner_organization_id: null, feed_id: FEED, tier: 'blocked' }];
            h.db.rows('intel_reports').push(record(R2, S1, { origin: 'ext', source_feed_id: FEED, created_by_id: null, review_state: 'accepted' }));
            h.db.tables.warrants = [advisory(A_BLOCKED, S1, { source_feed_id: FEED, issued_by: MANAGE })];
        });

        it('its record: the delete is the ONE 404, the record stays', async () => {
            expect(httpOf(await refused(records.deleteReport(ORG, actor(MANAGE), R2)))).toBe(404);
            expect(h.db.rows('intel_reports').some((r) => r.id === R2)).toBe(true);
        });

        it('its advisory: the delete is the ONE 404, and the bulk delete refuses the whole call', async () => {
            expect(httpOf(await refused(advisories.deleteAdvisory(ORG, actor(MANAGE), { advisoryId: A_BLOCKED })))).toBe(404);
            const err = await refused(records.bulkDelete(ORG, actor(MANAGE), { reportIds: [R1], advisoryIds: [A_BLOCKED] }));
            expect(httpOf(err)).toBe(409);
            expect(err.message).toBe('One of those advisories is no longer available. Nothing was deleted.');
            expect(h.db.rows('warrants')).toHaveLength(1);
            expect(h.db.rows('intel_reports').some((r) => r.id === R1)).toBe(true);
        });
    });

    it('the bulk delete\'s advisory leg needs intel:view, as every advisory act does; nothing is deleted', async () => {
        const A2 = '00000000-0000-4000-8000-000000000402';
        h.db.tables.warrants = [advisory(A2, S1)];
        const err = await refused(records.bulkDelete(ORG, actor(MANAGE, { permissions: ['warrant:manage'] }), { advisoryIds: [A2] }));
        expect(httpOf(err)).toBe(403);
        expect(h.db.rows('warrants')).toHaveLength(1);
        expect(h.db.rows('intel_reports').some((r) => r.id === R1)).toBe(true);
    });

    // intel:manage satisfies intel:verify and, pre-expanded, intel:view, so a Manage holder without intel:view ticked
    // reads the advisory and the bulk delete takes both legs.
    it('intel:manage reads Intelligence through the ladder: with warrant:manage its bulk delete takes both legs', async () => {
        const A2 = '00000000-0000-4000-8000-000000000402';
        h.db.tables.warrants = [advisory(A2, S1)];
        await records.bulkDelete(ORG, actor(MANAGE, { permissions: ['intel:manage', 'warrant:manage'] }), { reportIds: [R1], advisoryIds: [A2] });
        expect(h.db.rows('warrants').some((w) => w.id === A2)).toBe(false);
        expect(h.db.rows('intel_reports').some((r) => r.id === R1)).toBe(false);
    });
});

describe('the bounds a refusal sits on', () => {
    it('a bulletin of one minute is a bulletin', async () => {
        const { id, expiresAt } = await bulletins.raiseBulletin(ORG, actor(FILER), { title: 'Quick', body: 'Now.', severity: 'watch', durationMinutes: 1 });
        expect(h.db.rows('intel_bulletins').find((b) => b.id === id)).toMatchObject({ duration_minutes: 1 });
        expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(60_000);
    });

    it('an acceptance one level above the officer is refused (level 1 accepting at 2), with nothing written', async () => {
        const err = await refused(records.acceptReport(ORG, actor(LOW), { reportId: R1, level: 2 }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.message).toBe('You cannot classify content above your own clearance level.');
        expect(h.db.rows('intel_reports').find((r) => r.id === R1)).toMatchObject({ review_state: 'unverified', classification_level: 0 });
    });
});

describe('a caveated bulletin is never shared with allies', () => {
    it('the writer refuses the share in words, before anything is written', async () => {
        const err = await refused(bulletins.raiseBulletin(ORG, actor(HIGH), { title: 'x', body: 'y', severity: 'hostile', durationMinutes: 60, markerIds: [7], sharedWithAllies: true }));
        expect(httpOf(err)).toBe(400);
        expect(err.message).toBe('A bulletin under caveats cannot be shared with allies.');
        expect(h.db.writes()).toEqual([]);
    });

    it('the share itself copies no caveated bulletin, even one whose caveat is not sync-restricted', async () => {
        h.db.rows('intel_bulletins').push(bulletinRow(B_CAVEATED, ORG, { created_by_id: HIGH, shared_with_allies: true }));
        h.db.tables.intel_bulletin_limiting_markers = [{ bulletin_id: B_CAVEATED, marker_id: 7 }];
        h.db.tables.org_alliances = [{ id: 'al-1', org_a_id: ORG, org_b_id: ALLY, status: 'Active', type: 'Alliance' }];
        await shareBulletinWithAllies(B_CAVEATED, ORG);
        expect(h.db.rows('intel_bulletins').filter((b) => b.organization_id === ALLY)).toEqual([]);
    });

    it('an uncaveated one still reaches the ally (the share works)', async () => {
        h.db.rows('intel_bulletins').push(bulletinRow(B_CAVEATED, ORG, { created_by_id: HIGH, shared_with_allies: true }));
        h.db.tables.org_alliances = [{ id: 'al-1', org_a_id: ORG, org_b_id: ALLY, status: 'Active', type: 'Alliance' }];
        // A copy goes only under our live agreement sending bulletins (tests/bulletinAllyScope).
        h.db.tables.alliance_sharing = [{
            organization_id: ORG, alliance_id: 'al-1', partner_org_id: ALLY, state: 'live', send_advisories: true, send_reports: true,
            send_bulletins: true, send_places: true, report_words: ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'], ceiling: 5,
        }];
        await shareBulletinWithAllies(B_CAVEATED, ORG);
        expect(h.db.rows('intel_bulletins').filter((b) => b.organization_id === ALLY)).toHaveLength(1);
    });
});

describe('partner feeds: the writers say what happened', () => {
    beforeEach(() => {
        h.db.tables.trusted_intel_feeds = [
            { id: FEED, organization_id: ORG, partner_organization_id: null, sync_reports: true, api_key: 'enc:ours' },
            { id: '00000000-0000-4000-8000-000000000f09', organization_id: OTHER, partner_organization_id: null, sync_reports: true, api_key: 'enc:theirs' },
        ];
    });

    it('a feed the database keeps (its intel on file) is deleted at any time: retired, its key blanked, nothing else touched', async () => {
        h.db.failNext.push({ table: 'trusted_intel_feeds', verb: 'delete', error: { code: '23503', message: 'violates foreign key constraint' } });
        await expect(sources.deleteFeed(ORG, FEED)).resolves.toEqual({ id: FEED });
        expect(h.db.rows('trusted_intel_feeds').find((f) => f.id === FEED)).toMatchObject({ api_key: '', sync_reports: true });
        expect(h.db.rows('trusted_intel_feeds').find((f) => f.organization_id === OTHER)).toMatchObject({ api_key: 'enc:theirs' });
    });

    // deleted, a feed's tier cascades and its bulletins lose their feed id, so a Block stopped hiding them from everyone.
    it('a feed its own Block hides is retired, never deleted: the row and its Block stay', async () => {
        h.db.tables.intel_source_tiers = [{ id: 1, organization_id: ORG, feed_id: FEED, partner_organization_id: null, tier: 'blocked' }];
        await expect(sources.deleteFeed(ORG, FEED)).resolves.toEqual({ id: FEED });
        expect(h.db.rows('trusted_intel_feeds').find((f) => f.id === FEED)).toMatchObject({ api_key: '' });
        expect(h.db.rows('intel_source_tiers')).toHaveLength(1);
    });

    it('a feed whose partner org is blocked is retired too (the Block reaches its imports through the feed row)', async () => {
        h.db.rows('trusted_intel_feeds').find((f) => f.id === FEED)!.partner_organization_id = ALLY;
        h.db.tables.intel_source_tiers = [{ id: 1, organization_id: ORG, feed_id: null, partner_organization_id: ALLY, tier: 'blocked' }];
        await sources.deleteFeed(ORG, FEED);
        expect(h.db.rows('trusted_intel_feeds').find((f) => f.id === FEED)).toMatchObject({ api_key: '' });
    });

    it("a tier that is not a Block, or another org's Block, deletes the feed as before; a Block read that fails deletes nothing", async () => {
        h.db.tables.intel_source_tiers = [
            { id: 1, organization_id: ORG, feed_id: FEED, partner_organization_id: null, tier: 'review' },
            { id: 2, organization_id: OTHER, feed_id: FEED, partner_organization_id: null, tier: 'blocked' },
        ];
        h.db.failNext.push({ table: 'intel_source_tiers', verb: 'select', error: { code: '57014', message: 'canceling statement' } });
        await expect(sources.deleteFeed(ORG, FEED)).rejects.toThrow('The feed was not deleted. Try again.');
        expect(h.db.rows('trusted_intel_feeds').find((f) => f.id === FEED)).toMatchObject({ api_key: 'enc:ours' });
        await sources.deleteFeed(ORG, FEED);
        expect(h.db.rows('trusted_intel_feeds').some((f) => f.id === FEED)).toBe(false);
    });

    it('a retired feed is gone: the ONE 404 at update (never re-keyed back to life), and a second delete answers as the first', async () => {
        h.db.rows('trusted_intel_feeds').find((f) => f.id === FEED)!.api_key = '';
        expect(httpOf(await refused(sources.updateFeed(ORG, FEED, { syncReports: false })))).toBe(404);
        expect(httpOf(await refused(sources.updateFeed(ORG, FEED, { apiKey: 'sk_back_again' })))).toBe(404);
        expect(h.db.rows('trusted_intel_feeds').find((f) => f.id === FEED)).toMatchObject({ api_key: '', sync_reports: true });
        h.db.failNext.push({ table: 'trusted_intel_feeds', verb: 'delete', error: { code: '23503', message: 'violates foreign key constraint' } });
        await expect(sources.deleteFeed(ORG, FEED)).resolves.toEqual({ id: FEED });
    });

    it('another org\'s feed is never retired: the ONE 404, its key kept', async () => {
        const theirs = '00000000-0000-4000-8000-000000000f09';
        h.db.failNext.push({ table: 'trusted_intel_feeds', verb: 'delete', error: { code: '23503', message: 'violates foreign key constraint' } });
        expect(httpOf(await refused(sources.deleteFeed(ORG, theirs)))).toBe(404);
        expect(h.db.rows('trusted_intel_feeds').find((f) => f.id === theirs)).toMatchObject({ api_key: 'enc:theirs' });
    });

    it('another org\'s feed is the source\'s ONE 404 at update and delete; nothing changes', async () => {
        const theirs = '00000000-0000-4000-8000-000000000f09';
        expect(httpOf(await refused(sources.deleteFeed(ORG, theirs)))).toBe(404);
        expect(httpOf(await refused(sources.updateFeed(ORG, theirs, { syncReports: false })))).toBe(404);
        expect(h.db.rows('trusted_intel_feeds').find((f) => f.id === theirs)).toMatchObject({ sync_reports: true });
    });

    it('our feed updates and deletes; a switch that is not on or off is refused', async () => {
        expect(httpOf(await refused(sources.updateFeed(ORG, FEED, { syncReports: 'yes' })))).toBe(400);
        await sources.updateFeed(ORG, FEED, { syncReports: false });
        expect(h.db.rows('trusted_intel_feeds').find((f) => f.id === FEED)).toMatchObject({ sync_reports: false });
        await sources.deleteFeed(ORG, FEED);
        expect(h.db.rows('trusted_intel_feeds').some((f) => f.id === FEED)).toBe(false);
    });

    it("a partner key is replaced write-only: stored encrypted, never as sent; a blank or spaced key is refused", async () => {
        for (const bad of ['', '   ', 'has space', 7, 'x'.repeat(513)]) {
            expect(httpOf(await refused(sources.updateFeed(ORG, FEED, { apiKey: bad }))), String(bad)).toBe(400);
        }
        await sources.updateFeed(ORG, FEED, { apiKey: '  pk_live_partner_key  ' });
        const stored = String(h.db.rows('trusted_intel_feeds').find((f) => f.id === FEED)?.api_key);
        expect(stored.startsWith('enc:')).toBe(true);
        expect(stored).not.toContain('pk_live_partner_key');
        const { decryptSecret } = await import('../lib/crypto');
        expect(decryptSecret(stored)).toBe('pk_live_partner_key');
    });
});
