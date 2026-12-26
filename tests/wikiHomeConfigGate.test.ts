import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The home save (`admin:update_wiki_home_config` on wiki:edit_page, lib/db/system.ts updateWikiHomeConfig).
//   - every featured id and the Start here id it keeps is this org's page AND one the saver may read (the gate in SQL):
//     missing, another org's, unreadable and not-an-id answer ONE way (WIKI_HOME_PAGE_GONE_WORDS), nothing written;
//   - Start here is an onboarding page, asked only of a page the saver may read;
//   - a Start here the saver was never shown is kept when they leave it out or clear it, and its id sent back answers as
//     any page they may not read (so a guess of it is no oracle); one they may read, sent back as stored, is kept as it is;
//   - refused while the Wiki is off, nothing written.
// The Client belt (the action refused by the system Client ROLE ID whatever the role holds) is tests/wikiClientBelt.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U } from './fixtures/wikiWorldSeed';
import { updateWikiHomeConfig, WIKI_HOME_PAGE_GONE_WORDS, WIKI_START_HERE_TEMPLATE_WORDS, WIKI_OFF_WORDS } from '../lib/db/system';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

let org: string;
const FEATURED = [P.l3, P.open, P.alpha];
const fresh = (start?: string) => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org, { settings: [{ organization_id: org, key: 'wikiHomeConfig', value: { featuredPageIds: [...FEATURED], ...(start ? { startHerePageId: start } : {}) } }] }));
    h.world.tables.wiki_pages.find((p) => p.id === P.source)!.template = 'onboarding';
    h.world.tables.wiki_pages.find((p) => p.id === P.l3)!.template = 'onboarding';
};
beforeEach(() => fresh());
const stored = () => h.world.tables.settings.find((s) => s.organization_id === org && s.key === 'wikiHomeConfig')!.value as { featuredPageIds: string[]; startHerePageId?: string };
/** A level-1 editor holding no caveat: reads P.source (level 1) and P.open, never P.l3 or P.alpha. */
const LOW = () => viewer(org, { permissions: ['wiki:view', 'wiki:edit_page'] });
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, permissions: ['wiki:view', 'wiki:edit_page'] });
const said = (p: Promise<unknown>) => p.then(() => 'saved', (e: unknown) => `${(e as Error).constructor.name}: ${(e as Error).message}`);

describe('featured: every page the edit keeps is this org\'s and one the saver may read', () => {
    it('another org\'s, a missing, an unreadable page and a non-id are refused alike; nothing is written', async () => {
        const before = JSON.stringify(h.world.tables.settings);
        const answers = [];
        for (const id of [P.foreign, P.missing, P.l3, 'not-a-page-id', 42]) answers.push(await said(updateWikiHomeConfig({ featuredPageIds: [P.open, id as string] }, org, LOW())));
        expect(new Set(answers)).toEqual(new Set([`SecurityDenial: ${WIKI_HOME_PAGE_GONE_WORDS}`]));
        expect(JSON.stringify(h.world.tables.settings)).toBe(before);
    });

    it('a page the saver may read is taken; the pages they were never shown are kept after their list', async () => {
        expect(await said(updateWikiHomeConfig({ featuredPageIds: [P.source, P.open] }, org, LOW()))).toBe('saved');
        expect(stored().featuredPageIds).toEqual([P.source, P.open, P.l3, P.alpha]);
    });

    it('a save that names no featured list (an import\'s home config may not) keeps the stored one whole', async () => {
        expect(await said(updateWikiHomeConfig({ hideRecentlyUpdated: true }, org, LOW()))).toBe('saved');
        expect(stored().featuredPageIds).toEqual(FEATURED);
    });
});

