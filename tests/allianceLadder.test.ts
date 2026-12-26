// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// =============================================================================
// Unlisted, listed to other orgs, public on the open web. The public rung's switch is refused over an unlisted card; unlisting
// while public steps both down in one act; every ladder write (and an org delete) drops every /orgs listing on the process
// that took it. Our face's read names each rung's state and each toggle's consequence with exact counts; a failed count is no
// answer. Our face writes the two switches alone, and the page's own save sends its switches without the identity, which
// Branding › Identity alone writes.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/faceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/faceWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db/alliances/gone.js', () => ({ allianceOrgGone: async () => undefined }));
vi.mock('../lib/db/marketplace/gone.js', () => ({ marketplaceOrgGone: async () => undefined }));
vi.mock('../lib/db/marketplace/clock.js', () => ({ dropMarketplaceOrphans: async () => undefined }));
vi.mock('../lib/storage.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/storage')>()), purgeOrgMediaPrefix: async () => undefined }));

const { resetFaceWorld, face, rows, seedOrg, seedProfile, seedSetting, seedPair, writesTo, orgId, US } = await import('./fixtures/faceWorld');
const { readOurFace, saveOurFace } = await import('../lib/db/alliances/profile');
const { updatePublicPageConfig, deleteOrganization } = await import('../lib/db/system');
const { publicOrgsCacheKey, publicPageCacheKey } = await import('../lib/db/publicCaches');
const { cache } = await import('../lib/cache');
const { rungOf, publicBlockOf, typedCountLine, faceConsequences } = await import('../lib/allianceFace');
const { ALLIANCE_WORDS } = await import('../lib/alliances');
const { fullPermissionMap } = await import('../api/services');
const { SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE, SUBSET_DENIED_TO_CLIENTS } = await import('../api/query');

const PAGE_ON = { enabled: true, listed: false, purpose: 'presence', motto: 'We answer' };
/** The page tab's switches, as its save sends them (the identity is Branding's). */
const SWITCHES = { enabled: true, listed: false, purpose: 'presence' };
const MOVED = { version: 1, rev: 1, state: 'moved', startedAt: null, movedAt: '2026-12-08T10:00:00.000Z', dismissedAt: '2026-12-08T10:00:00.000Z', hadRow: true, rows: [], cleanedTags: [], target: null };
const page = () => rows('settings').find((s) => s.organization_id === US && s.key === 'publicPageConfig')?.value as Record<string, unknown> | undefined;
const card = () => rows('org_directory_profiles').find((p) => p.organization_id === US);
/** Another org's page and card, copied: a write of ours must leave both byte-unchanged. */
const theirs = () => structuredClone({
    page: rows('settings').find((s) => s.organization_id === orgId(2) && s.key === 'publicPageConfig'),
    card: rows('org_directory_profiles').find((p) => p.organization_id === orgId(2)),
});

beforeEach(() => {
    resetFaceWorld();
    cache.clear();
    seedOrg(US, 'crimson', { name: 'Crimson Org', memberCount: 200 });
    seedSetting(US, 'brandingMove', { ...MOVED });
    // Around us: three listed orgs (two recruiting Open), one unlisted; two live relationships, a waiting one, an ended one.
    for (const [n, listed, recruitment] of [[2, true, 'Open'], [3, true, 'Open'], [4, true, 'Closed'], [5, false, 'Open']] as const) {
        seedOrg(orgId(n), `org${n}`);
        seedProfile(orgId(n), { is_listed: listed, recruitment_status: recruitment });
    }
    seedPair(US, orgId(2), 'Active');
    seedPair(orgId(3), US, 'Active', { type: 'Rivalry' });
    seedPair(US, orgId(4), 'Pending');
    seedPair(US, orgId(5), 'Dissolved');
    // Another org on the public rung, its page seeded ahead of ours: a read or write not scoped to us meets it first.
    seedSetting(orgId(2), 'publicPageConfig', { enabled: true, listed: true, purpose: 'presence', motto: 'Theirs' });
});

