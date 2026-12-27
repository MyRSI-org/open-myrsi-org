import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// =============================================================================
// - The window: a v16 bulletin is 1 to 10080 minutes; 0 (the legacy indefinite), a missing window and anything over
//   seven days are refused in words before anything is written.
// - The severity: hostile / caution / watch, anything else refused in words; a v15 row's None.Critical reads through
//   ONE mapping (lib/intelVocab.ts bulletinSeverityOf).
// - Renew stamps last_renewed_at / _by and counts the renewal; two renewals with no sighting leave only intel:verify able
//   to renew; "Seen it" and a new filing on the subject start the count again. End files it now.
// - Delete is intel:manage's alone; the author ENDS theirs (the dispatcher's author bypass is gone).
// - A bulletin about a subject writes its dossier record when RAISED (weightless), and renew and end move its end.
// - An unrestricted bulletin's bell, push and Discord carry its own title and opening text; a classified or caveated one
//   stays generic. Every notice signals intel:view's whole audience, the author left off the rows.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb, notices: [] as Array<Record<string, unknown>>, embeds: [] as Array<Record<string, unknown>>, silent: false, release: (): void => undefined }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async () => 0),
}));
// The holders the notice audience walks (lib/db/permissionHolders.ts): every member of the world reads Intelligence, and
// MANAGE alone holds intel:manage. Their clearance and caveats are the world's own rows (security_clearances, users,
// user_limiting_markers), read by the real clearedReadersOf.
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async (_org: string, permission: string) => (
        permission === 'intel:manage' ? { ids: [14], saturated: false } : { ids: [11, 12, 13, 14, 15], saturated: false })),
}));
vi.mock('../lib/discord', () => ({
    sendDiscordChannelMessage: vi.fn(async (_channel: string, msg: { embeds: Array<Record<string, unknown>> }) => { h.embeds.push(...msg.embeds); if (h.silent) await new Promise<void>((resolve) => { h.release = resolve; }); }),
}));

const { raiseBulletin, renewBulletin, endBulletin, deleteBulletin, bulletinSeen } = await import('../lib/db/intelBulletins');
const { fileRecord } = await import('../lib/db/intelRecords');
const { postsSettled } = await import('../lib/startedPosts');
const { bulletinSeverityOf, BULLETIN_WINDOW_REFUSED, BULLETIN_SEVERITY_REFUSED } = await import('../lib/intelVocab');
const { ORG, FILER, LOW, HIGH, MANAGE, actor, seedWorld, subject } = await import('./fixtures/intelWorld');
const { RenderableDenial } = await import('../lib/errors');

const S1 = '00000000-0000-4000-8000-000000000101';

async function refused(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}
/** The Discord post is started and not waited for: let it land, and hold that it was the one. */
const landed = (posts: number) => vi.waitFor(() => { expect(h.embeds).toHaveLength(posts); });
const httpOf = (e: Error) => (e as InstanceType<typeof RenderableDenial>).httpStatus;
const bulletin = (id: string) => h.db.rows('intel_bulletins').find((b) => b.id === id) as Record<string, unknown>;
const base = { title: 'Pirates at Yela', body: 'Three Cutlasses camping the belt.', severity: 'hostile', durationMinutes: 60 };

beforeEach(() => {
    h.notices = [];
    h.embeds = [];
    h.silent = false;
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target')],
        settings: [{ organization_id: ORG, key: 'discordConfig', value: { intelChannelId: 'chan-1' } }],
    });
});

