import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// updatePublicPageConfig (admin:update_public_page_config): the page's OWN keys (enabled, listed, purpose, referral, modules,
// featuredTestimonialIds), each validated and merged onto the stored blob by its revision. Their bounds are pinned in
// tests/brandIdentitySave.test.ts, the merge and the stale-tab refusal in tests/brandingWritersMerge.test.ts. The real writer
// over the face world's row store.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
// Stub the public.js cross-org check to "always valid" when ids are provided.
vi.mock('../lib/db/public', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('../lib/db/public');
    return {
        ...actual,
        verifyFeaturedTestimonialIdsBelongToOrg: async (_org: string, ids: string[]) => ({
            ok: ids.every((id) => id.startsWith('SR-')),
            invalidIds: ids.filter((id) => !id.startsWith('SR-')),
        }),
    };
});
// The public rung's step over an unlisted card is tests/allianceLadder's; here the card is listed.
vi.mock('../lib/db/alliances/profile', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/alliances/profile')>()),
    assertPublicRungStep: async () => undefined,
}));

const { resetFaceWorld, rows, seedOrg, seedSetting, writesTo, US } = await import('./fixtures/faceWorld');
const { updatePublicPageConfig, publicPageCacheKey } = await import('../lib/db/system');
const { cache } = await import('../lib/cache');

const saved = () => rows('settings').find((r) => r.organization_id === US && r.key === 'publicPageConfig')?.value as Record<string, unknown>;

beforeEach(() => {
    resetFaceWorld();
    cache.clear();
    seedOrg(US, 'crimson');
});

describe('updatePublicPageConfig validation', () => {
    it('rejects unknown top-level fields', async () => {
        await expect(updatePublicPageConfig({ enabled: true, adminNotes: 'x' }, US)).rejects.toThrow(/Unknown public page config field: adminNotes/);
        expect(writesTo('settings')).toEqual([]);
    });

    it('caps featured testimonials at 6', async () => {
        await expect(updatePublicPageConfig({ enabled: true, featuredTestimonialIds: ['SR-1', 'SR-2', 'SR-3', 'SR-4', 'SR-5', 'SR-6', 'SR-7'] }, US))
            .rejects.toThrow(/At most 6/);
    });

    it('rejects duplicate featured testimonial ids', async () => {
        await expect(updatePublicPageConfig({ enabled: true, featuredTestimonialIds: ['SR-1', 'SR-1'] }, US)).rejects.toThrow(/unique/);
    });

    it('rejects testimonial ids that do not belong to the caller org', async () => {
        await expect(updatePublicPageConfig({ enabled: true, featuredTestimonialIds: ['SR-1', 'X-9'] }, US)).rejects.toThrow(/X-9/);
        expect(writesTo('settings')).toEqual([]);
    });

    it('requires an organizationId', async () => {
        await expect(updatePublicPageConfig({ enabled: true }, undefined)).rejects.toThrow(/organizationId is required/);
    });

    it('saves a valid minimal config, stamped with a revision', async () => {
        await updatePublicPageConfig({ enabled: true, featuredTestimonialIds: ['SR-1'] }, US);
        expect(saved()).toMatchObject({ enabled: true, listed: false, featuredTestimonialIds: ['SR-1'], rev: 1 });
    });

    it('modules are four booleans, whatever was sent', async () => {
        await updatePublicPageConfig({ enabled: true, modules: { stats: 1, links: true, evil: true } }, US);
        expect(saved().modules).toEqual({ stats: true, testimonials: false, services: false, links: true });
    });
});

describe('updatePublicPageConfig: the fields', () => {
    // Two switches, two decisions.
    describe('listed: consent to be found, its own decision whether or not the page is on', () => {
        it('is stored true with the page on', async () => {
            await updatePublicPageConfig({ enabled: true, listed: true }, US);
            expect(saved().listed).toBe(true);
        });

        it('is stored true with the page off too (mutant: `enabled &&` back in the writer stores false)', async () => {
            await updatePublicPageConfig({ enabled: false, listed: true }, US);
            expect(saved()).toMatchObject({ enabled: false, listed: true });
        });

        it('a truthy non-boolean is not consent', async () => {
            await updatePublicPageConfig({ enabled: true, listed: 'yes' }, US);
            expect(saved().listed).toBe(false);
        });

        it('a save that does not name it keeps it, the page going off included', async () => {
            await updatePublicPageConfig({ enabled: true, listed: true }, US);
            await updatePublicPageConfig({ purpose: 'recruiting' }, US);
            expect(saved()).toMatchObject({ enabled: true, listed: true });
            await updatePublicPageConfig({ enabled: false }, US);
            expect(saved()).toMatchObject({ enabled: false, listed: true });
            await updatePublicPageConfig({ listed: false }, US);
            expect(saved()).toMatchObject({ enabled: false, listed: false });
        });
    });

    describe('purpose: one of four words', () => {
        it.each(['client_services', 'recruiting', 'both', 'presence'])('accepts %s', async (purpose) => {
            await updatePublicPageConfig({ enabled: true, purpose }, US);
            expect(saved().purpose).toBe(purpose);
        });

        it('refuses an unknown purpose', async () => {
            await expect(updatePublicPageConfig({ enabled: true, purpose: 'pro_tier' }, US)).rejects.toThrow(/Unknown public page purpose/);
            expect(writesTo('settings')).toEqual([]);
        });

        it('refuses a non-string purpose', async () => {
            await expect(updatePublicPageConfig({ enabled: true, purpose: 2 }, US)).rejects.toThrow(/Unknown public page purpose/);
        });

        it('an undefined purpose is the service default', async () => {
            await updatePublicPageConfig({ enabled: true, purpose: undefined }, US);
            expect(saved().purpose).toBe('client_services');
        });
    });

    describe('referral: off by default, a boolean', () => {
        it('stores true only for a literal true', async () => {
            await updatePublicPageConfig({ enabled: true, referral: true }, US);
            expect(saved().referral).toBe(true);
            await updatePublicPageConfig({ enabled: true, referral: 1 }, US);
            expect(saved().referral).toBe(false);
        });

        it('is stored as given even under a purpose that does not answer work (the projection gates it)', async () => {
            await updatePublicPageConfig({ enabled: true, purpose: 'recruiting', referral: true }, US);
            expect(saved().referral).toBe(true);
        });
    });

    it("the identity keys are Identity's: an equal one is no change, a differing one is refused, never unknown", async () => {
        seedSetting(US, 'publicPageConfig', { enabled: true, motto: 'We answer', tags: ['PVE'], rev: 2 });
        await updatePublicPageConfig({ enabled: true, motto: 'We answer', tags: ['PVE'] }, US);
        await expect(updatePublicPageConfig({ tags: ['Mining'] }, US)).rejects.toThrow(/saved on Branding › Identity/);
        expect(saved()).toMatchObject({ motto: 'We answer', tags: ['PVE'], rev: 3 });
    });

    it('invalidates the public projection cache on save', async () => {
        cache.set(publicPageCacheKey(US), { enabled: true }, 60_000);
        await updatePublicPageConfig({ enabled: false }, US);
        expect(cache.get(publicPageCacheKey(US))).toBeUndefined();
    });
});
