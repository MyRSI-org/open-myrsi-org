// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The org's face for its own signed-in viewers
// =============================================================================
// The client's pages draw the face the org's public page draws: Branding alone, and the About as the door's own walker makes
// it. readOrgFace and the door read it through one function, so these pin the two as equal (the admin's preview is the door
// with its switch ignored), over the real lib/db/public.ts on a row store. Unlike the door, the face answers with the page
// off.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/db/duty', () => ({ getDutyReading: async () => ({ mode: 'off', unknown: false, onDutyCount: 0 }) }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetFaceWorld, face, seedOrg, seedProfile, seedSetting, rows, writesTo, US, orgId } = await import('./fixtures/faceWorld');
const { getPublicPageData, readOrgFace } = await import('../lib/db/public');
const { cache } = await import('../lib/cache');

const doc = (content: unknown[]) => JSON.stringify({ type: 'doc', content });
const ABOUT = doc([
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Who we are' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'We fly <every> night.' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Beacon on', marks: [{ type: 'bold' }] }] },
]);
const PAGE = {
    enabled: true, listed: false, purpose: 'client_services', motto: 'First in, last out.', blurb: ABOUT,
    tags: ['Search and rescue', 'Medical'], heroImageUrl: 'https://img.example.org/hero.png',
    modules: { stats: false, testimonials: false, services: false, links: false }, links: [], featuredTestimonialIds: [],
};
const PROFILE = {
    display_name: 'Meridian Wing', description: 'Card words', focus_areas: ['Escort'],
    logo_url: 'https://img.example.org/logo.png', banner_url: 'https://img.example.org/banner.png', is_listed: false,
};

beforeEach(() => {
    resetFaceWorld();
    cache.clear();
    seedOrg(US, 'meridian', { name: 'Meridian Org', memberCount: 12 });
    seedSetting(US, 'brandingConfig', { name: 'Meridian Rescue', iconUrl: 'https://img.example.org/icon.png' });
});

/** The door's face fields the client's pages draw, from the admin's preview (the door with its switch ignored). */
const doorFace = async () => {
    const page = await getPublicPageData('meridian', { preview: true }) as unknown as Record<string, unknown>;
    const org = page.org as { name: string; iconUrl: string };
    return {
        name: org.name, iconUrl: org.iconUrl, motto: page.motto, heroImageUrl: page.heroImageUrl,
    };
};

describe('readOrgFace: the face the door draws, for the org\'s own viewers', () => {
    it('Branding\'s name and logo and the page\'s tagline and banner, equal to the door\'s; never the About or the tags', async () => {
        seedSetting(US, 'publicPageConfig', PAGE);
        const mine = await readOrgFace(US);
        expect(mine).toEqual(await doorFace());
        expect(mine).toMatchObject({
            name: 'Meridian Rescue', iconUrl: 'https://img.example.org/icon.png', motto: 'First in, last out.',
            heroImageUrl: PAGE.heroImageUrl,
        });
        // The tags are the page's and other orgs', never the clients' (FIELD_AUDIENCES): the face does not carry them.
        expect(mine).not.toHaveProperty('tags');
        expect(JSON.stringify(mine)).not.toMatch(/Search and rescue|Medical/);
        // The About is the public page's alone: the face carries neither form of it.
        expect(mine).not.toHaveProperty('blurb');
        expect(mine).not.toHaveProperty('blurbHtml');
        expect(JSON.stringify(mine)).not.toMatch(/Who we are|every|Beacon on/);
        // The stored editor document never rides.
        expect(JSON.stringify(mine)).not.toContain('"type":"doc"');
    });

    it('a profile row is never read: the face stays Branding\'s, equal to the door\'s', async () => {
        seedSetting(US, 'publicPageConfig', PAGE);
        seedProfile(US, PROFILE);
        const mine = await readOrgFace(US);
        expect(mine).toEqual(await doorFace());
        expect(mine).toMatchObject({ name: 'Meridian Rescue', iconUrl: 'https://img.example.org/icon.png', heroImageUrl: PAGE.heroImageUrl });
        expect(JSON.stringify(mine)).not.toMatch(/Meridian Wing|Card words|banner\.png|logo\.png/);
        expect(mine).not.toHaveProperty('profileImageUrl');
    });

    it('It answers with the public page switched off, where the door shows strangers only the sign-in card', async () => {
        seedSetting(US, 'publicPageConfig', { ...PAGE, enabled: false });
        const off = await getPublicPageData('meridian');
        expect(off).toMatchObject({ enabled: false });
        expect(off).not.toHaveProperty('heroImageUrl');
        const mine = await readOrgFace(US);
        expect(mine).toEqual(await doorFace());
        expect(mine.heroImageUrl).toBe(PAGE.heroImageUrl);
        expect(mine).not.toHaveProperty('tags');
    });

    it('a legacy plain-text About does not ride either; an org with nothing set reads empty fields and its branding', async () => {
        seedSetting(US, 'publicPageConfig', { ...PAGE, blurb: 'We fly <b>every</b> night.' });
        expect(JSON.stringify(await readOrgFace(US))).not.toContain('every');
        resetFaceWorld();
        seedOrg(US, 'meridian');
        seedSetting(US, 'brandingConfig', { name: 'Meridian Rescue' });
        expect(await readOrgFace(US)).toEqual({
            name: 'Meridian Rescue', iconUrl: '', motto: '', heroImageUrl: '',
        });
    });

    it('reads its own org alone, and only reads: another org\'s page and profile never answer, no row is written', async () => {
        seedOrg(orgId(2), 'bravo');
        seedSetting(orgId(2), 'publicPageConfig', { ...PAGE, motto: 'Theirs' });
        seedSetting(orgId(2), 'brandingConfig', { name: 'Bravo' });
        seedProfile(orgId(2), { ...PROFILE, display_name: 'Bravo Wing' });
        seedSetting(US, 'publicPageConfig', PAGE);
        const mine = await readOrgFace(US);
        expect(mine.name).toBe('Meridian Rescue');
        expect(mine.motto).toBe('First in, last out.');
        expect(writesTo('org_directory_profiles')).toEqual([]);
        expect(rows('org_directory_profiles').filter((p) => p.organization_id === US)).toEqual([]);
    });

    it('a failed settings read fails the face, never an empty one; a failing profile table is never touched; no org is refused at once', async () => {
        seedSetting(US, 'publicPageConfig', PAGE);
        seedProfile(US, PROFILE);
        face.failing.add('org_directory_profiles');
        await expect(readOrgFace(US)).resolves.toMatchObject({ name: 'Meridian Rescue' });
        cache.clear();
        face.failing.add('settings');
        await expect(readOrgFace(US)).rejects.toThrow();
        await expect(readOrgFace('')).rejects.toThrow('readOrgFace: organizationId is required');
    });
});