describe('the window and the words, refused before anything is written', () => {
    for (const [what, durationMinutes] of [['0 (the legacy indefinite)', 0], ['missing', undefined], ['over seven days', 10081], ['a fraction', 2.5], ['negative', -5]] as const) {
        it(`a window ${what} is refused in words`, async () => {
            const err = await refused(raiseBulletin(ORG, actor(FILER), { ...base, durationMinutes }));
            expect(httpOf(err)).toBe(400);
            expect(err.message).toBe(BULLETIN_WINDOW_REFUSED);
            expect(h.db.rows('intel_bulletins')).toHaveLength(0);
        });
    }

    it('every v15 window and the pass\'s longer ones are taken (15m to 7d)', async () => {
        for (const minutes of [15, 30, 60, 120, 240, 360, 720, 1440, 4320, 10080]) {
            await raiseBulletin(ORG, actor(FILER), { ...base, durationMinutes: minutes });
        }
        expect(h.db.rows('intel_bulletins').map((b) => b.duration_minutes)).toEqual([15, 30, 60, 120, 240, 360, 720, 1440, 4320, 10080]);
    });

    it('a severity outside hostile / caution / watch is refused (a v15 word included); the three are written as they are', async () => {
        for (const severity of ['Critical', 'advisory', '', undefined]) {
            expect((await refused(raiseBulletin(ORG, actor(FILER), { ...base, severity }))).message).toBe(BULLETIN_SEVERITY_REFUSED);
        }
        for (const severity of ['hostile', 'caution', 'watch']) await raiseBulletin(ORG, actor(FILER), { ...base, severity });
        expect(h.db.rows('intel_bulletins').map((b) => b.threat_level)).toEqual(['hostile', 'caution', 'watch']);
    });

    it('a v15 row reads through the one mapping: Critical and High hostile, Medium caution, Low and None watch', () => {
        expect(['Critical', 'High', 'Medium', 'Low', 'None', 'critical', 'hostile', 'watch', 'nonsense', null].map(bulletinSeverityOf))
            .toEqual(['hostile', 'hostile', 'caution', 'watch', 'watch', 'hostile', 'hostile', 'watch', 'watch', 'watch']);
    });

    it('a level above the author\'s own is refused', async () => {
        expect((await refused(raiseBulletin(ORG, actor(FILER), { ...base, classificationLevel: 2 }))).message).toBe('You cannot classify content above your own clearance level.');
    });
});

describe('The bell, push and Discord', () => {
    it('an unrestricted bulletin carries its own title and opening text; the author is left off; the whole intel:view audience is signalled', async () => {
        await raiseBulletin(ORG, actor(FILER), base);
        await landed(1);
        const n = h.notices[0];
        expect(n).toMatchObject({ to: { permission: 'intel:view' }, signal: 'audience', signalAudience: { permission: 'intel:view' }, excludeUserIds: [FILER], category: 'org_business', kind: 'fyi' });
        expect(n.title).toBe('Bulletin: Pirates at Yela');
        expect(n.body).toContain('Three Cutlasses');
        expect(h.embeds[0].title).toContain('Pirates at Yela');
        expect(String(h.embeds[0].description)).toContain('Three Cutlasses');
    });

    for (const [what, extra] of [['classified', { classificationLevel: 3 }], ['caveated', { markerIds: [7] }]] as const) {
        it(`a ${what} bulletin is generic on the bell, push and Discord, and told ONLY to the members who clear it`, async () => {
            await raiseBulletin(ORG, actor(HIGH), { ...base, title: 'SECRET-TITLE', body: 'SECRET-BODY', ...extra });
            await landed(1);
            const n = h.notices[0];
            expect(n.title).toBe('New classified bulletin');
            expect(JSON.stringify(n)).not.toMatch(/SECRET-(TITLE|BODY)/);
            expect(JSON.stringify(h.embeds)).not.toMatch(/SECRET-(TITLE|BODY)/);
            // HIGH (level 3, holds 7) and MANAGE (the bypass) clear it; FILER and LOW (level 1) and ADMIN (level 0, no
            // bypass) are never told it exists. The signal still names the whole intel:view audience.
            expect([...(n.to as { users: number[] }).users].sort()).toEqual([HIGH, MANAGE].sort());
            expect(n).toMatchObject({ signal: 'audience', signalAudience: { permission: 'intel:view' }, excludeUserIds: [HIGH] });
        });
    }

    it('the post is not waited for: the bulletin answers while Discord has not', async () => {
        h.silent = true;
        await expect(raiseBulletin(ORG, actor(FILER), base)).resolves.toMatchObject({ id: expect.any(String) });
        await landed(1);
        // A process told to stop now waits for the post (server.ts gracefulShutdown).
        let settled = false;
        const wait = postsSettled(60_000).then(() => { settled = true; });
        await new Promise((r) => { setImmediate(r); });
        expect(settled).toBe(false);
        h.release();
        await wait;
    });

    it('a classified bulletin that only its author clears tells nobody (no row, no push)', async () => {
        await raiseBulletin(ORG, actor(MANAGE), { ...base, classificationLevel: 5 });
        // MANAGE is the only member who clears level 5 (the bypass), and the author is never told of their own bulletin.
        expect(h.notices).toEqual([]);
    });

    it('a level-2 bulletin under caveat 7 reaches no member who lacks caveat 7, whatever their level', async () => {
        await raiseBulletin(ORG, actor(MANAGE), { ...base, classificationLevel: 2, markerIds: [7] });
        expect((h.notices[0].to as { users: number[] }).users).toEqual([MANAGE, HIGH]);
    });
});

