import { describe, it, expect, vi, beforeEach } from 'vitest';

// getPublicPageData is the UNAUTHENTICATED tenant-public landing read. This suite
// pins the contracts so a later refactor cannot silently re-open them.
//
//   (a) a suspended OR deleted org serves NOTHING (null) regardless of config —
//       resolveSlugToOrg must short-circuit before the page is built; (b) when
//       publicPageConfig.enabled !== true (missing / false / malformed) the function
//       returns the OFF projection; EXACTLY four keys (the name and mark, the motto and
//       the notices) and nothing the org wrote for the page-on mode, its hero and
//       profile image links included; (c) for an enabled, active org the returned object
//       is EXACTLY the allowlisted public shape; no member/user/secret-ish field leaks
//       even when the mocked org row and settings blob are stuffed with extra columns;
//       no member's name and no internal targeting on a notice, the two policy bits
//       `listed` / `referral` only on the PREVIEW, and the duty MODE read from the
//       two-key settings read the build already holds; the board is never asked when
//       duty is off, and asked with the mode in hand otherwise.
//
// Mocking: the reads go through a table-aware row-store stub on `supabase.from(table)`
// (organizations → the one org row; announcements / hr_job_postings / service_requests →
// lists), `getPublicSettings(orgId)` (system.js — the non-decrypting, two-key reader the
// public path uses instead of the secret-decrypting getAllSettings) and getDutyReading
// (duty.js — THE one on-duty reading). The real tiptap sanitizer runs (pure, no network).

const h = vi.hoisted(() => ({
    // The single org row resolveSlugToOrg's maybeSingle() resolves to. `null`
    // simulates an unknown slug.
    orgRow: null as Record<string, unknown> | null,
    // What getPublicSettings(orgId) returns.
    settings: {} as Record<string, unknown>,
    // List tables the projection reads.
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    // Records the columns every read asks for, by table, so we can assert the reads
    // stay minimal.
    selectArgs: [] as Array<{ table: string; cols: string }>,
    duty: { mode: 'availability', onDutyCount: 0 } as { mode: string; onDutyCount: number; unknown?: true },
    /** Every getDutyReading call, as made. */
    dutyCalls: [] as Array<unknown[]>,
}));

vi.mock('../lib/db/common', () => {
    const from = (table: string) => {
        const b: any = {};
        const chain = () => b;
        b.select = (cols: string) => { h.selectArgs.push({ table, cols }); return b; };
        for (const m of ['eq', 'not', 'gte', 'contains', 'order', 'limit', 'in', 'or']) b[m] = chain;
        b.maybeSingle = async () => ({ data: table === 'organizations' ? h.orgRow : null, error: null });
        b.then = (resolve: (v: unknown) => unknown) => resolve({ data: h.rows[table] || [], error: null });
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: [], error: null }) },
        handleSupabaseError: () => {},
        safeFetch: async () => [],
        broadcastToOrg: () => {},
    };
});

vi.mock('../lib/db/system', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/system')>();
    return { ...actual, getPublicSettings: async () => h.settings };
});
vi.mock('../lib/db/duty', () => ({ getDutyReading: async (...args: unknown[]) => { h.dutyCalls.push(args); return h.duty; } }));

import { getPublicPageData } from '../lib/db/public';

// The exact, exhaustive set of top-level keys the FULL ANONYMOUS response is allowed to
// carry. If a refactor adds a field here, this list must be consciously updated —
// that is the point (it forces a Rule-4 review of any new public surface).
const ALLOWED_TOP_KEYS = [
    'enabled',
    'org',
    'motto',
    'blurb',
    'blurbHtml',
    'heroImageUrl',
    // No `profileImageUrl` (the plate draws the logo).
    'modules',
    'links',
    'purpose',
    'tags',
    'founded',
    'memberCount',
    'answering',
    'openings',
    // One word, whether the door offers "Apply without an opening".
    'generalApply',
    // v16 Events EA: the open days (exactly title, startsAt, placeLabel each; tests/eventsPublicDoor.test.ts).
    'events',
    'stats',
    'notices',
    // The recruitment word (Recruiting, Invite only, Not recruiting), drawn under the motto; Branding's recruiting, null when
    // not said. Public on /orgs and the directory card already.
    'recruitment',
].sort();

