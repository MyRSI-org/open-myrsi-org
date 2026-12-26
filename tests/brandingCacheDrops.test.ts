// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// =============================================================================
// Every Branding and colour save reaches every surface at once (afterBrandingWrite, lib/db/brandIdentity.ts); this org's public
// page, document settings and manifest entries dropped (other orgs' kept), every /orgs listing dropped, members told
// (`settings_update`); partners told (`alliance_update { kind; 'partner_face' }` to each org in a live pair, `{ kind; 'profile'
// }` to us) only when what other orgs read changed; the copy, or the card's listing. No payload names an org.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetFaceWorld, face, rows, seedOrg, seedProfile, seedSetting, seedPair, orgId, US } = await import('./fixtures/faceWorld');
const { saveBrandIdentity, undoBrandingMove, dismissBrandingMove } = await import('../lib/db/brandIdentity');
const { saveOurFace } = await import('../lib/db/alliances/profile');
const system = await import('../lib/db/system');
const caches = await import('../lib/db/publicCaches');
const { cache } = await import('../lib/cache');

const THEM = orgId(2);
const PENDING = orgId(3);
const GONE = orgId(4);
const ORGS = [US, THEM, PENDING, GONE];
const NOW = Date.now();
const record = (extra: Record<string, unknown> = {}) => ({
    version: 1, rev: 1, state: 'moved', startedAt: '2026-12-08T10:00:00.000Z', movedAt: '2026-12-08T10:00:00.000Z', dismissedAt: null,
    hadRow: true, cleanedTags: [], target: null,
    rows: [{ field: 'name', kind: 'replaced', old: 'Old Crimson', kept: 'Crimson Ops', audiences: ['others'], undoable: true, undoneAt: null }],
    ...extra,
});

beforeEach(() => {
    resetFaceWorld();
    cache.clear();
    caches._resetManifestCache();
    seedOrg(US, 'crimson');
    for (const o of [THEM, PENDING, GONE]) seedOrg(o, `org${o.slice(-1)}`);
    seedSetting(US, 'brandingConfig', { name: 'Crimson Ops', iconUrl: 'https://img.example.org/i.png', rev: 1 });
    seedSetting(US, 'publicPageConfig', { enabled: true, listed: false, motto: 'We answer', rev: 1 });
    seedSetting(US, 'brandingMove', record());
    seedProfile(US, { display_name: 'Crimson Ops', logo_url: 'https://img.example.org/i.png', recruitment_status: null, is_listed: false });
    seedPair(US, THEM, 'Active');
    seedPair(PENDING, US, 'Pending');
    seedPair(US, GONE, 'Dissolved');
    // Held entries for us and for another org.
    for (const o of [US, THEM]) {
        cache.set(caches.publicPageCacheKey(o), { held: o }, 60_000);
        cache.set(caches.documentSettingsCacheKey(o), { held: o }, 60_000);
        caches.cacheManifest(`manifest:${o}`, { held: o }, NOW, o);
    }
    cache.set(caches.publicOrgsCacheKey('all'), { held: true }, 60_000);
});

function expectDropped() {
    expect(cache.get(caches.publicPageCacheKey(US))).toBeUndefined();
    expect(cache.get(caches.documentSettingsCacheKey(US))).toBeUndefined();
    expect(caches.heldManifest(`manifest:${US}`, NOW)).toBeUndefined();
    expect(cache.get(caches.publicOrgsCacheKey('all'))).toBeUndefined();
    // Another org's entries are kept.
    expect(cache.get(caches.publicPageCacheKey(THEM))).toEqual({ held: THEM });
    expect(cache.get(caches.documentSettingsCacheKey(THEM))).toEqual({ held: THEM });
    expect(caches.heldManifest(`manifest:${THEM}`, NOW)).toEqual({ held: THEM });
    expect(face.broadcasts).toContainEqual({ org: US, event: 'settings_update', payload: {} });
}
const partnerSignals = () => face.broadcasts.filter((b) => b.event === 'alliance_update' && b.org !== US);
const ourProfileSignal = () => face.broadcasts.filter((b) => b.event === 'alliance_update' && b.org === US);
function expectPartnersTold() {
    expect(partnerSignals().map((b) => b.org).sort()).toEqual([THEM, PENDING].sort());
    for (const b of partnerSignals()) expect(b.payload).toEqual({ kind: 'partner_face' });
    expect(ourProfileSignal()).toEqual([{ org: US, event: 'alliance_update', payload: { kind: 'profile' } }]);
}
function expectNoPayloadNamesAnOrg() {
    for (const b of face.broadcasts) {
        const text = JSON.stringify(b.payload);
        for (const o of ORGS) expect(text).not.toContain(o);
    }
}

describe('every Branding writer drops the caches and tells members', () => {
    const writers: Array<[string, () => Promise<unknown>]> = [
        ['identity (tagline alone)', () => saveBrandIdentity(US, { motto: 'Tagline only' })],
        ['colour', () => system.updateThemeConfig({ enabled: true, accent: '#123456' }, US)],
        ['link preview', () => system.updateOpenGraphConfig({ title: 'Crimson' }, US)],
        ['sounds', () => system.updateBrandingConfig({ bootSoundUrl: 'https://snd.example.org/boot.mp3' }, US)],
        ['legal', () => system.updateBrandingConfig({ termsOfService: '<p>Rules.</p>' }, US)],
        ['the client invite', () => system.updateHeroCardConfig({ discordUrl: 'https://discord.gg/clients' }, US)],
        ['the public page', () => system.updatePublicPageConfig({ purpose: 'presence' }, US)],
        ['accept approaches', () => saveOurFace({ acceptsDiplomaticMessages: true }, US)],
        ['done', () => dismissBrandingMove(US)],
    ];
    for (const [name, write] of writers) {
        it(`${name}: dropped and told; partners hear nothing`, async () => {
            await write();
            expectDropped();
            expect(partnerSignals()).toEqual([]);
            expectNoPayloadNamesAnOrg();
        });
    }
});

describe('partners hear only when what they read changed', () => {
    it('an identity save that changes the copy', async () => {
        await saveBrandIdentity(US, { name: 'Crimson Wing' });
        expectDropped();
        expectPartnersTold();
        expectNoPayloadNamesAnOrg();
    });

    it('an Undo that changes the copy', async () => {
        await undoBrandingMove(US, 'name');
        expect(rows('org_directory_profiles').find((p) => p.organization_id === US)).toMatchObject({ display_name: 'Old Crimson' });
        expectDropped();
        expectPartnersTold();
    });

    it('the listing switch', async () => {
        await saveOurFace({ isListed: true }, US);
        expectDropped();
        expectPartnersTold();
        expectNoPayloadNamesAnOrg();
    });

    it('a failed partner read never fails the save', async () => {
        face.failing.add('org_alliances');
        await expect(saveBrandIdentity(US, { name: 'Crimson Wing' })).resolves.toMatchObject({ ok: true, copyChanged: true });
        expectDropped();
    });
});

describe('the boundary', () => {
    it('lib/db/brandIdentity.ts imports nothing under lib/db/alliances/reads/', () => {
        const src = readFileSync(resolve(__dirname, '../lib/db/brandIdentity.ts'), 'utf8');
        const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
        expect(imports.length).toBeGreaterThan(5);
        expect(imports.filter((p) => p.includes('alliances/'))).toEqual([]);
    });
});