describe('renew, end, seen, delete', () => {
    let id = '';
    beforeEach(async () => { id = (await raiseBulletin(ORG, actor(FILER), { ...base, handle: 'Target' })).id; h.notices = []; });

    it('raising it about a subject writes its dossier record (weightless, accepted, never in the queue), and renew and end move its end', async () => {
        const rec = () => h.db.rows('intel_reports').find((r) => r.bulletin_id === id) as Record<string, unknown>;
        expect(rec()).toMatchObject({ record_kind: 'bulletin', weightless: true, review_state: 'accepted', subject_id: S1, ends_at: bulletin(id).expires_at });
        await renewBulletin(ORG, actor(FILER), { bulletinId: id, durationMinutes: 240 });
        expect(rec().ends_at).toBe(bulletin(id).expires_at);
        await endBulletin(ORG, actor(FILER), { bulletinId: id });
        expect(rec().ends_at).toBe(bulletin(id).filed_at);
    });

    it('a renewal stamps last_renewed_at and _by and counts itself; it is told again (renewed)', async () => {
        await renewBulletin(ORG, actor(FILER), { bulletinId: id, durationMinutes: 120 });
        expect(bulletin(id)).toMatchObject({ renewals: 1, renewals_unsighted: 1, last_renewed_by: FILER, duration_minutes: 120 });
        expect(bulletin(id).last_renewed_at).toEqual(expect.any(String));
        expect(h.notices[0].title).toBe('Bulletin renewed: Pirates at Yela');
        expect((await refused(renewBulletin(ORG, actor(FILER), { bulletinId: id, durationMinutes: 0 }))).message).toBe(BULLETIN_WINDOW_REFUSED);
    });

    it('someone else\'s bulletin: renew and end are the author\'s, intel:verify\'s or intel:manage\'s', async () => {
        const member = actor(FILER, { id: 77, permissions: ['intel:view', 'intel:create'] });
        expect(httpOf(await refused(renewBulletin(ORG, member, { bulletinId: id, durationMinutes: 60 })))).toBe(403);
        expect(httpOf(await refused(endBulletin(ORG, member, { bulletinId: id })))).toBe(403);
        await renewBulletin(ORG, actor(LOW), { bulletinId: id, durationMinutes: 60 });
        expect(bulletin(id).last_renewed_by).toBe(LOW);
    });

    it('After two renewals with no sighting only intel:verify may renew; a sighting starts the count again', async () => {
        await renewBulletin(ORG, actor(FILER), { bulletinId: id, durationMinutes: 60 });
        await renewBulletin(ORG, actor(FILER), { bulletinId: id, durationMinutes: 60 });
        const err = await refused(renewBulletin(ORG, actor(FILER), { bulletinId: id, durationMinutes: 60 }));
        expect(err.message).toMatch(/Renewed twice without a new sighting/);
        await bulletinSeen(ORG, actor(FILER), { bulletinId: id });
        expect(bulletin(id).renewals_unsighted).toBe(0);
        await renewBulletin(ORG, actor(FILER), { bulletinId: id, durationMinutes: 60 });
        await renewBulletin(ORG, actor(FILER), { bulletinId: id, durationMinutes: 60 });
        // A new filing on the subject is a sighting too.
        await fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'Still there.', sureness: 'first_hand' }, { kind: 'encounter' });
        expect(bulletin(id).renewals_unsighted).toBe(0);
        await renewBulletin(ORG, actor(LOW), { bulletinId: id, durationMinutes: 60 });
    });

    it('end files it now; an ended bulletin can no longer be renewed or ended', async () => {
        await endBulletin(ORG, actor(FILER), { bulletinId: id });
        expect(bulletin(id).filed_at).toEqual(expect.any(String));
        expect(httpOf(await refused(renewBulletin(ORG, actor(FILER), { bulletinId: id, durationMinutes: 60 })))).toBe(409);
        expect(httpOf(await refused(endBulletin(ORG, actor(FILER), { bulletinId: id })))).toBe(409);
    });

    it('delete removes the row and keeps the dossier record (its bulletin link cleared); a classified one is the 404 below it', async () => {
        await deleteBulletin(ORG, actor(MANAGE), { bulletinId: id });
        expect(h.db.rows('intel_bulletins')).toHaveLength(0);
        expect(h.db.rows('intel_reports').filter((r) => r.record_kind === 'bulletin')).toEqual([expect.objectContaining({ bulletin_id: null })]);
        const secret = (await raiseBulletin(ORG, actor(HIGH), { ...base, classificationLevel: 3 })).id;
        expect(httpOf(await refused(endBulletin(ORG, actor(LOW), { bulletinId: secret })))).toBe(404);
    });

    it('an ally\'s copy is never renewed, ended or deleted here', async () => {
        bulletin(id).source_organization_id = '00000000-0000-4000-8000-0000000000a1';
        expect(httpOf(await refused(renewBulletin(ORG, actor(MANAGE), { bulletinId: id, durationMinutes: 60 })))).toBe(403);
        expect(httpOf(await refused(deleteBulletin(ORG, actor(MANAGE), { bulletinId: id })))).toBe(403);
    });

    it('one that a feed brought in is never renewed here, whoever asks, and an officer may end it', async () => {
        Object.assign(bulletin(id), { source_organization_name: 'Kessler Salvage', source_feed_id: 'f0000000-0000-4000-8000-000000000001', created_by_id: null });
        const end = bulletin(id).expires_at;
        for (const who of [LOW, MANAGE]) {
            const err = await refused(renewBulletin(ORG, actor(who), { bulletinId: id, durationMinutes: 10080 }));
            expect([httpOf(err), err.message]).toEqual([403, 'Only the org that posted this bulletin can renew it.']);
        }
        expect(bulletin(id)).toMatchObject({ expires_at: end, renewals: 0 });
        // Its feed is gone since: the name it came under still says it is not ours.
        bulletin(id).source_feed_id = null;
        expect(httpOf(await refused(renewBulletin(ORG, actor(MANAGE), { bulletinId: id, durationMinutes: 60 })))).toBe(403);
        await endBulletin(ORG, actor(LOW), { bulletinId: id });
        expect(bulletin(id).filed_at).toEqual(expect.any(String));
    });
});

