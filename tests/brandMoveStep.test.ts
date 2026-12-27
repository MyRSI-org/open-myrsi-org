// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { brandingOneHomeStep } from '../lib/db/uplift/steps/brandingOneHome';
import { guardDb } from '../lib/db/uplift/context';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftOrg, StepOutcome } from '../lib/db/uplift/types';
import { moveRecordOf } from '../lib/brandIdentity';
import { makeRowStore, orgRow } from './fixtures/upliftRowStore';
import type { Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// Once per org, Branding wins every compared field; each change the profile said otherwise is recorded (old, kept, who saw it,
// whether Undo can put it back); the page's blob gains the tags, recruiting, the named links and the plain About; the clients'
// invite is cleared where it is the one invite; other orgs' copy is written (an unlisted row where there was none, the two
// switches never touched). brandingConfig is never written. The dry run counts in words, never values, with the three
// censuses. A re-run writes nothing; a `moving` record resumes from what it stored.
// =============================================================================

const US = '00000000-0000-4000-8000-0000000000f1';
const THEM = '00000000-0000-4000-8000-0000000000f2';
const PARTNER = '00000000-0000-4000-8000-0000000000f3';

const ABOUT_DOC = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'We fly together.' }] }] });
const BRANDING = { name: 'Crimson Ops', iconUrl: 'https://img.example.org/icon.png', dutyMode: 'elements', bootSoundUrl: 'https://snd.example.org/b.mp3', rev: 4 };
const PAGE = {
    enabled: true, listed: false, purpose: 'presence', motto: 'We answer', blurb: ABOUT_DOC, heroImageUrl: 'https://img.example.org/hero.png',
    tags: ['Salvage', ' salvage ', 'Medical'],
    links: [
        { id: 'l1', label: 'Our RSI page', url: 'https://robertsspaceindustries.com/orgs/CRMSN' },
        { id: 'l2', label: 'Forum', url: 'https://forum.example.org/' },
    ],
    modules: { stats: false, testimonials: false, services: false, links: true }, featuredTestimonialIds: [], rev: 2,
};
const PROFILE = {
    display_name: 'Crimson Wing', description: 'Old card words', logo_url: 'https://img.example.org/old-logo.png',
    banner_url: 'https://img.example.org/old-banner.png', focus_areas: ['Escort'], recruitment_status: 'Selective',
    discord_invite_url: 'https://discord.gg/crimson', rsi_org_url: null, is_listed: true, accepts_diplomatic_messages: true, member_count_display: 300,
};

function world(over: { page?: Row | null; profile?: Row | null; hero?: Row | null; move?: Row | null; pair?: boolean } = {}): RowStore {
    const settings: Row[] = [
        { organization_id: THEM, key: 'brandingConfig', value: { name: 'Theirs', rev: 1 } },
        { organization_id: THEM, key: 'publicPageConfig', value: { enabled: true, tags: ['Mining'], rev: 1 } },
        { organization_id: US, key: 'brandingConfig', value: { ...BRANDING } },
    ];
    const page = over.page === undefined ? PAGE : over.page;
    if (page) settings.push({ organization_id: US, key: 'publicPageConfig', value: structuredClone(page) });
    if (over.hero) settings.push({ organization_id: US, key: 'heroCardConfig', value: over.hero });
    if (over.move) settings.push({ organization_id: US, key: 'brandingMove', value: over.move });
    const profile = over.profile === undefined ? PROFILE : over.profile;
    return makeRowStore({
        organizations: [orgRow(US, 'crimson', { name: 'Crimson Account' }), orgRow(THEM, 'theirs'), orgRow(PARTNER, 'partner')],
        settings,
        org_directory_profiles: [
            { organization_id: THEM, display_name: 'Theirs', is_listed: true, focus_areas: ['Mining'] },
            ...(profile ? [{ organization_id: US, ...profile }] : []),
        ],
        org_alliances: over.pair === false ? [] : [{ id: 'p1', org_a_id: US, org_b_id: PARTNER, status: 'Active' }],
    });
}

const org: UpliftOrg = { id: US, slug: 'crimson', name: 'Crimson Account', suspended: false };
const read = (s: RowStore) => guardDb(s.client, 'read', 'test');
const write = (s: RowStore) => guardDb(s.client, 'step', 'test');
const plan = (s: RowStore) => brandingOneHomeStep.plan({ org, db: read(s) });
const apply = async (s: RowStore): Promise<StepOutcome> => brandingOneHomeStep.apply!({ org, db: read(s), write: write(s) }, await plan(s));
const blob = (s: RowStore, key: string, o = US) => s.tables.settings.find((r) => r.organization_id === o && r.key === key)?.value as Row | undefined;
const profile = (s: RowStore, o = US) => s.tables.org_directory_profiles.find((r) => r.organization_id === o);
const whats = (out: StepOutcome) => out.defaulted.map((d) => d.what);