describe('the three rungs (pure)', () => {
    it.each([
        [{ listed: false, pagePublished: false, pageListed: false }, 'unlisted', 'PUBLIC_NEEDS_CARD'],
        [{ listed: false, pagePublished: true, pageListed: true }, 'unlisted', 'PUBLIC_NEEDS_CARD'],
        [{ listed: true, pagePublished: false, pageListed: false }, 'listed', null],
        [{ listed: true, pagePublished: true, pageListed: false }, 'listed', null],
        [{ listed: true, pagePublished: true, pageListed: true }, 'public', null],
        // The page off never stops the public rung. Mutant: `f.pagePublished &&` back in rungOf reads this 'listed'.
        [{ listed: true, pagePublished: false, pageListed: true }, 'public', null],
    ] as const)('%o stands on %s (blocked by %s)', (facts, rung, block) => {
        expect(rungOf(facts)).toBe(rung);
        expect(publicBlockOf(facts)).toBe(block);
    });

    // The sentence beside the Listed switch names the open web exactly when pressing it moves us on or off it, and the
    // public line never tells an org whose page is listed to list its page.
    const all = [false, true].flatMap((listed) => [false, true].flatMap((pagePublished) => [false, true].map((pageListed) => ({ listed, pagePublished, pageListed }))));
    it.each(all)('%o: the Listed line names /orgs only when the switch moves us on or off it', (facts) => {
        const c = faceConsequences({ ...facts, acceptsApproaches: false }, { listedOthers: 3, recruitingOthers: 2, partners: 2 }, {
            PUBLIC_NEEDS_CARD: ALLIANCE_WORDS.PUBLIC_NEEDS_CARD.words,
        });
        const moves = rungOf(facts) === 'public' || rungOf({ ...facts, listed: !facts.listed }) === 'public';
        expect(c.listing.includes('the open web')).toBe(moves);
        if (facts.pageListed) expect(c.public).not.toMatch(/before listing/);
        // No line ever sends the org to publish its page for /orgs.
        expect(`${c.listing} ${c.public}`).not.toMatch(/publish|page on|public page listed/i);
    });
});