// What the PREVIEW carries beyond the anonymous projection; the two policy bits no visitor
// region draws (the tab reads them from the config it holds) and the lazy cards' rows.
const PREVIEW_ONLY_KEYS = ['listed', 'referral', 'services', 'testimonials'].sort();

// The OFF projection: the sign-in door's name, mark and motto, and the notices. Exactly these: no image link.
const OFF_KEYS = ['enabled', 'org', 'motto', 'notices'].sort();

// A notice on the door is its words, its type and its dates — never the posting member's
// name, never the org's other targets for it.
const NOTICE_KEYS = ['id', 'title', 'body', 'type', 'publishDate'].sort();
const NOTICE_KEYS_WITH_EXPIRY = [...NOTICE_KEYS, 'expiryDate'].sort();

beforeEach(() => {
    h.orgRow = null;
    h.settings = {};
    h.rows = {};
    h.selectArgs = [];
    h.duty = { mode: 'availability', onDutyCount: 0 };
    h.dutyCalls = [];
});

describe('getPublicPageData; suspended / deleted orgs serve nothing', () => {
    it('returns null for an unknown slug (no org row)', async () => {
        h.orgRow = null;
        // Even a fully-enabled config must not matter — the org does not resolve.
        h.settings = { publicPageConfig: { enabled: true } };
        expect(await getPublicPageData('ghost-org')).toBeNull();
    });

    it('returns null for a SUSPENDED org even with a fully-enabled public config', async () => {
        h.orgRow = { id: 'org-1', subscription_status: 'suspended' };
        h.settings = {
            publicPageConfig: { enabled: true, motto: 'we are live', modules: { stats: true } },
            brandingConfig: { name: 'Suspended Org', iconUrl: 'https://x/icon.png' },
        };
        expect(await getPublicPageData('lyra')).toBeNull();
    });

    // Mutation proven red: drop the `suspended_at != null` line in resolveSlugToOrg.
    it('returns null for an OPERATOR-suspended org while its status is still active', async () => {
        h.orgRow = { id: 'org-1', subscription_status: 'active', suspended_at: '2026-09-12T00:00:00.000Z' };
        h.settings = {
            publicPageConfig: { enabled: true, motto: 'we are live', modules: { stats: true } },
            brandingConfig: { name: 'Suspended Org', iconUrl: 'https://x/icon.png' },
        };
        expect(await getPublicPageData('lyra')).toBeNull();
    });

    it('returns null for a DELETED org even with a fully-enabled public config', async () => {
        h.orgRow = { id: 'org-1', subscription_status: 'deleted' };
        h.settings = {
            publicPageConfig: { enabled: true, motto: 'we are live' },
            brandingConfig: { name: 'Deleted Org', iconUrl: 'https://x/icon.png' },
        };
        expect(await getPublicPageData('lyra')).toBeNull();
    });

    it('a suspended org is null even for a preview — the preview lifts the page switch, never the suspension', async () => {
        h.orgRow = { id: 'org-1', subscription_status: 'active', suspended_at: '2026-09-12T00:00:00.000Z' };
        h.settings = { publicPageConfig: { enabled: true } };
        expect(await getPublicPageData('lyra', { preview: true })).toBeNull();
    });
});