describe('Start here: an onboarding page this org holds and the saver may read', () => {
    it('another org\'s, a missing and an unreadable page answer alike; a readable page that is not onboarding is refused in words', async () => {
        const answers = [];
        for (const id of [P.foreign, P.missing, P.l3, 'nope']) answers.push(await said(updateWikiHomeConfig({ startHerePageId: id }, org, LOW())));
        expect(new Set(answers)).toEqual(new Set([`SecurityDenial: ${WIKI_HOME_PAGE_GONE_WORDS}`]));
        expect(await said(updateWikiHomeConfig({ startHerePageId: P.open }, org, LOW()))).toBe(`Error: ${WIKI_START_HERE_TEMPLATE_WORDS}`);
        expect(stored().startHerePageId).toBeUndefined();
        expect(await said(updateWikiHomeConfig({ startHerePageId: P.source }, org, LOW()))).toBe('saved');
        expect(stored().startHerePageId).toBe(P.source);
    });

    it('one the saver was never shown is kept when left out or cleared; its id sent back answers as any unreadable page', async () => {
        fresh(P.l3);
        expect(await said(updateWikiHomeConfig({ featuredPageIds: [P.open] }, org, LOW()))).toBe('saved');
        expect(stored().startHerePageId).toBe(P.l3);
        expect(await said(updateWikiHomeConfig({ startHerePageId: null as unknown as string }, org, LOW()))).toBe('saved');
        expect(stored().startHerePageId).toBe(P.l3);
        const guessed = await said(updateWikiHomeConfig({ startHerePageId: P.l3 }, org, LOW()));
        const missing = await said(updateWikiHomeConfig({ startHerePageId: P.missing }, org, LOW()));
        expect(guessed).toBe(missing);
        expect(guessed).toBe(`SecurityDenial: ${WIKI_HOME_PAGE_GONE_WORDS}`);
        expect(stored().startHerePageId).toBe(P.l3);
    });

    it('one the saver may read, sent back as stored, is kept even if it is no longer onboarding; they may clear it', async () => {
        fresh(P.l3);
        h.world.tables.wiki_pages.find((p) => p.id === P.l3)!.template = 'plain';
        expect(await said(updateWikiHomeConfig({ startHerePageId: P.l3, featuredPageIds: [P.l3] }, org, HIGH()))).toBe('saved');
        expect(stored().startHerePageId).toBe(P.l3);
        expect(await said(updateWikiHomeConfig({ startHerePageId: null as unknown as string }, org, HIGH()))).toBe('saved');
        expect(stored().startHerePageId).toBeUndefined();
    });
});

describe('the Wiki switch', () => {
    it('with the Wiki off the save is refused in words and nothing is written', async () => {
        h.world.tables.organizations.find((o) => o.id === org)!.features = { wiki: { enabled: false } };
        const before = JSON.stringify(h.world.tables.settings);
        expect(await said(updateWikiHomeConfig({ featuredPageIds: [P.open] }, org, LOW()))).toBe(`Error: ${WIKI_OFF_WORDS}`);
        expect(JSON.stringify(h.world.tables.settings)).toBe(before);
    });
});

// The read is gated on wiki:view, the write on wiki:edit_page, and a saver is sent the config without the welcome (it
// rides the home's own read). A save writes only the keys it sends: a key it leaves out stays as stored, so a save of
// one field never wipes another.
describe('a save writes only the keys it sends', () => {
    const WELCOME = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello crew' }] }] };
    const seedWelcome = () => {
        const row = h.world.tables.settings.find((s) => s.organization_id === org && s.key === 'wikiHomeConfig')!;
        row.value = { featuredPageIds: [...FEATURED], welcomeContent: WELCOME, hideRecentlyUpdated: true };
    };
    const full = () => stored() as unknown as { welcomeContent?: unknown; hideRecentlyUpdated?: boolean; featuredPageIds?: string[] };

    it('a save of the featured list alone keeps the welcome and the display option as stored', async () => {
        seedWelcome();
        await updateWikiHomeConfig({ featuredPageIds: [P.open] }, org, LOW());
        expect(full().welcomeContent).toEqual(WELCOME);
        expect(full().hideRecentlyUpdated).toBe(true);
    });

    it('an editor holding wiki:edit_page without wiki:view, sent no config, saves one field and wipes nothing', async () => {
        seedWelcome();
        await updateWikiHomeConfig({ hideRecentlyUpdated: false }, org, viewer(org, { permissions: ['wiki:edit_page'] }));
        expect(full().welcomeContent).toEqual(WELCOME);
        expect(full().hideRecentlyUpdated).toBe(false);
        expect(full().featuredPageIds).toEqual(FEATURED);
    });

    it('a welcome sent replaces it; null clears it', async () => {
        seedWelcome();
        const next = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New words' }] }] };
        await updateWikiHomeConfig({ welcomeContent: next }, org, LOW());
        expect(JSON.stringify(full().welcomeContent)).toContain('New words');
        await updateWikiHomeConfig({ welcomeContent: null } as never, org, LOW());
        expect(full()).not.toHaveProperty('welcomeContent');
        expect(full().hideRecentlyUpdated).toBe(true);
    });

    it('the save tells an open home to read again: wiki_update with the home part, id-less', async () => {
        resetRealtimeCapture();
        await updateWikiHomeConfig({ hideRecentlyUpdated: false }, org, LOW());
        expect(capturedRealtimeSignals().filter((s) => s.event === 'wiki_update').map((s) => s.payload)).toEqual([{ part: 'home' }]);
    });
});
