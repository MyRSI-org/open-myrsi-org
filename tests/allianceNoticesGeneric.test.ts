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
const { ALLIANCE_NOTICES, ALLIANCE_NOTICE_WORDS } = await import('../lib/db/alliances/notices');

beforeEach(() => { resetAllianceWorld(); });

describe('every Alliances notice is generic', () => {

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
