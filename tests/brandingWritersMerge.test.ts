// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `admin:update_branding_config` (updateBrandingConfig, also the portal's org:update_setting) and
// `admin:update_public_page_config` (updatePublicPageConfig) merge the keys they are sent onto the stored blob by the
// revision compare-and-set; an absent key keeps its stored value; the identity's keys are Identity's: one equal to stored is
// no change, one that differs is refused 409 in words with nothing written (a stale tab never undoes a rename). The page's
// Listed step down (stepPublicDown) lands only at the revision it read.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetFaceWorld, face, rows, seedOrg, seedProfile, seedSetting, writesTo, US } = await import('./fixtures/faceWorld');
const { updateBrandingConfig, updatePublicPageConfig, BRANDING_NAME_LOGO_ELSEWHERE_WORDS, PUBLIC_PAGE_IDENTITY_ELSEWHERE_WORDS } = await import('../lib/db/system');
const { saveOurFace } = await import('../lib/db/alliances/profile');
const { cache } = await import('../lib/cache');

const BRANDING = {
    name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png', dutyMode: 'elements', dutyTimeoutMinutes: 45,
    bootSoundUrl: 'https://snd.example.org/boot.mp3', eamTone: 'builtin', termsOfService: '<p>Our rules.</p>', rev: 3,
};
const PAGE = {
    enabled: true, listed: true, purpose: 'presence', referral: true, motto: 'We answer', blurb: 'Words', tags: ['Salvage'],
    discordUrl: 'https://discord.gg/abc', aboutPlain: 'Words',
    modules: { stats: false, testimonials: true, services: false, links: true }, featuredTestimonialIds: [], rev: 6,
};
const MOVED = { version: 1, rev: 1, state: 'moved', startedAt: null, movedAt: '2026-12-08T10:00:00.000Z', dismissedAt: '2026-12-08T10:00:00.000Z', hadRow: true, rows: [], cleanedTags: [], target: null };

const blob = (key: string) => rows('settings').find((r) => r.organization_id === US && r.key === key)?.value as Record<string, unknown>;

beforeEach(() => {
    resetFaceWorld();
    cache.clear();
    seedOrg(US, 'crimson');
    seedSetting(US, 'brandingConfig', { ...BRANDING });
    seedSetting(US, 'publicPageConfig', JSON.parse(JSON.stringify(PAGE)));
    seedSetting(US, 'brandingMove', { ...MOVED });
    seedProfile(US, { display_name: 'Crimson Ops', is_listed: true });
});

describe('admin:update_branding_config merges', () => {
    it('a payload without dutyMode keeps it; one without iconUrl keeps the logo', async () => {
        await updateBrandingConfig({ bootSoundUrl: 'https://snd.example.org/new.mp3' }, US);
        expect(blob('brandingConfig')).toEqual({ ...BRANDING, bootSoundUrl: 'https://snd.example.org/new.mp3', rev: 4 });
    });

    it('a name or logo equal to stored is dropped; a differing one is refused 409 in words, nothing written', async () => {
        await updateBrandingConfig({ ...BRANDING, dutyMode: 'off' }, US);
        expect(blob('brandingConfig')).toMatchObject({ name: 'Crimson Ops', dutyMode: 'off' });
        const before = JSON.stringify(blob('brandingConfig'));
        const writes = writesTo('settings').length;
        // The stale tab: a Modules save carrying the name from before another admin's rename.
        await expect(updateBrandingConfig({ ...BRANDING, name: 'Old Name', dutyMode: 'availability' }, US))
            .rejects.toMatchObject({ message: BRANDING_NAME_LOGO_ELSEWHERE_WORDS, httpStatus: 409 });
        await expect(updateBrandingConfig({ iconUrl: 'https://img.example.org/other.png' }, US))
            .rejects.toMatchObject({ message: BRANDING_NAME_LOGO_ELSEWHERE_WORDS });
        expect(JSON.stringify(blob('brandingConfig'))).toBe(before);
        expect(writesTo('settings')).toHaveLength(writes);
    });

    it('writes at the revision it read', async () => {
        await updateBrandingConfig({ dutyMode: 'off' }, US);
        const update = writesTo('settings').find((c) => c.verb === 'update')!;
        expect(update.preds).toContainEqual({ op: 'eq', col: 'value->>rev', val: '3' });
        expect(update.preds.some((p) => p.op === 'jeq')).toBe(false);
    });
});

describe('admin:update_public_page_config merges', () => {
    it('a save of only purpose keeps enabled, listed, referral, modules and featuredTestimonialIds (the page stays published)', async () => {
        await updatePublicPageConfig({ purpose: 'recruiting' }, US);
        const p = blob('publicPageConfig');
        expect(p).toMatchObject({ enabled: true, listed: true, referral: true, purpose: 'recruiting', modules: PAGE.modules, featuredTestimonialIds: [] });
        expect(p).toMatchObject({ motto: 'We answer', blurb: 'Words', tags: ['Salvage'], discordUrl: 'https://discord.gg/abc' });
    });

    it('an identity key equal to stored is a no-op; a differing one is refused in words, nothing written', async () => {
        await updatePublicPageConfig({ motto: 'We answer', tags: ['Salvage'], purpose: 'presence' }, US);
        const before = JSON.stringify(blob('publicPageConfig'));
        await expect(updatePublicPageConfig({ motto: 'Stale tab', purpose: 'presence' }, US))
            .rejects.toMatchObject({ message: PUBLIC_PAGE_IDENTITY_ELSEWHERE_WORDS, httpStatus: 409 });
        expect(JSON.stringify(blob('publicPageConfig'))).toBe(before);
    });

    it('discordUrl, profileImageUrl, aboutPlain and rev in a payload never throw "Unknown public page config field"', async () => {
        await expect(updatePublicPageConfig({
            discordUrl: 'https://discord.gg/abc', profileImageUrl: 'https://img.example.org/p.png', aboutPlain: 'x', rev: 1, enabled: true,
        }, US)).resolves.toBeUndefined();
        expect(blob('publicPageConfig')).not.toHaveProperty('profileImageUrl');
        expect(blob('publicPageConfig').aboutPlain).toBe('Words');
        await expect(updatePublicPageConfig({ somethingElse: 1 }, US)).rejects.toThrow(/Unknown public page config field/);
    });
});

describe("the page's Listed step down", () => {
    it('lands only at the revision it read', async () => {
        await saveOurFace({ isListed: false }, US);
        expect(blob('publicPageConfig')).toMatchObject({ listed: false, rev: 7 });
        const update = writesTo('settings').find((c) => c.verb === 'update')!;
        expect(update.preds).toContainEqual({ op: 'eq', col: 'value->>rev', val: '6' });
    });

    it('an identity save landing in between is never undone', async () => {
        let once = false;
        face.store.fail = (call) => {
            if (!once && call.table === 'settings' && call.verb === 'update') {
                once = true;
                const row = rows('settings').find((r) => r.organization_id === US && r.key === 'publicPageConfig')!;
                row.value = { ...(row.value as object), motto: 'Saved meanwhile', rev: 9 };
            }
            return null;
        };
        await saveOurFace({ isListed: false }, US);
        expect(blob('publicPageConfig')).toMatchObject({ listed: false, motto: 'Saved meanwhile', rev: 10 });
    });
});