// =============================================================================
// Verify round: only an UNRESTRICTED bulletin announces itself live. The `new_bulletin` word makes every intel:view socket
// toast "New Intel Bulletin" with a sound (components/utility/NotificationListener.tsx), so a classified or caveated one
// says its id on the staff channel (as any change does) and is told to those who clear it on the bell alone.
// =============================================================================
describe('only an unrestricted bulletin announces itself live', () => {
    const OTHER_ORG = '00000000-0000-4000-8000-00000000bbbb';
    const updates = (org = ORG) => h.db.emits.filter((e) => e.event === 'bulletin_update' && e.channel.endsWith(org)).map((e) => e.payload);

    it('a level-3 raise: its id alone, never the toast word', async () => {
        const { id } = await raiseBulletin(ORG, actor(HIGH), { ...base, classificationLevel: 3 });
        expect(updates()).toEqual([{ bulletinId: id }]);
    });

    it('a caveated raise at level 0: its id alone', async () => {
        const { id } = await raiseBulletin(ORG, actor(HIGH), { ...base, markerIds: [7] });
        expect(updates()).toEqual([{ bulletinId: id }]);
    });

    it('an unrestricted raise: the toast word', async () => {
        const { id } = await raiseBulletin(ORG, actor(FILER), base);
        expect(updates()).toEqual([{ bulletinId: id, kind: 'raised' }]); // broadcastToOrg shapes the writer's word (lib/intelRealtime.ts)
    });

    it('an ally copy: a classified one arrives on the ally\'s list alone, an unrestricted one announces itself there', async () => {
        const { shareBulletinWithAllies } = await import('../lib/db/intel');
        h.db.tables.settings = [{ organization_id: ORG, key: 'intelSharingConfig', value: { maxShareableClearance: 3 } }];
        h.db.tables.org_alliances = [{ id: 'al-1', org_a_id: ORG, org_b_id: OTHER_ORG, status: 'Active', type: 'Alliance' }];
        // A copy goes only under our live agreement sending bulletins (tests/bulletinAllyScope).
        h.db.tables.alliance_sharing = [{
            organization_id: ORG, alliance_id: 'al-1', partner_org_id: OTHER_ORG, state: 'live', send_advisories: true, send_reports: true,
            send_bulletins: true, send_places: true, report_words: ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'], ceiling: 5,
        }];
        h.db.tables.org_directory_profiles = [{ organization_id: ORG, display_name: 'Our org' }];
        const row = (id: string, level: number) => ({
            id, organization_id: ORG, title: 'Pirates', body: 'At Yela.', threat_level: 'hostile', location: null, duration_minutes: 60,
            expires_at: '2099-01-01T00:00:00.000Z', classification_level: level, created_by_id: HIGH, shared_with_allies: true,
            filed_at: null, renewals: 0, renewals_unsighted: 0, subject_id: null, source_organization_id: null, source_bulletin_id: null,
        });
        const B2 = '00000000-0000-4000-8000-000000000602';
        const B0 = '00000000-0000-4000-8000-000000000600';
        h.db.tables.intel_bulletins = [row(B2, 2), row(B0, 0)];
        await shareBulletinWithAllies(B2, ORG);
        await vi.waitFor(() => expect(updates(OTHER_ORG)).toHaveLength(1));
        expect(updates(OTHER_ORG)[0]).not.toHaveProperty('type');
        await shareBulletinWithAllies(B0, ORG);
        await vi.waitFor(() => expect(updates(OTHER_ORG)).toHaveLength(2));
        expect(updates(OTHER_ORG)[1]).toMatchObject({ kind: 'raised' });
    });
});

