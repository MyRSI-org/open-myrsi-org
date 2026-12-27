// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';

// =============================================================================
// The identity's one writer, `admin:update_branding_identity` (lib/db/brandIdentity.ts saveBrandIdentity). The gates through
// the whole dispatcher (api/services.ts) against the face world's row store; the rules on the save itself: the merge leaves
// every other key as stored, each bound refused in plain words, the revision compare-and-set, the move's gate, other orgs'
// copy, the part that landed before a later one failed, and another org untouched.
// =============================================================================

const h = vi.hoisted(() => ({ user: null as unknown, client: false }));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn(), registerSecurityEventSink: () => undefined }));
vi.mock('../lib/crypto.js', () => ({ encryptSecret: (v: string) => v, decryptSecret: (v: string) => v, SENSITIVE_FIELDS: {} }));
vi.mock('../lib/context', async () => {
    const { US } = await import('./fixtures/faceWorld');
    return { resolveContext: async () => ({ type: 'TENANT', organizationId: US, ownerId: 'owner-auth', slug: 'crimson' }) };
});
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<object>()), verifyToken: () => ({ userId: (h.user as { id: number }).id }), tokenIssuedAt: () => new Date(Date.now()),
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    getUserByAuthId: async () => h.user,
    resolveActingUser: async (u: Record<string, unknown>) => u,
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => h.client,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null }),
    commsUnitLeadCovers: async () => false,
}));

const { resetFaceWorld, face, rows, seedOrg, seedProfile, seedSetting, writesTo, orgId, US } = await import('./fixtures/faceWorld');
const { saveBrandIdentity, seedBrandingCopy, BRANDING_CHANGED_WORDS } = await import('../lib/db/brandIdentity');
const { BRAND_WORDS, BRAND_MOVING_WORDS, ABOUT_DOC_MAX, moveRecordOf } = await import('../lib/brandIdentity');
const { cache } = await import('../lib/cache');
const handler = (await import('../api/services')).default;

const THEM = orgId(2);
const STORED_BRANDING = {
    name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png', dutyMode: 'elements', dutyTimeoutMinutes: 45,
    bootSoundUrl: 'https://snd.example.org/boot.mp3', eamTone: 'builtin', termsOfService: '<p>Our rules.</p>', rev: 4,
};
const STORED_PAGE = {
    enabled: true, listed: false, purpose: 'presence', motto: 'We answer', blurb: 'Page words', tags: ['Salvage'],
    modules: { stats: false, testimonials: true, services: false, links: true }, featuredTestimonialIds: ['req-1'], rev: 2,
};
const MOVED = { state: 'moved', rows: [], cleanedTags: [], target: null, hadRow: true, movedAt: '2026-12-08T10:00:00.000Z', dismissedAt: null, rev: 1 };

const blob = (org: string, key: string) => rows('settings').find((r) => r.organization_id === org && r.key === key)?.value as Record<string, unknown> | undefined;
const profile = (org: string) => rows('org_directory_profiles').find((r) => r.organization_id === org);

function seedUs(opts: { profile?: boolean; move?: Record<string, unknown> | null } = {}) {
    seedOrg(US, 'crimson', { name: 'Crimson Account' });
    seedSetting(US, 'brandingConfig', { ...STORED_BRANDING });
    seedSetting(US, 'publicPageConfig', { ...STORED_PAGE, modules: { ...STORED_PAGE.modules } });
    if (opts.move !== null) seedSetting(US, 'brandingMove', { ...(opts.move ?? MOVED) });
    if (opts.profile !== false) seedProfile(US, { display_name: 'Crimson Ops', is_listed: true, accepts_diplomatic_messages: true, member_count_display: 7 });
}
function seedThem() {
    seedOrg(THEM, 'bravo');
    seedSetting(THEM, 'brandingConfig', { name: 'Bravo', rev: 1 });
    seedSetting(THEM, 'publicPageConfig', { motto: 'Theirs', rev: 1 });
    seedSetting(THEM, 'brandingMove', { ...MOVED });
    return seedProfile(THEM, { display_name: 'Bravo', is_listed: true });
}

async function act(action: string, payload: Record<string, unknown>, permissions: string[]) {
    h.user = { id: 7, organizationId: US, roleId: 2, role: 'Member', permissions, tokensValidFrom: null, discordId: null, auth_user_id: null };
    const res = mockRes();
    await handler({ method: 'POST', headers: { cookie: 'myrsi_session=tok' }, body: { action, payload } } as never, res);
    return { status: res.statusCode as number, body: res.body as { message?: string; code?: string } };
}

