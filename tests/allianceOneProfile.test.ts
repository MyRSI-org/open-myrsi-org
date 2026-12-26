// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Branding is the one home of the face. The public page reads Branding alone, never the profile; the profile row is the
// server's copy of the same identity for other orgs (lib/db/brandIdentity.ts syncDirectoryCopy). Nothing on the page's
// paths creates a row or lists one, and Our face's save writes only its two switches; the copy's formatting on the page
// is tests/publicPageBrandingOnly.test.ts.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/db/duty', () => ({ getDutyReading: async () => ({ mode: 'off', unknown: false, onDutyCount: 0 }) }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetFaceWorld, face, rows, seedOrg, seedProfile, seedSetting, writesTo, orgId, US } = await import('./fixtures/faceWorld');
const { getPublicPageData } = await import('../lib/db/public');
const { updatePublicPageConfig } = await import('../lib/db/system');
const { cache } = await import('../lib/cache');

const PAGE = {
    enabled: true, listed: false, purpose: 'presence', motto: 'We answer', blurb: 'Page words',
    tags: ['Salvage'], heroImageUrl: 'https://img.example.org/hero.png',
    modules: { stats: false, testimonials: false, services: false, links: true },
    links: [{ id: 'l1', label: 'Site', url: 'https://crimson.example.org/' }],
};

beforeEach(() => {
    resetFaceWorld();
    cache.clear();
    seedOrg(US, 'crimson', { name: 'Crimson Org', memberCount: 41 });
    seedSetting(US, 'brandingConfig', { name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png' });
});

/** Another org's page and card, seeded ahead of ours: a read or write not scoped to us meets them first. */
const seedTheirs = () => {
    seedOrg(orgId(2), 'bravo', { name: 'Bravo Org' });
    seedSetting(orgId(2), 'publicPageConfig', { ...PAGE, motto: 'Theirs' });
    return seedProfile(orgId(2), {
        display_name: 'Bravo Wing', description: 'Their words', focus_areas: ['Mining'], is_listed: true,
        logo_url: 'https://img.example.org/their-logo.png', banner_url: 'https://img.example.org/their-banner.png',
    });
};

describe('the public page reads Branding, never the profile', () => {
    it('an org with no profile row reads its page from Branding', async () => {
        seedTheirs();
        seedSetting(US, 'publicPageConfig', PAGE);
        const page = await getPublicPageData('crimson');
        expect(page).toMatchObject({
            enabled: true, org: { name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png' }, motto: 'We answer',
            blurb: 'Page words', tags: ['Salvage'], heroImageUrl: PAGE.heroImageUrl,
            links: [{ id: 'l1', label: 'Site', url: 'https://crimson.example.org/' }], memberCount: 41,
        });
        expect(page).not.toHaveProperty('faceFromProfile');
        expect(page).not.toHaveProperty('profileImageUrl');
        expect(await getPublicPageData('crimson', { preview: true })).not.toHaveProperty('faceFromProfile');
    });

    it('with a row that says otherwise, the page still reads Branding; the profile is never read', async () => {
        seedTheirs();
        seedSetting(US, 'publicPageConfig', PAGE);
        seedProfile(US, {
            display_name: 'Crimson Wing', description: 'Card words', focus_areas: ['Escort', 'Medical'], recruitment_status: 'Selective',
            logo_url: 'https://img.example.org/logo.png', banner_url: 'https://img.example.org/banner.png', is_listed: true,
        });
        const page = await getPublicPageData('crimson');
        expect(page).toMatchObject({
            org: { name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png' }, blurb: 'Page words', tags: ['Salvage'],
            heroImageUrl: PAGE.heroImageUrl, recruitment: null,
        });
        expect(face.store.calls.filter((c) => c.table === 'org_directory_profiles')).toEqual([]);
        // A profile that cannot be read no longer touches the page.
        face.failing.add('org_directory_profiles');
        cache.clear();
        await expect(getPublicPageData('crimson')).resolves.toMatchObject({ enabled: true });
    });

    it("the visitor's projection is exactly its keys (an allowlist, never a spread)", async () => {
        seedSetting(US, 'publicPageConfig', { ...PAGE, recruiting: 'Open', discordUrl: 'https://discord.gg/abc', aboutPlain: 'x', rev: 3 });
        const page = await getPublicPageData('crimson');
        expect(Object.keys(page!).sort()).toEqual([
            'answering', 'blurb', 'blurbHtml', 'enabled', 'events', 'founded', 'generalApply', 'heroImageUrl', 'links', 'memberCount', 'modules', 'motto',
            'notices', 'openings', 'org', 'purpose', 'recruitment', 'stats', 'tags',
        ]);
        const wire = JSON.stringify(page);
        for (const leak of ['aboutPlain', '"rev"', 'profileImageUrl', 'is_listed', 'isListed']) expect(wire, leak).not.toContain(leak);
    });

    it('the off door (the sign-in card) keeps its branding and carries no recruitment, banner or plate', async () => {
        seedSetting(US, 'publicPageConfig', { ...PAGE, enabled: false, recruiting: 'Open' });
        const off = await getPublicPageData('crimson');
        expect(off).toMatchObject({ enabled: false, org: { name: 'Crimson Ops' } });
        for (const k of ['recruitment', 'heroImageUrl', 'profileImageUrl']) expect(off).not.toHaveProperty(k);
    });

    it('the fold never lists: reading the page, previewing it and saving it write no profile row and list nobody', async () => {
        seedSetting(US, 'publicPageConfig', PAGE);
        await getPublicPageData('crimson');
        await getPublicPageData('crimson', { preview: true });
        await updatePublicPageConfig({ enabled: true, listed: false, purpose: 'presence' }, US);
        expect(writesTo('org_directory_profiles')).toEqual([]);
        expect(rows('org_directory_profiles')).toEqual([]);
    });
});