describe('plan: in words, never values; writes nothing', () => {
    it('names every change, the cleaning, the carried values and the censuses', async () => {
        const s = world();
        const out = await plan(s);
        expect(s.writes()).toEqual([]);
        expect(whats(out)).toEqual(expect.arrayContaining([
            "the name other orgs saw replaced by Branding's",
            "the logo other orgs saw replaced by Branding's",
            "the banner other orgs saw replaced by Branding's",
            "the focus tags other orgs saw replaced by Branding's",
            'the Discord invite carried in from Our face',
            'a focus tag cleaned',
            "a RSI link lifted from the page's links into its own slot",
            'recruiting carried in from Our face',
            'the name partners see changes',
            // The address code (CRIMSON) gives way to the RSI id the lifted link names (CRMSN).
            'the code partners see changes',
        ]));
        expect(out.carried).toBe(2);
        expect(out.notices).toEqual([]);
        const text = JSON.stringify(out);
        for (const value of ['Crimson', 'old-logo', 'Old card words', 'Escort', 'discord.gg', 'CRMSN', 'Selective']) expect(text, value).not.toContain(value);
    });

    it("An unpublished page whose words the copy will carry, to a listed row or a live pair", async () => {
        expect(whats(await plan(world({ page: { ...PAGE, enabled: false } })))).toContain('words or pictures of an unpublished page now reach other orgs');
        expect(whats(await plan(world({ page: { ...PAGE, enabled: false }, profile: { ...PROFILE, is_listed: false }, pair: false }))))
            .not.toContain('words or pictures of an unpublished page now reach other orgs');
        expect(whats(await plan(world()))).not.toContain('words or pictures of an unpublished page now reach other orgs');
    });

    it('an org already moved plans that and nothing else', async () => {
        const s = world({ move: { version: 1, rev: 2, state: 'moved', rows: [], cleanedTags: [], target: null } });
        expect(whats(await plan(s))).toEqual(['Branding already moved']);
    });

    it('no row: the published page\'s own plate picture becomes the logo, with a way back for visitors', async () => {
        const s = world({ profile: null, page: { ...PAGE, profileImageUrl: 'https://img.example.org/plate.png' } });
        expect(whats(await plan(s))).toContain("the page's plate picture replaced by the logo");
    });
});