describe('getPublicPageData — the page OFF is the OFF projection, never null and never the page', () => {
    const offSettings = () => ({
        publicPageConfig: {
            enabled: false,
            motto: 'Private, by choice',
            blurb: 'ABOUT-TEXT-MUST-NOT-LEAVE',
            heroImageUrl: 'https://cdn/hero.png',
            profileImageUrl: 'https://cdn/profile.png',
            modules: { stats: true, testimonials: true, services: true, links: true },
            links: [{ id: 'l1', label: 'LINK-MUST-NOT-LEAVE', url: 'https://discord.gg/x' }],
            tags: ['TAG-MUST-NOT-LEAVE'],
            founded: 2952,
            purpose: 'both',
            listed: true,
            referral: true,
            featuredTestimonialIds: ['SR-1'],
        },
        brandingConfig: { name: 'Jim’s Org', iconUrl: 'https://cdn/icon.png' },
    });

    beforeEach(() => {
        h.orgRow = { id: 'org-1', subscription_status: 'active', member_count: 412 };
        h.rows.announcements = [
            { id: 'a1', title: 'Paused this week', body: 'Back Monday.', author: 'AUTHOR-NAME-MUST-NOT-LEAVE', type: 'Information', audience: ['Login Screen', 'AUDIENCE-MUST-NOT-LEAVE'], publish_date: '2026-09-20', expiry_date: null },
        ];
        h.rows.hr_job_postings = [{ id: 'job-1', title: 'OPENING-MUST-NOT-LEAVE', department: 'Ops' }];
    });

    it('carries EXACTLY the four keys: the name and mark, the motto, the notices; never the hero or profile image link', async () => {
        h.settings = offSettings();
        const out = await getPublicPageData('lyra');
        expect(out).not.toBeNull();
        expect(Object.keys(out!).sort()).toEqual(OFF_KEYS);
        expect(out!.enabled).toBe(false);
        expect(out!.org).toEqual({ name: 'Jim’s Org', iconUrl: 'https://cdn/icon.png' });
        expect(out!.motto).toBe('Private, by choice');
        expect(JSON.stringify(out)).not.toContain('https://cdn/hero.png');
        expect(JSON.stringify(out)).not.toContain('https://cdn/profile.png');
        expect(out!.notices).toHaveLength(1);
        expect(out!.notices[0].title).toBe('Paused this week');
        // The OFF door's notice carries exactly the words, the type and the date — no member's
        // name (the publish fact "no member names" is then true), no audience array.
        expect(Object.keys(out!.notices[0]).sort()).toEqual(NOTICE_KEYS);
    });

    it('nothing the org wrote for the page-on mode leaves with the page off — nor the notice’s author or audience', async () => {
        h.settings = offSettings();
        const serialized = JSON.stringify(await getPublicPageData('lyra'));
        for (const canary of ['ABOUT-TEXT-MUST-NOT-LEAVE', 'LINK-MUST-NOT-LEAVE', 'TAG-MUST-NOT-LEAVE', 'OPENING-MUST-NOT-LEAVE', '2952', '412', 'SR-1', 'both', 'AUTHOR-NAME-MUST-NOT-LEAVE', 'AUDIENCE-MUST-NOT-LEAVE', '"author"', '"audience"']) {
            expect(serialized, `${canary} leaked through the OFF projection`).not.toContain(canary);
        }
        // The off door never reads the postings table or the duty board at all.
        expect(h.selectArgs.map((s) => s.table)).not.toContain('hr_job_postings');
        expect(h.dutyCalls).toEqual([]);
    });

    it('a MISSING publicPageConfig is the OFF projection', async () => {
        h.settings = { brandingConfig: { name: 'Active Org', iconUrl: '' } }; // no publicPageConfig
        const out = await getPublicPageData('lyra');
        expect(out).not.toBeNull();
        expect(Object.keys(out!).sort()).toEqual(OFF_KEYS);
        expect(out!.enabled).toBe(false);
        expect(out!.org.name).toBe('Active Org');
    });

    it('a malformed `enabled` (truthy non-true) fails closed to the OFF projection', async () => {
        // enabled !== true must fail closed: a string "true", 1, etc. are NOT
        // treated as enabled. This pins the strict `=== true` check.
        h.settings = { publicPageConfig: { enabled: 'true' as unknown as boolean, blurb: 'ABOUT-TEXT-MUST-NOT-LEAVE' } };
        let out = await getPublicPageData('lyra');
        expect(out!.enabled).toBe(false);
        expect(Object.keys(out!).sort()).toEqual(OFF_KEYS);

        h.settings = { publicPageConfig: { enabled: 1 as unknown as boolean, blurb: 'ABOUT-TEXT-MUST-NOT-LEAVE' } };
        out = await getPublicPageData('lyra');
        expect(out!.enabled).toBe(false);
        expect(JSON.stringify(out)).not.toContain('ABOUT-TEXT-MUST-NOT-LEAVE');
    });

    it('the notices are the Login Screen audience only, unexpired, newest first, and the read is explicit-column', async () => {
        h.settings = offSettings();
        h.rows.announcements = [
            { id: 'a2', title: 'Members only', body: 'x', author: 'Cmdr', type: 'Information', audience: ['Member'], publish_date: '2026-09-21', expiry_date: null },
            { id: 'a3', title: 'Expired', body: 'x', author: 'Cmdr', type: 'Warning', audience: ['Login Screen'], publish_date: '2026-09-19', expiry_date: '2020-01-01T00:00:00.000Z' },
            { id: 'a1', title: 'Paused this week', body: 'Back Monday.', author: 'Cmdr', type: 'Information', audience: ['Login Screen', 'Client'], publish_date: '2026-09-20', expiry_date: '2999-01-01T00:00:00.000Z' },
        ];
        const out = await getPublicPageData('lyra');
        expect(out!.notices.map((n) => n.id)).toEqual(['a1']);
        expect(Object.keys(out!.notices[0]).sort()).toEqual(NOTICE_KEYS_WITH_EXPIRY);
        const read = h.selectArgs.find((s) => s.table === 'announcements');
        // `author` is not selected at all (nothing reads it); `audience` is selected for the
        // belt-and-braces re-filter above and never mapped out.
        expect(read?.cols).toBe('id, title, body, type, audience, publish_date, expiry_date');
    });
});