beforeEach(() => { resetFaceWorld(); cache.clear(); h.client = false; });

describe('the gates, through the dispatcher', () => {
    it('admin:config:branding saves; the actor fields in the payload are ignored, the org is forced', async () => {
        seedUs();
        const theirs = JSON.stringify(seedThem());
        const r = await act('admin:update_branding_identity', {
            organizationId: THEM, user: { id: 99 }, userId: 99, name: 'Crimson Wing', motto: 'New words',
        }, ['admin:config:branding']);
        expect(r.status).toBe(200);
        expect(blob(US, 'brandingConfig')).toMatchObject({ name: 'Crimson Wing' });
        expect(blob(US, 'publicPageConfig')).toMatchObject({ motto: 'New words' });
        expect(profile(US)).toMatchObject({ display_name: 'Crimson Wing' });
        expect(JSON.stringify(profile(THEM))).toBe(theirs);
        expect(blob(THEM, 'brandingConfig')).toEqual({ name: 'Bravo', rev: 1 });
        // One console line, the identity's.
        const lines = rows('org_audit_log').filter((l) => l.organization_id === US);
        expect(lines.map((l) => l.action)).toEqual(['public_face.identity.changed']);
    });

    it('alliance:manage alone is refused the action, nothing written', async () => {
        seedUs();
        const r = await act('admin:update_branding_identity', { name: 'Crimson Wing' }, ['alliance:view', 'alliance:manage']);
        expect(r.status).toBe(403);
        expect(blob(US, 'brandingConfig')).toMatchObject({ name: 'Crimson Ops' });
        expect(writesTo('settings')).toEqual([]);
    });

    it('each of the three acts is admin:config:branding in the map, exactly', async () => {
        const { fullPermissionMap } = await import('../api/services');
        for (const action of ['admin:update_branding_identity', 'admin:undo_branding_move', 'admin:dismiss_branding_move']) {
            expect(fullPermissionMap[action], action).toBe('admin:config:branding');
        }
    });

    it('Undo and Done: alliance:manage, or the colour alone, is refused 403 with nothing written; Branding admins pass', async () => {
        const open = {
            ...MOVED, dismissedAt: null,
            rows: [{ field: 'name', kind: 'replaced', old: 'Crimson Wing', kept: 'Crimson Ops', audiences: ['others'], undoable: true, undoneAt: null }],
        };
        for (const perms of [['alliance:view', 'alliance:manage'], ['admin:config:theme'], ['admin:access', 'admin:config:theme']]) {
            resetFaceWorld();
            seedUs({ move: open });
            const undo = await act('admin:undo_branding_move', { field: 'name' }, perms);
            expect(undo.status, `undo ${perms.join()}`).toBe(403);
            const done = await act('admin:dismiss_branding_move', {}, perms);
            expect(done.status, `done ${perms.join()}`).toBe(403);
            expect(writesTo('settings')).toEqual([]);
            expect(writesTo('org_directory_profiles')).toEqual([]);
            expect(blob(US, 'brandingConfig')).toMatchObject({ name: 'Crimson Ops' });
            expect(blob(US, 'brandingMove')!.dismissedAt).toBeNull();
        }
        // The same record, a Branding admin: the old name is put back, then the notice closed.
        resetFaceWorld();
        seedUs({ move: open });
        expect((await act('admin:undo_branding_move', { field: 'name' }, ['admin:config:branding'])).status).toBe(200);
        expect(blob(US, 'brandingConfig')).toMatchObject({ name: 'Crimson Wing' });
        expect((await act('admin:dismiss_branding_move', {}, ['admin:config:branding'])).status).toBe(200);
        expect(blob(US, 'brandingMove')!.dismissedAt).toEqual(expect.any(String));
    });

    it('a save that wrote and then failed answers its code, so the page can say "partly saved"', async () => {
        seedUs();
        face.failing.add('org_directory_profiles');
        const r = await act('admin:update_branding_identity', { motto: 'New' }, ['admin:config:branding']);
        expect(r.status).toBe(500);
        expect(r.body).toMatchObject({ code: 'BRANDING_COPY_BEHIND', message: expect.stringMatching(/^Saved\. /) });
        expect(blob(US, 'publicPageConfig')).toMatchObject({ motto: 'New' });
    });

    it('a Client is refused by the role id, whatever it holds', async () => {
        seedUs();
        h.client = true;
        for (const action of ['admin:update_branding_identity', 'admin:undo_branding_move', 'admin:dismiss_branding_move']) {
            const r = await act(action, { name: 'Crimson Wing', field: 'name' }, ['admin:config:branding']);
            expect(r.status, action).toBe(403);
        }
        expect(writesTo('settings')).toEqual([]);
    });
});