describe('apply', () => {
    it('Branding wins; the page gains the target; the copy is written; brandingConfig and the switches untouched', async () => {
        const s = world({ hero: { discordUrl: 'https://discord.gg/crimson', backgroundImageUrl: '/bg.png' } });
        await apply(s);
        expect(blob(s, 'brandingConfig')).toEqual(BRANDING);
        expect(s.writes().some((c) => c.table === 'settings' && (c.rows ?? []).some((r) => r.key === 'brandingConfig'))).toBe(false);
        expect(blob(s, 'publicPageConfig')).toMatchObject({
            enabled: true, motto: 'We answer', blurb: ABOUT_DOC, tags: ['Salvage', 'Medical'], recruiting: 'Selective',
            discordUrl: 'https://discord.gg/crimson', rsiUrl: 'https://robertsspaceindustries.com/orgs/CRMSN',
            links: [{ id: 'l2', label: 'Forum', url: 'https://forum.example.org/' }], aboutPlain: 'We fly together.', rev: 3,
        });
        // The clients' invite was the one invite: cleared, the rest of the card kept.
        expect(blob(s, 'heroCardConfig')).toEqual({ discordUrl: '', backgroundImageUrl: '/bg.png' });
        expect(profile(s)).toMatchObject({
            display_name: 'Crimson Ops',
            logo_url: 'https://img.example.org/icon.png', banner_url: 'https://img.example.org/hero.png',
            description: 'We fly together.', focus_areas: ['Salvage', 'Medical'], recruitment_status: 'Selective',
            is_listed: true, accepts_diplomatic_messages: true, member_count_display: 300,
        });
        const record = moveRecordOf(blob(s, 'brandingMove'));
        expect(record).toMatchObject({ state: 'moved', hadRow: true, dismissedAt: null });
        expect(record!.rows.map((r) => r.field)).toEqual(['name', 'logo', 'banner', 'about', 'tags', 'discord']);
        expect(record!.rows.find((r) => r.field === 'name')).toMatchObject({ kind: 'replaced', old: 'Crimson Wing', kept: 'Crimson Ops', undoable: true });
        expect(record!.cleanedTags.length).toBeGreaterThan(0);
    });

    it('an unpublished page, no client invite, the Discord invite only on Our face: recorded for clients, said in the dry run', async () => {
        const s = world({ page: { ...PAGE, enabled: false } });
        const planned = await plan(s);
        expect(whats(planned)).toEqual(expect.arrayContaining([
            'the Discord invite carried in from Our face',
            'a Discord invite clients never had now reaches them',
        ]));
        expect(planned.carried).toBe(2);
        await apply(s);
        const record = moveRecordOf(blob(s, 'brandingMove'));
        expect(record!.rows.find((r) => r.field === 'discord')).toMatchObject({ kind: 'carried', old: 'https://discord.gg/crimson', audiences: ['clients'] });
        expect(blob(s, 'publicPageConfig')).toMatchObject({ discordUrl: 'https://discord.gg/crimson' });
    });

    it('a client invite of their own: the carried invite does not reach clients, and the census says nothing of them', async () => {
        const s = world({ page: { ...PAGE, enabled: false }, hero: { discordUrl: 'https://discord.gg/clients' } });
        expect(whats(await plan(s))).not.toContain('a Discord invite clients never had now reaches them');
        await apply(s);
        // Nobody saw it change: an unpublished page, and clients keep their own invite.
        expect(moveRecordOf(blob(s, 'brandingMove'))!.rows.find((r) => r.field === 'discord')).toBeUndefined();
    });

    it('every statement names our org: another org\'s blobs and card are byte-unchanged', async () => {
        const s = world();
        const before = JSON.stringify([blob(s, 'brandingConfig', THEM), blob(s, 'publicPageConfig', THEM), profile(s, THEM)]);
        await apply(s);
        expect(JSON.stringify([blob(s, 'brandingConfig', THEM), blob(s, 'publicPageConfig', THEM), profile(s, THEM)])).toBe(before);
        for (const c of s.writes()) {
            const scoped = c.preds.some((p) => p.col === 'organization_id' && p.val === US)
                || (c.rows ?? []).every((r) => r.organization_id === US);
            expect(scoped, `${c.verb} ${c.table}`).toBe(true);
        }
    });

    it('no row: an unlisted row is made from the blobs; nothing to record closes the record at once', async () => {
        const s = world({ profile: null, page: { ...PAGE, tags: ['Salvage'], links: [] } });
        await apply(s);
        expect(profile(s)).toMatchObject({ display_name: 'Crimson Ops', is_listed: false, focus_areas: ['Salvage'] });
        expect(profile(s)).not.toHaveProperty('accepts_diplomatic_messages');
        const record = moveRecordOf(blob(s, 'brandingMove'));
        expect(record).toMatchObject({ state: 'moved', hadRow: false, rows: [] });
        expect(record!.dismissedAt).not.toBeNull();
    });

    it('a re-run writes nothing', async () => {
        const s = world();
        await apply(s);
        const writes = s.writes().length;
        expect(whats(await apply(s))).toEqual(['Branding already moved']);
        expect(s.writes().length).toBe(writes);
    });

    it('a `moving` record resumes from what it stored, never a new diff (the profile may already hold the copy)', async () => {
        const stored = {
            version: 1, rev: 1, state: 'moving', startedAt: '2026-12-08T09:00:00.000Z', movedAt: null, dismissedAt: null, hadRow: true,
            rows: [{ field: 'name', kind: 'replaced', old: 'The very old name', kept: 'Crimson Ops', audiences: ['others'], undoable: true, undoneAt: null }],
            cleanedTags: [], target: { tags: ['Salvage'], recruiting: 'Open', discordUrl: '', rsiUrl: '', links: [], aboutPlain: 'Stored words', clearClientInvite: false, lifted: [] },
        };
        // The profile already holds the copy (a run stopped after writing it).
        const s = world({ move: stored, profile: { ...PROFILE, display_name: 'Crimson Ops' } });
        await apply(s);
        const record = moveRecordOf(blob(s, 'brandingMove'));
        expect(record).toMatchObject({ state: 'moved' });
        expect(record!.rows).toEqual([expect.objectContaining({ field: 'name', old: 'The very old name' })]);
        expect(blob(s, 'publicPageConfig')).toMatchObject({ tags: ['Salvage'], recruiting: 'Open', aboutPlain: 'Stored words' });
    });

    it('the page moved during the run: refused in words, the record left moving for a re-run', async () => {
        const s = world();
        let bumped = false;
        s.fail = (call) => {
            if (!bumped && call.table === 'settings' && call.verb === 'update' && call.preds.some((p) => p.val === 'publicPageConfig')) {
                bumped = true;
                const row = s.tables.settings.find((r) => r.organization_id === US && r.key === 'publicPageConfig')!;
                row.value = { ...(row.value as Row), motto: 'Saved meanwhile', rev: 9 };
            }
            return null;
        };
        const err = await apply(s).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(UpliftStepError);
        expect((err as Error).message).toBe('the public page config moved during the run; a re-run finishes this');
        expect(moveRecordOf(blob(s, 'brandingMove'))).toMatchObject({ state: 'moving' });
        expect(blob(s, 'publicPageConfig')).toMatchObject({ motto: 'Saved meanwhile' });
        // The re-run finishes it over what the other save wrote.
        s.fail = () => null;
        await apply(s);
        expect(blob(s, 'publicPageConfig')).toMatchObject({ motto: 'Saved meanwhile', tags: ['Salvage', 'Medical'] });
        expect(moveRecordOf(blob(s, 'brandingMove'))).toMatchObject({ state: 'moved' });
    });
});