describe('getPublicPageData; enabled active org returns ONLY the allowlisted public shape', () => {
    beforeEach(() => {
        // Stuff BOTH the org row and the settings blob with sensitive / extra
        // columns. None of these may surface in the public response.
        h.orgRow = {
            id: 'org-1',
            subscription_status: 'active',
            member_count: 412,
            // Hostile extras that must never reach the public payload:
            stripe_customer_id: 'cus_LEAK',
            owner_id: 'owner-secret',
            slug: 'lyra',
        };
        h.settings = {
            publicPageConfig: {
                enabled: true,
                motto: 'Per aspera ad astra',
                blurb: 'Plain text about us.',
                heroImageUrl: 'https://cdn/hero.png',
                profileImageUrl: 'https://cdn/profile.png',
                modules: { stats: false, testimonials: false, services: true, links: true },
                links: [
                    { id: 'l1', label: 'Discord', url: 'https://discord.gg/x', icon: 'discord' },
                ],
                purpose: 'client_services',
                listed: true,
                referral: true,
                tags: ['Search & Rescue', 'PVE'],
                founded: 2952,
                // Sensitive admin-only sub-fields that must NOT echo out:
                featuredTestimonialIds: ['SR-1', 'SR-2'],
                internalNote: 'do not show clients',
            },
            brandingConfig: {
                name: 'Jim’s Org',
                iconUrl: 'https://cdn/icon.png',
                dutyMode: 'availability',
            },
            // Whole sensitive blobs that live in the same settings object:
            discordConfig: { botToken: 'SECRET-BOT', clientId: 'cid' },
            aiConfig: { apiKey: 'SECRET-AI' },
            geminiKey: 'SECRET-GEMINI',
            admin_setup_code: { code: 'SETUP-DEADBEEF' },
            dutyConfig: { timeoutMinutes: 30 },
        };
        h.duty = { mode: 'availability', onDutyCount: 3 };
    });

    it('returns the exact allowlisted top-level key set — no more, no less', async () => {
        const out = await getPublicPageData('lyra');
        expect(out).not.toBeNull();
        expect(Object.keys(out!).sort()).toEqual(ALLOWED_TOP_KEYS);
    });

    it('org sub-object exposes only { name, iconUrl } (no id/owner/stripe columns)', async () => {
        const out = await getPublicPageData('lyra');
        expect(Object.keys(out!.org).sort()).toEqual(['iconUrl', 'name']);
        expect(out!.org.name).toBe('Jim’s Org');
        expect(out!.org.iconUrl).toBe('https://cdn/icon.png');
    });

    it('modules sub-object exposes only the four boolean toggles', async () => {
        const out = await getPublicPageData('lyra');
        if (out?.enabled !== true) throw new Error('expected the full projection');
        expect(Object.keys(out.modules).sort()).toEqual(['links', 'services', 'stats', 'testimonials']);
        expect(out.modules).toEqual({ stats: false, testimonials: false, services: true, links: true });
    });

    it('links carry only { id, label, url, icon? } — no foreign fields pass through', async () => {
        const out = await getPublicPageData('lyra');
        if (out?.enabled !== true) throw new Error('expected the full projection');
        expect(out.links).toHaveLength(1);
        expect(Object.keys(out.links[0]).sort()).toEqual(['icon', 'id', 'label', 'url']);
    });

    it('the fields are the org’s stated choices and the cached count — a WORD about duty, never the count', async () => {
        const out = await getPublicPageData('lyra');
        if (out?.enabled !== true) throw new Error('expected the full projection');
        expect(out.purpose).toBe('client_services');
        expect(out.tags).toEqual(['Search & Rescue', 'PVE']);
        expect(out.founded).toBe(2952);
        expect(out.memberCount).toBe(412);
        expect(out.answering).toBe(true);
        expect(out.openings).toEqual([]);
        expect(out.stats).toBeNull(); // modules.stats is off — the org does not publish them
        const serialized = JSON.stringify(out);
        expect(serialized).not.toContain('onDutyCount');
        expect(serialized).not.toMatch(/"answering":\s*\d/);
    });

    it('`listed` and `referral` are NOT on the anonymous projection (no visitor region draws them) — the preview carries them, as the switches mean them', async () => {
        const anon = await getPublicPageData('lyra');
        if (anon?.enabled !== true) throw new Error('expected the full projection');
        expect('listed' in anon).toBe(false);
        expect('referral' in anon).toBe(false);
        const preview = await getPublicPageData('lyra', { preview: true });
        if (preview?.enabled !== true) throw new Error('expected the full projection');
        expect(preview.listed).toBe(true);
        expect(preview.referral).toBe(true);
        expect(Object.keys(preview).sort()).toEqual([...ALLOWED_TOP_KEYS, ...PREVIEW_ONLY_KEYS].sort());
        // The preview computes them as the wire would.
        (h.settings.publicPageConfig as Record<string, unknown>).purpose = 'recruiting';
        const recruiting = await getPublicPageData('lyra', { preview: true });
        expect(recruiting?.enabled === true && recruiting.referral).toBe(false);
        (h.settings.publicPageConfig as Record<string, unknown>).purpose = 'client_services';
        (h.settings.publicPageConfig as Record<string, unknown>).enabled = false;
        const off = await getPublicPageData('lyra', { preview: true });
        expect(off?.enabled === true && off.listed).toBe(true);
    });

    it('An ON page’s notices carry no author and no audience either', async () => {
        h.rows.announcements = [
            { id: 'a1', title: 'Fleet week', body: 'Come fly.', author: 'AUTHOR-NAME-MUST-NOT-LEAVE', type: 'Information', audience: ['Login Screen', 'Admin', 'Dispatcher'], publish_date: '2026-09-20', expiry_date: null },
        ];
        const out = await getPublicPageData('lyra');
        if (out?.enabled !== true) throw new Error('expected the full projection');
        expect(Object.keys(out.notices[0]).sort()).toEqual(NOTICE_KEYS);
        const serialized = JSON.stringify(out);
        expect(serialized).not.toContain('AUTHOR-NAME-MUST-NOT-LEAVE');
        expect(serialized).not.toContain('Dispatcher');
        expect(serialized).not.toContain('"audience"');
    });

    it('The duty MODE comes from the two-key settings read the build holds — the board is asked WITH the mode, and never asked when duty is off', async () => {
        await getPublicPageData('lyra');
        // brandingConfig.dutyMode is 'availability' in this fixture: one reading, the mode in hand,
        // so getDutyReading selects nothing from `settings` (lib/db/duty.ts skips readDutySettings).
        expect(h.dutyCalls).toEqual([['org-1', { mode: 'availability' }]]);

        h.dutyCalls = [];
        (h.settings.brandingConfig as Record<string, unknown>).dutyMode = 'off';
        const out = await getPublicPageData('lyra');
        if (out?.enabled !== true) throw new Error('expected the full projection');
        // Duty off never claims to be answering — null, and the board was not even read.
        expect(out.answering).toBeNull();
        expect(h.dutyCalls).toEqual([]);
        // The mode never reached the wire either (it is the org's setting, not a public fact).
        expect(JSON.stringify(out)).not.toContain('dutyMode');
    });

    it('no secret / member / admin field appears ANYWHERE in the serialized response', async () => {
        const out = await getPublicPageData('lyra');
        const serialized = JSON.stringify(out);
        // Secrets from the settings blob:
        expect(serialized).not.toMatch(/SECRET-BOT/);
        expect(serialized).not.toMatch(/SECRET-AI/);
        expect(serialized).not.toMatch(/SECRET-GEMINI/);
        expect(serialized).not.toMatch(/SETUP-DEADBEEF/);
        // Org-row columns that are not part of the public shape:
        expect(serialized).not.toMatch(/cus_LEAK/);        // stripe_customer_id
        expect(serialized).not.toMatch(/owner-secret/);    // owner_id
        // Admin-only publicPageConfig sub-fields:
        expect(serialized).not.toMatch(/internalNote/);
        expect(serialized).not.toMatch(/do not show clients/);
        expect(serialized).not.toMatch(/SR-1/);            // featuredTestimonialIds
        // Unrelated settings keys:
        expect(serialized).not.toMatch(/dutyConfig/);
        expect(serialized).not.toMatch(/timeoutMinutes/);
        expect(serialized).not.toMatch(/dutyMode/);
    });

    it('resolveSlugToOrg reads only the four minimal organizations columns (no select-all)', async () => {
        await getPublicPageData('lyra');
        // suspended_at is the operator suspension: a suspended org has no public page;
        // member_count is the cached seat count the door prints as MEMBERS.
        expect(h.selectArgs.find((s) => s.table === 'organizations')?.cols).toBe('id, subscription_status, suspended_at, member_count');
        // Never a wildcard / implicit select on any public read.
        for (const { cols } of h.selectArgs) {
            expect(cols).not.toContain('*');
        }
    });

    it('a legacy config projects the defaults: client_services, unlisted, no referral, no tags, no founded', async () => {
        const cfg = h.settings.publicPageConfig as Record<string, unknown>;
        delete cfg.purpose; delete cfg.listed; delete cfg.referral; delete cfg.tags; delete cfg.founded;
        const out = await getPublicPageData('lyra');
        if (out?.enabled !== true) throw new Error('expected the full projection');
        expect(out.purpose).toBe('client_services');
        expect(out.tags).toEqual([]);
        expect(out.founded).toBeNull();
        expect(Object.keys(out).sort()).toEqual(ALLOWED_TOP_KEYS);
        const preview = await getPublicPageData('lyra', { preview: true });
        if (preview?.enabled !== true) throw new Error('expected the full projection');
        expect(preview.listed).toBe(false);
        expect(preview.referral).toBe(false);
    });
});