describe('the save', () => {
    it('a missing org throws before any read', async () => {
        await expect(saveBrandIdentity('', { name: 'X' })).rejects.toThrow(/organizationId is required/);
        expect(face.store.calls).toEqual([]);
    });

    it('merges: every other key of both blobs stays exactly as stored', async () => {
        seedUs();
        await saveBrandIdentity(US, { name: 'Crimson Wing', blurb: 'New about', tags: ['Mining'], recruiting: 'Open', founded: 2950 });
        const b = blob(US, 'brandingConfig')!;
        for (const k of ['iconUrl', 'dutyMode', 'dutyTimeoutMinutes', 'bootSoundUrl', 'eamTone', 'termsOfService'] as const) {
            expect(b[k], k).toEqual(STORED_BRANDING[k]);
        }
        expect(b.rev).toBe(5);
        const p = blob(US, 'publicPageConfig')!;
        for (const k of ['enabled', 'listed', 'purpose', 'modules', 'featuredTestimonialIds', 'motto'] as const) {
            expect(p[k], k).toEqual(STORED_PAGE[k]);
        }
        expect(p).toMatchObject({ blurb: 'New about', aboutPlain: 'New about', tags: ['Mining'], recruiting: 'Open', founded: 2950, rev: 3 });
    });

    it('the name is stored as it reads: cleaned, and one with nothing to be seen refused', async () => {
        seedUs();
        await saveBrandIdentity(US, { name: ` ${String.fromCodePoint(0x202E)}Night${String.fromCodePoint(0x200B)} Owls${String.fromCodePoint(0x07)} ` });
        expect(blob(US, 'brandingConfig')!.name).toBe('Night Owls');
        await expect(saveBrandIdentity(US, { name: String.fromCodePoint(0x200B) })).rejects.toThrow(BRAND_WORDS.nameRequired);
        expect(blob(US, 'brandingConfig')!.name).toBe('Night Owls');
    });

    it('other keys in the payload are ignored', async () => {
        seedUs();
        await saveBrandIdentity(US, { motto: 'Hi', dutyMode: 'off', termsOfService: 'x', enabled: false, is_listed: false });
        expect(blob(US, 'brandingConfig')).toEqual(STORED_BRANDING);
        expect(blob(US, 'publicPageConfig')).toMatchObject({ enabled: true, motto: 'Hi' });
        expect(profile(US)).toMatchObject({ is_listed: true, accepts_diplomatic_messages: true });
    });

    it('each bound is refused in plain words, nothing written', async () => {
        seedUs();
        const cases: Array<[Record<string, unknown>, string]> = [
            [{ name: '' }, BRAND_WORDS.nameRequired],
            [{ name: 'x'.repeat(61) }, BRAND_WORDS.nameLong],
            [{ iconUrl: 'javascript:alert(1)' }, BRAND_WORDS.logo],
            [{ heroImageUrl: 'http://img.example.org/a.png' }, BRAND_WORDS.banner],
            [{ founded: 2800 }, BRAND_WORDS.founded],
            [{ blurb: 'x'.repeat(4001) }, BRAND_WORDS.aboutLong],
            [{ tags: ['a,b'] }, BRAND_WORDS.tagRefused],
            [{ tags: ['x'.repeat(41)] }, BRAND_WORDS.tagLong],
            [{ tags: Array.from({ length: 13 }, (_, i) => `t${i}`) }, BRAND_WORDS.tagsMany],
            [{ recruiting: 'Always' }, BRAND_WORDS.recruiting],
            [{ rsiUrl: 'https://example.org/orgs/X' }, BRAND_WORDS.rsi],
            [{ discordUrl: 'https://example.org/invite' }, BRAND_WORDS.discord],
            [{ websiteUrl: 'http://example.org/' }, BRAND_WORDS.website],
            [{ links: Array.from({ length: 8 }, (_, i) => ({ label: `L${i}`, url: `https://l${i}.example.org/` })) }, BRAND_WORDS.linksMany],
            [{ links: [{ label: '', url: 'https://a.example.org/' }] }, BRAND_WORDS.link],
        ];
        for (const [patch, words] of cases) {
            await expect(saveBrandIdentity(US, patch), JSON.stringify(patch).slice(0, 60)).rejects.toThrow(words);
            expect(words).not.toMatch(/^[A-Za-z_]+: /);
        }
        expect(writesTo('settings')).toEqual([]);
        expect(writesTo('org_directory_profiles')).toEqual([]);
    });

    it('a heavily formatted About near 24,000 characters saves; no write filters on the stored value', async () => {
        seedUs();
        const para = { type: 'paragraph', content: [{ type: 'text', text: 'Word word.', marks: [{ type: 'bold' }, { type: 'italic' }] }] };
        const n = Math.floor((ABOUT_DOC_MAX - 200) / (JSON.stringify(para).length + 1));
        const about = JSON.stringify({ type: 'doc', content: Array.from({ length: n }, () => para) });
        expect(about.length).toBeGreaterThan(20_000);
        await saveBrandIdentity(US, { blurb: about });
        expect(String(blob(US, 'publicPageConfig')!.blurb).length).toBeGreaterThan(20_000);
        for (const c of writesTo('settings')) expect(c.preds.some((p) => p.op === 'jeq'), JSON.stringify(c.preds)).toBe(false);
        for (const c of writesTo('settings').filter((w) => w.verb === 'update')) expect(c.preds.some((p) => p.col === 'value->>rev')).toBe(true);
    });

    it('a revision lost to other saves retries, then is refused 409 in words, nothing written', async () => {
        seedUs();
        let bumps = 0;
        face.store.fail = (call) => {
            // Another save lands between each read and its write.
            if (call.table === 'settings' && call.verb === 'update') {
                const row = rows('settings').find((r) => r.organization_id === US && r.key === 'publicPageConfig')!;
                row.value = { ...(row.value as object), rev: 100 + bumps++ };
            }
            return null;
        };
        await expect(saveBrandIdentity(US, { motto: 'Lost' })).rejects.toMatchObject({ message: BRANDING_CHANGED_WORDS, httpStatus: 409 });
        expect(bumps).toBe(3);
        expect(blob(US, 'publicPageConfig')!.motto).toBe('We answer');
    });

    it('with a profile row: refused while the record is missing or moving', async () => {
        seedUs({ move: null });
        await expect(saveBrandIdentity(US, { motto: 'x' })).rejects.toMatchObject({ message: BRAND_MOVING_WORDS, httpStatus: 409 });
        resetFaceWorld();
        seedUs({ move: { ...MOVED, state: 'moving' } });
        await expect(saveBrandIdentity(US, { motto: 'x' })).rejects.toMatchObject({ message: BRAND_MOVING_WORDS });
        expect(writesTo('settings')).toEqual([]);
        expect(writesTo('org_directory_profiles')).toEqual([]);
    });

    it('with no row and no record: the moved record is written, the save goes on, an unlisted row is made', async () => {
        seedUs({ profile: false, move: null });
        await saveBrandIdentity(US, { tags: ['Mining'] });
        expect(blob(US, 'brandingMove')).toMatchObject({ state: 'moved', rows: [] });
        expect(blob(US, 'brandingMove')!.dismissedAt).toEqual(expect.any(String));
        expect(profile(US)).toMatchObject({ display_name: 'Crimson Ops', focus_areas: ['Mining'], is_listed: false });
        expect(profile(US)).not.toHaveProperty('accepts_diplomatic_messages');
        expect(profile(US)).not.toHaveProperty('member_count_display');
    });

    it('no row, but the published page drew its own plate: refused and never marked, until the step records the plate with its Undo', async () => {
        seedOrg(US, 'crimson', { name: 'Crimson Account' });
        seedSetting(US, 'brandingConfig', { ...STORED_BRANDING });
        seedSetting(US, 'publicPageConfig', { ...STORED_PAGE, modules: { ...STORED_PAGE.modules }, profileImageUrl: 'https://img.example.org/plate.png' });
        await expect(saveBrandIdentity(US, { motto: 'Early' })).rejects.toMatchObject({ message: BRAND_MOVING_WORDS, httpStatus: 409 });
        // The seeder's half (both repairs) leaves it for the step too.
        await seedBrandingCopy(US);
        expect(blob(US, 'brandingMove')).toBeUndefined();
        expect(profile(US)).toBeUndefined();
        expect(writesTo('settings')).toEqual([]);
        expect(writesTo('org_directory_profiles')).toEqual([]);

        const { brandingOneHomeStep } = await import('../lib/db/uplift/steps/brandingOneHome');
        const { guardDb } = await import('../lib/db/uplift/context');
        const ctx = { org: { id: US, slug: 'crimson', name: 'Crimson Account', suspended: false }, db: guardDb(face.store.client, 'read', 'test'), write: guardDb(face.store.client, 'step', 'test') };
        await brandingOneHomeStep.apply!(ctx, await brandingOneHomeStep.plan(ctx));
        expect(moveRecordOf(blob(US, 'brandingMove'))).toMatchObject({
            state: 'moved', dismissedAt: null,
            rows: [expect.objectContaining({ field: 'logo', kind: 'replaced', old: 'https://img.example.org/plate.png', audiences: ['page'], undoable: true })],
        });
        await saveBrandIdentity(US, { motto: 'After' });
        expect(blob(US, 'publicPageConfig')).toMatchObject({ motto: 'After' });
    });

    it('no row and nothing the move would record (no plate, or the plate is the logo): marked moved with nothing on first use', async () => {
        seedOrg(US, 'crimson', { name: 'Crimson Account' });
        seedSetting(US, 'brandingConfig', { ...STORED_BRANDING });
        seedSetting(US, 'publicPageConfig', { ...STORED_PAGE, modules: { ...STORED_PAGE.modules }, profileImageUrl: STORED_BRANDING.iconUrl });
        await saveBrandIdentity(US, { motto: 'First' });
        expect(blob(US, 'brandingMove')).toMatchObject({ state: 'moved', rows: [] });
    });

    it('the copy is written only when it differs, and then whole (what was judged together stands together); the switches and the typed count never', async () => {
        seedUs();
        // The seeded row is behind the blobs: the first save brings every differing column up to them.
        expect((await saveBrandIdentity(US, { motto: 'First' })).copyChanged).toBe(true);
        expect(writesTo('org_directory_profiles')).toHaveLength(1);
        expect((await saveBrandIdentity(US, { name: 'Crimson Wing' })).copyChanged).toBe(true);
        const writes = writesTo('org_directory_profiles');
        expect(writes).toHaveLength(2);
        expect(Object.keys(writes[1].rows![0]).sort()).toEqual(['banner_url', 'description', 'discord_invite_url', 'display_name', 'focus_areas', 'logo_url', 'recruitment_status', 'rsi_org_url', 'updated_at']);
        expect((await saveBrandIdentity(US, { motto: 'Only the tagline' })).copyChanged).toBe(false);
        expect(writesTo('org_directory_profiles')).toHaveLength(2);
        expect(profile(US)).toMatchObject({ is_listed: true, accepts_diplomatic_messages: true, member_count_display: 7 });
    });

    it('the copy failing after the blobs landed is said in words', async () => {
        seedUs();
        face.failing.add('org_directory_profiles');
        await expect(saveBrandIdentity(US, { motto: 'New' })).rejects.toMatchObject({ name: 'WroteThenFailed' });
        expect(blob(US, 'publicPageConfig')!.motto).toBe('New');
    });

    it("another org's settings and profile row are untouched", async () => {
        seedUs();
        const theirs = JSON.stringify(seedThem());
        const theirSettings = JSON.stringify(rows('settings').filter((r) => r.organization_id === THEM));
        await saveBrandIdentity(US, { name: 'Crimson Wing', blurb: 'About', tags: ['Mining'], heroImageUrl: 'https://img.example.org/b.png' });
        expect(JSON.stringify(profile(THEM))).toBe(theirs);
        expect(JSON.stringify(rows('settings').filter((r) => r.organization_id === THEM))).toBe(theirSettings);
        for (const c of [...writesTo('settings'), ...writesTo('org_directory_profiles')]) {
            expect(c.preds.some((p) => p.col === 'organization_id' && p.val === US) || (c.rows ?? []).every((r) => r.organization_id === US)).toBe(true);
        }
    });
});
