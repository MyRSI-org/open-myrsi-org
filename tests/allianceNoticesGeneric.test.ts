// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every Alliances notice is generic
// =============================================================================
// Every writer that tells anyone is driven with a sentinel in each free-text field it takes (the request's message, the
// decline's line, the diplomatic message's text), between two orgs whose display names and members' names are on their
// rows; every notice it leaves is then read whole (title, body, metadata, push). None may carry a sentinel, an org's
// display name, a member's name or an amount; every one links the module, carries source `alliances`, and pushes only
// its own row's words. The words of the types whose creators land later are held here too: fixed strings, no slot.
// The REAL writers against the two-org row store (tests/fixtures/allianceWorld.ts).

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
        liveMembersOnRoles: w.membersOnRoles,
    };
});
vi.mock('../lib/crypto.js', () => ({
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
    SENSITIVE_FIELDS: {},
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, ORG_A, ORG_B, ORG_NAMES, U } = await import('./fixtures/allianceWorld');
const alliances = await import('../lib/db/alliances');
const diplomacy = await import('../lib/db/diplomacy');
const { declineAllianceRequest, nudgeAllianceRequest, settleExpiredRequest } = await import('../lib/db/alliances/requests');
const { ALLIANCE_NOTICES, ALLIANCE_NOTICE_WORDS } = await import('../lib/db/alliances/notices');

const MESSAGE = 'MSG-SENTINEL meet us at Port Olisar';
const LINE = 'LINE-SENTINEL your pilots crashed our party';
const TEXT = 'TEXT-SENTINEL the convoy leaves at dawn';
const SENTINELS = [MESSAGE, LINE, TEXT, 'SENTINEL'];
const orgNames = () => [...Object.values(ORG_NAMES), 'crimson', 'azure'];
const memberNames = () => world.store.tables.users.map((u) => String(u.name));
const AMOUNT = /\b(aUEC|UEC|credits?)\b|[$£€]\s?\d/i;

beforeEach(() => { resetAllianceWorld(); });

const latestRequest = () => world.store.tables.org_alliances.at(-1)!;

/** Drive every Alliances writer that tells anyone. */
async function driveEverything(): Promise<void> {
    // A request: arrives, is nudged, is accepted.
    await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', MESSAGE, U.aSender);
    await nudgeAllianceRequest(latestRequest().id as string, ORG_A);
    await alliances.respondToAllianceRequest(latestRequest().id as string, ORG_B, true, U.bSigner);
    // A second, declined with a line; a third, expired.
    world.store.tables.org_alliances.length = 0;
    await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Neutral', MESSAGE, U.aSender);
    await declineAllianceRequest(latestRequest().id as string, ORG_B, LINE, U.bManager);
    await alliances.sendAllianceRequest(ORG_B, ORG_A, 'Rivalry', MESSAGE, U.bSigner);
    await settleExpiredRequest(latestRequest() as never);
    // A message and its reply.
    await diplomacy.sendDiplomaticMessage(ORG_A, ORG_B, U.aSender, 'Cmdr Halvorsen', TEXT);
    await diplomacy.sendDiplomaticMessage(ORG_B, ORG_A, U.bManager, 'Liaison Moreau', TEXT);
}

describe('every Alliances notice is generic', () => {
    it('no sentinel, org name, member name or amount in any title, body, metadata or push', async () => {
        await driveEverything();
        expect(world.notifies.length).toBeGreaterThanOrEqual(7);
        for (const n of world.notifies) {
            const words = JSON.stringify({ title: n.title, body: n.body, metadata: n.metadata, push: n.push ?? null });
            for (const s of SENTINELS) expect(words, `${n.type} carries "${s}"`).not.toContain(s);
            for (const name of orgNames()) expect(words.toLowerCase(), `${n.type} names "${name}"`).not.toContain(name.toLowerCase());
            for (const name of memberNames()) expect(words, `${n.type} names "${name}"`).not.toContain(name);
            expect(words, `${n.type} carries an amount`).not.toMatch(AMOUNT);
        }
    });

    it('every one links the module, carries source alliances and a subject, and pushes only its own words', async () => {
        await driveEverything();
        for (const n of world.notifies) {
            expect(n).toMatchObject({ link: 'alliances', source: 'alliances' });
            expect(typeof n.sourceId).toBe('string');
            const spec = ALLIANCE_NOTICES[n.type as keyof typeof ALLIANCE_NOTICES];
            expect(spec, `${n.type} is a declared Alliances type`).toBeDefined();
            expect(n.kind).toBe(spec.kind);
            expect(n.category).toBe(spec.category);
            if (spec.push) expect(n.push).toBeUndefined();
            else expect(n.push).toBe(false);
        }
    });

    it('every type wired in was exercised (so a new site is driven here, not skipped)', async () => {
        await driveEverything();
        const seen = new Set(world.notifies.map((n) => n.type));
        for (const type of ['alliance_request', 'alliance_request_answered', 'alliance_request_nudged', 'alliance_message']) {
            expect(seen.has(type), `${type} was not driven`).toBe(true);
        }
    });

    it('every type\'s words are fixed strings: nothing a caller passes can reach a title or a body', () => {
        const strings: string[] = [];
        const walk = (v: unknown, at: string): void => {
            if (typeof v === 'string') { strings.push(v); return; }
            expect(typeof v, `${at} is a fixed word, not a ${typeof v}`).toBe('object');
            for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, `${at}.${k}`);
        };
        for (const type of Object.keys(ALLIANCE_NOTICES)) {
            expect(ALLIANCE_NOTICE_WORDS, `${type} has words`).toHaveProperty(type);
            walk(ALLIANCE_NOTICE_WORDS[type as keyof typeof ALLIANCE_NOTICE_WORDS], type);
        }
        for (const s of strings) {
            expect(s).not.toMatch(/\$\{|\{\w+\}|—/);
            expect(s.trim()).toBe(s);
            expect(s.length).toBeGreaterThan(0);
        }
    });
});