describe('Our face\'s read: each rung\'s state and each toggle\'s consequence, counted', () => {
    it('nothing saved: our org\'s name, unlisted, the public rung waiting on the card; exact counts in the words', async () => {
        const r = await readOurFace(US);
        expect(r).toMatchObject({
            saved: false, face: { displayName: 'Crimson Org', recruitment: null, acceptsApproaches: false }, memberCount: 200,
            ladder: { rung: 'unlisted', listed: false, pagePublished: false, pageListed: false, publicBlock: 'PUBLIC_NEEDS_CARD' },
            counts: { listedOthers: 3, recruitingOthers: 2, partners: 2 }, typedCountLine: null, slug: 'crimson',
        });
        expect(r.consequences).toEqual({
            listing: 'Listing puts you beside 3 other orgs and lets you send and receive alliance requests.',
            recruiting: 'Open puts you in the recruiting filter: 2 other orgs are in it.',
            approaches: 'Only orgs you have an alliance with can write to you.',
            public: ALLIANCE_WORDS.PUBLIC_NEEDS_CARD.words,
            save: '2 partners see this.',
        });
    });

    it('public: listed, the page published and listed; unlisting is said to take us off the open web', async () => {
        seedProfile(US, { is_listed: true, accepts_diplomatic_messages: true, recruitment_status: 'Open' });
        seedSetting(US, 'publicPageConfig', { ...PAGE_ON, listed: true });
        const r = await readOurFace(US);
        expect(r.ladder).toMatchObject({ rung: 'public', publicBlock: null });
        expect(r.counts).toEqual({ listedOthers: 3, recruitingOthers: 2, partners: 2 });
        expect(r.consequences).toMatchObject({
            listing: 'You are listed beside 3 other orgs. Unlisting stops alliance requests both ways and takes you off the open web.',
            approaches: 'Orgs you have no alliance with may write to you, once a day each.',
            public: 'Anyone on the web can find you at the open web.',
            save: '2 partners see this, and anyone who opens your public page.',
        });
    });

    it('listed with the page published but not listed: the public rung is the page\'s own switch', async () => {
        seedProfile(US, { is_listed: true });
        seedSetting(US, 'publicPageConfig', PAGE_ON);
        const r = await readOurFace(US);
        expect(r.ladder).toMatchObject({ rung: 'listed', publicBlock: null });
        expect(r.consequences.public).toBe('Your card is not on the open web.');
    });

    it('a page an upgrade left listed over an unlisted card is not public; both lines say listing the card puts us on /orgs, and it does', async () => {
        seedProfile(US, { is_listed: false });
        seedSetting(US, 'publicPageConfig', { ...PAGE_ON, listed: true });
        const r = await readOurFace(US);
        expect(r.ladder).toMatchObject({ rung: 'unlisted', pageListed: true, publicBlock: 'PUBLIC_NEEDS_CARD' });
        expect(r.consequences).toMatchObject({
            listing: 'Listing puts you beside 3 other orgs, lets you send and receive alliance requests and puts you on the open web.',
            public: 'Listed on the open web is on in Branding. Listing your card puts you there.',
        });
        await saveOurFace({ isListed: true }, US);
        expect((await readOurFace(US)).ladder.rung).toBe('public');
    });

    // The page is no rung. Listed with the page off over an unlisted card, the card is the last rung, and listing it puts the
    // org on /orgs with no page. Mutant: `f.pagePublished &&` back in rungOf or in cardIsLastRung, or `published &&` back in
    // readPageSwitches, reads the old words and the rung 'listed'.
    it('the page listed but unpublished over an unlisted card: the card is the last rung, and listing it puts us on /orgs', async () => {
        seedProfile(US, { is_listed: false });
        seedSetting(US, 'publicPageConfig', { ...PAGE_ON, enabled: false, listed: true });
        const r = await readOurFace(US);
        expect(r.ladder).toMatchObject({ rung: 'unlisted', pagePublished: false, pageListed: true, publicBlock: 'PUBLIC_NEEDS_CARD' });
        expect(r.consequences.public).toBe('Listed on the open web is on in Branding. Listing your card puts you there.');
        expect(r.consequences.listing).toBe('Listing puts you beside 3 other orgs, lets you send and receive alliance requests and puts you on the open web.');
        await saveOurFace({ isListed: true }, US);
        const after = await readOurFace(US);
        expect(after.ladder).toMatchObject({ rung: 'public', pagePublished: false, publicBlock: null });
        expect(after.consequences).toMatchObject({
            public: 'Anyone on the web can find you at the open web.',
            listing: 'You are listed beside 3 other orgs. Unlisting stops alliance requests both ways and takes you off the open web.',
            save: '2 partners see this, and anyone on the open web.',
        });
    });

    it('the count is the roster\'s; a typed count more than 20 % out is said once in \'s words', async () => {
        seedProfile(US, { member_count_display: 300 });
        expect((await readOurFace(US)).typedCountLine).toBe('Your directory said 300; your roster says 200.');
        expect(typedCountLine(220, 200)).toBeNull();
        expect(typedCountLine(0, 200)).toBeNull();
        expect(typedCountLine(5, 0)).toBe('Your directory said 5; your roster says 0.');
        expect(typedCountLine(300, null)).toBeNull();
    });

    it('a failed count is no answer: the read throws rather than draw 0', async () => {
        face.failing.add('org_alliances');
        await expect(readOurFace(US)).rejects.toThrow();
    });
});