// =============================================================================
// Verify round: a caveated bulletin about a subject whose dossier record fails part-way leaves nothing behind.
// =============================================================================
describe('a dossier record that fails part-way is removed with its bulletin', () => {
    it('the record\'s unseal fails: the raise is refused, and neither the bulletin nor a sealed record stays', async () => {
        // HIGH reads the file through a record of its own.
        h.db.tables.intel_reports = [{ id: '00000000-0000-4000-8000-000000000299', organization_id: ORG, subject_id: S1, record_kind: 'report', review_state: 'accepted', origin: 'local', created_by_id: HIGH, classification_level: 0, source_feed_id: null, source_organization_id: null }];
        h.db.failNext.push({ table: 'intel_reports', verb: 'update', error: { message: 'boom' } });
        await expect(raiseBulletin(ORG, actor(HIGH), { ...base, classificationLevel: 1, markerIds: [7], subjectId: S1 })).rejects.toThrow('boom');
        expect(h.db.rows('intel_bulletins')).toHaveLength(0);
        expect(h.db.rows('intel_reports').filter((r) => r.record_kind === 'bulletin')).toEqual([]);
    });

    it('the record\'s caveats fail: the same', async () => {
        // HIGH reads the file through a record of its own.
        h.db.tables.intel_reports = [{ id: '00000000-0000-4000-8000-000000000299', organization_id: ORG, subject_id: S1, record_kind: 'report', review_state: 'accepted', origin: 'local', created_by_id: HIGH, classification_level: 0, source_feed_id: null, source_organization_id: null }];
        h.db.failNext.push({ table: 'intel_report_limiting_markers', verb: 'upsert', error: { message: 'boom' } });
        await expect(raiseBulletin(ORG, actor(HIGH), { ...base, classificationLevel: 1, markerIds: [7], subjectId: S1 })).rejects.toThrow('boom');
        expect(h.db.rows('intel_bulletins')).toHaveLength(0);
        expect(h.db.rows('intel_reports').filter((r) => r.record_kind === 'bulletin')).toEqual([]);
    });
});
