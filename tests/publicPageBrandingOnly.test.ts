// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The public page draws Branding alone, with a profile row present or not. About keeps its formatting (035's fold had
// flattened it to the profile's plain text), the tags show, the banner and the logo are never blanked by a profile row, the
// plate image is gone, recruiting is Branding's, and Elsewhere is the named links then the more links.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/db/duty', () => ({ getDutyReading: async () => ({ mode: 'off', unknown: false, onDutyCount: 0 }) }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetFaceWorld, seedOrg, seedProfile, seedSetting, US } = await import('./fixtures/faceWorld');
const { getPublicPageData } = await import('../lib/db/public');
const { cache } = await import('../lib/cache');

const ABOUT = JSON.stringify({ type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'We fly ' }, { type: 'text', text: 'together', marks: [{ type: 'bold' }] }] },
] });
const PAGE = {
    enabled: true, purpose: 'presence', motto: 'We answer', blurb: ABOUT, aboutPlain: 'We fly together', tags: ['Salvage', 'Medical'],
    heroImageUrl: 'https://img.example.org/hero.png', recruiting: 'Selective',
    discordUrl: 'https://discord.gg/crimson', rsiUrl: 'https://robertsspaceindustries.com/orgs/CRIMSON', websiteUrl: 'https://crimson.example.org/',
    links: [{ id: 'm1', label: 'Forum', url: 'https://forum.example.org/' }],
    modules: { stats: false, testimonials: false, services: false, links: true },
};

beforeEach(() => {
    resetFaceWorld();
    cache.clear();
    seedOrg(US, 'crimson', { name: 'Crimson Account' });
    seedSetting(US, 'brandingConfig', { name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png' });
    seedSetting(US, 'publicPageConfig', PAGE);
    // A profile row whose stale face says otherwise: never read by the page.
    seedProfile(US, { display_name: 'Old Face', description: 'Flat words', focus_areas: [], logo_url: null, banner_url: null, recruitment_status: 'Closed' });
});

describe('the public page from Branding alone', () => {
    it('About keeps its formatting; the plain words ride only as the server copy', async () => {
        const page = await getPublicPageData('crimson');
        expect(page).toMatchObject({ enabled: true, blurb: '' });
        expect(String((page as { blurbHtml?: string }).blurbHtml)).toMatch(/<strong>together<\/strong>/);
        expect(JSON.stringify(page)).not.toContain('Flat words');
    });

    it('the name, logo, tags and banner are Branding\'s; no plate, no faceFromProfile', async () => {
        const page = await getPublicPageData('crimson', { preview: true });
        expect(page).toMatchObject({
            org: { name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png' }, tags: ['Salvage', 'Medical'],
            heroImageUrl: 'https://img.example.org/hero.png',
        });
        expect(page).not.toHaveProperty('profileImageUrl');
        expect(page).not.toHaveProperty('faceFromProfile');
    });

    it('recruitment is Branding\'s recruiting; not said is no chip', async () => {
        expect(await getPublicPageData('crimson')).toMatchObject({ recruitment: 'Selective' });
        cache.clear();
        resetFaceWorld();
        seedOrg(US, 'crimson');
        seedSetting(US, 'brandingConfig', { name: 'Crimson Ops' });
        seedSetting(US, 'publicPageConfig', { ...PAGE, recruiting: null });
        expect(await getPublicPageData('crimson')).toMatchObject({ recruitment: null });
    });

    it('Elsewhere is Discord, the RSI org page and the website, then the more links', async () => {
        const page = await getPublicPageData('crimson');
        expect((page as { links: Array<{ id: string; label: string; url: string }> }).links).toEqual([
            expect.objectContaining({ id: 'brand-discord', label: 'Discord', url: 'https://discord.gg/crimson' }),
            expect.objectContaining({ id: 'brand-rsi', label: 'RSI org page', url: 'https://robertsspaceindustries.com/orgs/CRIMSON' }),
            expect.objectContaining({ id: 'brand-website', label: 'Website', url: 'https://crimson.example.org/' }),
            { id: 'm1', label: 'Forum', url: 'https://forum.example.org/' },
        ]);
    });
});