describe('the public rung\'s step (the page\'s own Listed switch)', () => {
    it('is refused in words over an unlisted card, and nothing is written', async () => {
        seedProfile(US, { is_listed: false });
        seedSetting(US, 'publicPageConfig', PAGE_ON);
        const refused = await updatePublicPageConfig({ ...PAGE_ON, listed: true }, US).catch((e: unknown) => e);
        expect(refused).toMatchObject({ clientCode: 'PUBLIC_NEEDS_CARD', httpStatus: 409, message: ALLIANCE_WORDS.PUBLIC_NEEDS_CARD.words });
        expect(page()?.listed).toBe(false);
        expect(writesTo('settings')).toEqual([]);
    });

    it('with no card at all it is refused the same way', async () => {
        await expect(updatePublicPageConfig({ ...SWITCHES, listed: true }, US)).rejects.toMatchObject({ clientCode: 'PUBLIC_NEEDS_CARD' });
    });

    // Listed with the page off is stored and stays through the page's own switch. Mutant: `enabled &&` back in
    // updatePublicPageConfig stores listed false.
    it('with the page off, Listed is written and kept; turning the page off leaves it; the card rule still holds', async () => {
        seedProfile(US, { is_listed: true });
        await updatePublicPageConfig({ enabled: false, listed: true }, US);
        expect(page()).toMatchObject({ enabled: false, listed: true });
        await updatePublicPageConfig({ enabled: true }, US);
        await updatePublicPageConfig({ enabled: false }, US);
        expect(page()).toMatchObject({ enabled: false, listed: true });
        card()!.is_listed = false;
        await updatePublicPageConfig({ listed: false }, US);
        await expect(updatePublicPageConfig({ listed: true }, US)).rejects.toMatchObject({ clientCode: 'PUBLIC_NEEDS_CARD' });
        expect(page()).toMatchObject({ enabled: false, listed: false });
    });

    it('goes through over a listed card; a page already listed keeps saving; turning it off is always open', async () => {
        seedProfile(US, { is_listed: true });
        await updatePublicPageConfig({ ...SWITCHES, listed: true }, US);
        expect(page()?.listed).toBe(true);
        card()!.is_listed = false;
        await updatePublicPageConfig({ ...SWITCHES, listed: true, purpose: 'recruiting' }, US);
        expect(page()).toMatchObject({ listed: true, purpose: 'recruiting' });
        await updatePublicPageConfig({ ...SWITCHES, listed: false }, US);
        expect(page()?.listed).toBe(false);
    });
});

describe('one tap back down', () => {
    it('unlisting the card while public steps the page\'s listing down in the same act, the rest of the page kept', async () => {
        seedProfile(US, { is_listed: true });
        seedSetting(US, 'publicPageConfig', { ...PAGE_ON, listed: true });
        const before = theirs();
        const saved = await saveOurFace({ isListed: false }, US);
        expect(saved).toEqual({ firstSave: false, listed: false, steppedDownPublic: true });
        expect(theirs()).toEqual(before);
        expect(page()).toMatchObject({ enabled: true, listed: false, motto: 'We answer', purpose: 'presence' });
        expect(card()?.is_listed).toBe(false);
        // Members told (the page's step and the card's), our channel `profile`, and each live partner `partner_face`
        // (an org whose request waits sees our card only while it is listed).
        expect(face.broadcasts.filter((b) => b.org === US).map((b) => b.event)).toEqual(['settings_update', 'settings_update', 'alliance_update']);
        expect(face.broadcasts.filter((b) => b.org !== US).map((b) => b.org).sort()).toEqual([orgId(2), orgId(3), orgId(4)].sort());
    });

    it('unlisting a card that was not public leaves the page alone; so does saving an unlisted card under a listed page', async () => {
        seedProfile(US, { is_listed: true });
        seedSetting(US, 'publicPageConfig', PAGE_ON);
        expect(await saveOurFace({ isListed: false }, US)).toMatchObject({ steppedDownPublic: false });
        page()!.listed = true;
        expect(await saveOurFace({ isListed: false }, US)).toMatchObject({ steppedDownPublic: false });
        expect(page()?.listed).toBe(true);
        expect(writesTo('settings')).toEqual([]);
    });

    // The step down is the one face save the plan lock lets through, so it writes the switch alone; no first row is made, the
    // approaches move only off. A face field sent with it is refused in words before anything is written (Our face edits no
    // face any more). Mutant: the isFaceTakeDown branch dropped makes the first row.
    it('the step down writes the switch alone: a face field sent with it refused, never a first row', async () => {
        seedProfile(US, { is_listed: true, display_name: 'Crimson Wing', description: 'Saved words', accepts_diplomatic_messages: true });
        seedSetting(US, 'publicPageConfig', { ...PAGE_ON, listed: true });
        await expect(saveOurFace({ displayName: 'Edited under the lock', isListed: false } as never, US)).rejects.toThrow(/Admin console › Branding/);
        expect(writesTo('org_directory_profiles')).toEqual([]);
        expect(writesTo('settings')).toEqual([]);
        const saved = await saveOurFace({ isListed: false, acceptsDiplomaticMessages: true }, US);
        expect(saved).toEqual({ firstSave: false, listed: false, steppedDownPublic: true });
        expect(card()).toMatchObject({ is_listed: false, display_name: 'Crimson Wing', description: 'Saved words', accepts_diplomatic_messages: true });
        expect(page()?.listed).toBe(false);
        for (const call of writesTo('org_directory_profiles')) {
            for (const r of call.rows ?? []) expect(Object.keys(r).sort()).toEqual(['is_listed', 'updated_at']);
        }
        await saveOurFace({ isListed: false, acceptsDiplomaticMessages: false }, US);
        expect(card()).toMatchObject({ display_name: 'Crimson Wing', accepts_diplomatic_messages: false });

        resetFaceWorld();
        seedOrg(US, 'crimson', { name: 'Crimson Org' });
        expect(await saveOurFace({ isListed: false }, US)).toEqual({ firstSave: false, listed: false, steppedDownPublic: false });
        expect(card()).toBeUndefined();
        expect(writesTo('org_directory_profiles')).toEqual([]);
    });
});

describe('every ladder write drops every /orgs listing on this process', () => {
    const cached = () => {
        cache.set(publicOrgsCacheKey('all'), { stale: true }, 60_000);
        cache.set(publicOrgsCacheKey('recruiting'), { stale: true }, 60_000);
    };
    const gone = () => cache.get(publicOrgsCacheKey('all')) === undefined && cache.get(publicOrgsCacheKey('recruiting')) === undefined;

    it('a page save (either switch)', async () => {
        cached();
        await updatePublicPageConfig({ ...SWITCHES, listed: false }, US);
        expect(gone()).toBe(true);
    });

    it('Listed written with the page off', async () => {
        seedProfile(US, { is_listed: true });
        cached();
        await updatePublicPageConfig({ listed: true }, US);
        expect(page()).toMatchObject({ listed: true });
        expect(page()?.enabled).not.toBe(true);
        expect(gone()).toBe(true);
    });

    it('a step down from Our face', async () => {
        seedProfile(US, { is_listed: true });
        seedSetting(US, 'publicPageConfig', { ...PAGE_ON, listed: true });
        cached();
        await saveOurFace({ isListed: false }, US);
        expect(gone()).toBe(true);
    });

    it('a step down whose card write then fails: the page is already off, so they are dropped all the same', async () => {
        seedProfile(US, { is_listed: true });
        seedSetting(US, 'publicPageConfig', { ...PAGE_ON, listed: true });
        cached();
        cache.set(publicPageCacheKey(US), { stale: true }, 60_000);
        face.store.fail = (call) => (call.table === 'org_directory_profiles' && call.verb === 'update' ? { code: 'XX000', message: 'the write failed' } : null);
        await expect(saveOurFace({ isListed: false }, US)).rejects.toThrow();
        expect(page()?.listed).toBe(false);
        expect(card()?.is_listed).toBe(true);
        expect(gone()).toBe(true);
        expect(cache.get(publicPageCacheKey(US))).toBeUndefined();
    });

    it('an org delete', async () => {
        cached();
        await deleteOrganization(orgId(4));
        expect(gone()).toBe(true);
    });
});
