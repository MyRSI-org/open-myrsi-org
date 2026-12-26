// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BOT_APP, BOT_GUILD, BOT_MEMBER_DISCORD, BOT_ORG, BOT_TOKEN, botTestKey, commandBody, signedBody } from './helpers/discordInteraction';

// =============================================================================
// Who a command's caller is: the real lib/commsBot/identity.ts and the real contextForOrg, driven through the real route handler with a real signature, so
// what is asserted is the reply a member reads. Every refusal is ONE byte-equal sentence, and its audit record never holds the Discord id.
//
// Mutation-proved: the departed_at check dropped (the anonymised member goes through); includeDeleted passed to the finder; the ban checks dropped in turn;
// the Client check dropped; the suspension check moved below the member read; contextForOrg's suspended rule loosened; strict dropped from the viewer's read;
// isDiscordIdBannedStrict falling open.
// =============================================================================

const h = vi.hoisted(() => ({
    org: null as null | Record<string, unknown>,
    orgError: null as null | { code: string },
    bannedRow: null as null | Record<string, unknown>,
    bannedError: null as null | { code: string },
    member: null as null | Record<string, any>,
    finderThrows: false,
    finderTwoRows: false,
    finderCalls: [] as unknown[][],
    platformBanned: false,
    platformBanThrows: false,
    activeBan: null as unknown,
    banThrows: false,
    banCalls: [] as unknown[][],
    client: false,
    resolveThrows: false,
    resolveCalls: [] as unknown[][],
    officeGrant: null as null | string,
    audits: [] as any[],
    patches: [] as any[],
    ran: [] as any[],
    dispatched: [] as any[],
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const rows = (table: string) => {
        const builder: any = {};
        for (const m of ['select', 'eq', 'is']) builder[m] = () => builder;
        builder.maybeSingle = async () => (table === 'organizations'
            ? { data: h.org, error: h.orgError }
            : { data: h.bannedRow, error: h.bannedError });
        return builder;
    };
    return { ...actual, supabase: { from: rows } };
});
vi.mock('../lib/db', () => ({
    findUserByDiscordId: async (...args: unknown[]) => {
        h.finderCalls.push(args);
        if (h.finderThrows) throw new Error('down');
        if (h.finderTwoRows) throw new (await import('../lib/db/discordIdOnce')).DiscordIdHeldTwice();
        // The real finder's filter: a deleted row is gone unless the caller asks for it (the login path does).
        if (!h.member) return null;
        if (h.member.deletedAt && args[2] !== true) return null;
        return h.member;
    },
    isDiscordIdBannedStrict: async () => {
        if (h.platformBanThrows) throw new Error('down');
        return h.platformBanned;
    },
    findActiveBan: async (...args: unknown[]) => {
        h.banCalls.push(args);
        if (h.banThrows) throw new Error('down');
        return h.activeBan;
    },
    // Stands in for the real one's two answers (tests/clientRoleLock.test.ts holds it): on the Client role, or the role unplaced.
    isClientCallerFailClosed: async () => h.client,
    resolveActingUser: async (...args: any[]) => {
        h.resolveCalls.push(args);
        if (h.resolveThrows) throw new Error('down');
        return { ...args[0], permissions: h.officeGrant ? [...(args[0].permissions ?? []), h.officeGrant] : args[0].permissions, resolved: true };
    },
    getPlatformSettings: async () => ({}),
    lastKnownMaintenanceSettings: () => ({}),
}));
vi.mock('../lib/commsBot/link', () => ({ readInteractionLink: async () => link, forgetInteractionLink: () => undefined }));
// The door's stored claim (065) holds its own suite (tests/botInteractionClaims.test.ts): here every fresh id is a first claim.
vi.mock('../lib/commsBot/claims', () => ({ claimInteraction: async () => 'first' }));
vi.mock('../lib/commsBot/commands', () => ({
    BOT_COMMANDS: {
        test: async (call: any) => {
            h.ran.push(call);
            await call.dispatch('duty:end', {});
            return { content: 'done' };
        },
    },
    BOT_AUTOCOMPLETES: {},
    BOT_COMPONENTS: {},
}));
vi.mock('../lib/audit', () => ({ securityAudit: (r: unknown) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../api/services', () => ({ dispatchBotAction: async (input: unknown) => { h.dispatched.push(input); return { status: 200, body: {} }; } }));
vi.mock('../api/query', () => ({ assertSubsetReadable: async () => null }));

const KEY = botTestKey();
const link = { enabled: true, applicationId: BOT_APP, publicKey: KEY.publicKey, guildId: BOT_GUILD };
const { default: handler, _resetInteractionRoute } = await import('../api/discordInteractions');
const { contextForOrg } = await import('../lib/context');
const realFetch = globalThis.fetch;

const LIVE = { id: 5, organizationId: BOT_ORG, roleId: 2, discordId: BOT_MEMBER_DISCORD, departedAt: null, permissions: ['request:accept'] };
const REFUSAL = "You can't use that here.";

async function command(over: Record<string, unknown> = {}): Promise<any> {
    const s = signedBody(KEY, JSON.stringify(commandBody(over)));
    const res: any = { statusCode: 0, status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; } };
    await handler({ params: { orgId: BOT_ORG }, headers: { ...s.headers }, body: s.raw, socket: {} } as never, res);
    expect(res.body).toEqual({ type: 5, data: { flags: 64 } });
    await vi.waitFor(() => expect(h.patches.length).toBe(1));
    return h.patches[0];
}

beforeEach(() => {
    _resetInteractionRoute();
    h.org = { id: BOT_ORG, slug: 'org', owner_id: 'owner', subscription_status: 'active', suspended_at: null };
    h.orgError = null;
    h.bannedRow = null;
    h.bannedError = null;
    h.member = { ...LIVE };
    h.finderThrows = false;
    h.finderTwoRows = false;
    h.finderCalls = [];
    h.platformBanned = false;
    h.platformBanThrows = false;
    h.activeBan = null;
    h.banThrows = false;
    h.banCalls = [];
    h.client = false;
    h.resolveThrows = false;
    h.resolveCalls = [];
    h.officeGrant = null;
    h.audits = [];
    h.patches = [];
    h.ran = [];
    h.dispatched = [];
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
        if (!String(url).includes('/webhooks/')) return realFetch(url as string, init);
        h.patches.push(String(init?.body));
        return new Response('{}', { status: 200 });
    });
});

const REFUSALS: Array<[string, string, () => void]> = [
    ['no row: an unlinked Discord account', 'no_row', () => { h.member = null; }],
    ['a departed member, whose anonymised row keeps its discord_id', 'departed', () => { h.member = { ...LIVE, departedAt: '2026-01-01T00:00:00Z' }; }],
    ['a deleted member', 'no_row', () => { h.member = { ...LIVE, deletedAt: '2026-01-01T00:00:00Z' }; }],
    ['a platform ban', 'platform_ban', () => { h.platformBanned = true; }],
    ['an org ban', 'org_ban', () => { h.activeBan = { id: 'b' }; }],
    ['a suspended org', 'suspended', () => { h.org = { ...h.org, suspended_at: '2026-01-01T00:00:00Z' }; }],
    ['a suspended org by the old status', 'suspended', () => { h.org = { ...h.org, subscription_status: 'suspended' }; }],
    ['a deleted org by the old status', 'suspended', () => { h.org = { ...h.org, subscription_status: 'deleted' }; }],
    ['an org that is not there', 'org_unknown', () => { h.org = null; }],
    ['a Client, or a Client role that cannot be placed', 'client', () => { h.client = true; }],
    ['the org read failing', 'read_failed', () => { h.orgError = { code: '08006' }; }],
    ['the member read failing', 'read_failed', () => { h.finderThrows = true; }],
    // 065: two live rows for one identity in one org (the unique index makes it impossible): refused, never one of them picked.
    ['two live members sharing the Discord id', 'two_rows', () => { h.finderTwoRows = true; }],
    ['the platform ban read failing', 'read_failed', () => { h.platformBanThrows = true; }],
    ['the org ban read failing', 'read_failed', () => { h.banThrows = true; }],
    ['the office grant read failing', 'read_failed', () => { h.resolveThrows = true; }],
];

describe('the ✅ catch-up asks for no record of the unlinked', () => {
    it('auditUnlinked false: no row writes no record; every other refusal still does', async () => {
        const { resolveBotCaller } = await import('../lib/commsBot/identity');
        h.member = null;
        await expect(resolveBotCaller(BOT_ORG, BOT_MEMBER_DISCORD, { auditUnlinked: false })).resolves.toMatchObject({ ok: false, reason: 'no_row' });
        expect(h.audits).toEqual([]);
        await resolveBotCaller(BOT_ORG, BOT_MEMBER_DISCORD);
        expect(h.audits).toEqual([{ event: 'comms.bot.refused', outcome: 'denied', organizationId: BOT_ORG, reason: 'no_row' }]);
        h.audits.length = 0;
        h.member = { ...LIVE };
        h.client = true;
        await resolveBotCaller(BOT_ORG, BOT_MEMBER_DISCORD, { auditUnlinked: false });
        expect(h.audits).toEqual([{ event: 'comms.bot.refused', outcome: 'denied', organizationId: BOT_ORG, reason: 'client' }]);
    });
});

describe('one byte-equal sentence', () => {
    for (const [what, reason, arrange] of REFUSALS) {
        it(`${what}: the one sentence, no command, one audit record with the org and the reason and no Discord id`, async () => {
            arrange();
            const reply = await command();
            expect(reply).toBe(JSON.stringify({ content: REFUSAL, allowed_mentions: { parse: [] } }));
            expect(h.ran).toEqual([]);
            expect(h.dispatched).toEqual([]);
            expect(h.audits).toEqual([{ event: 'comms.bot.refused', outcome: 'denied', organizationId: BOT_ORG, reason }]);
            expect(JSON.stringify(h.audits)).not.toContain(BOT_MEMBER_DISCORD);
        });
    }

    it('a Discord id that is not one is refused before any member read', async () => {
        await command({ member: { user: { id: 'not-a-snowflake' } } });
        expect(h.finderCalls).toEqual([]);
        expect(h.ran).toEqual([]);
    });
});

describe('the order', () => {
    it('a suspended org reads no member at all (handleState\'s rule)', async () => {
        h.org = { ...h.org, suspended_at: '2026-01-01T00:00:00Z' };
        await command();
        expect(h.finderCalls).toEqual([]);
        expect(h.banCalls).toEqual([]);
    });

    it('the finder is asked within the org, for the one live row (065: never the newest of two)', async () => {
        await command();
        expect(h.finderCalls).toEqual([[BOT_MEMBER_DISCORD, BOT_ORG, false, { oneLiveRow: true }]]);
    });

    it('the org ban is asked by both identities: a ban on the Discord id survives a re-created row', async () => {
        await command();
        expect(h.banCalls).toEqual([[BOT_ORG, { userId: 5, discordId: BOT_MEMBER_DISCORD }]]);
    });
});

describe('a member who passes', () => {
    it('runs the command, with no refusal and no audit record', async () => {
        const reply = await command();
        expect(reply).toBe(JSON.stringify({ content: 'done', allowed_mentions: { parse: [] } }));
        expect(h.ran.length).toBe(1);
        expect(h.audits).toEqual([]);
    });

    it('is resolved strictly, so a read sees the set the app would: an office-granted permission is held', async () => {
        h.officeGrant = 'comms:manage';
        await command();
        expect(h.resolveCalls).toEqual([[expect.objectContaining({ id: 5 }), { strict: true }]]);
        expect(h.ran[0].viewer.permissions).toEqual(['request:accept', 'comms:manage']);
    });

    it('reaches the dispatcher as the row the finder answered, for it to resolve once itself', async () => {
        h.officeGrant = 'comms:manage';
        await command();
        expect(h.dispatched[0].user).toEqual(LIVE);
        expect(h.dispatched[0].ctx).toEqual({ type: 'TENANT', organizationId: BOT_ORG, ownerId: 'owner', slug: 'org' });
    });

    it('a session revoke is no part of it: a command carries no session', async () => {
        h.member = { ...LIVE, tokensValidFrom: '2099-01-01T00:00:00Z' };
        expect(JSON.parse(await command()).content).toBe('done');
    });
});

describe('contextForOrg', () => {
    it('builds the same context resolveContext does, from the id', async () => {
        expect(await contextForOrg(BOT_ORG)).toEqual({ type: 'TENANT', organizationId: BOT_ORG, ownerId: 'owner', slug: 'org' });
    });

    it('flags a suspended org on either column', async () => {
        h.org = { ...h.org, suspended_at: '2026-01-01T00:00:00Z' };
        expect((await contextForOrg(BOT_ORG)).suspended).toBe(true);
        h.org = { ...h.org, suspended_at: null, subscription_status: 'deleted' };
        expect((await contextForOrg(BOT_ORG)).suspended).toBe(true);
    });

    it('answers UNKNOWN for no org, and throws on a failed read: never "not suspended"', async () => {
        h.org = null;
        expect(await contextForOrg(BOT_ORG)).toEqual({ type: 'UNKNOWN' });
        h.orgError = { code: '08006' };
        await expect(contextForOrg(BOT_ORG)).rejects.toThrow('contextForOrg');
    });

    it('refuses a missing org', async () => {
        await expect(contextForOrg('')).rejects.toThrow('organizationId is required');
    });
});

describe('isDiscordIdBannedStrict', () => {
    it('answers the row, and throws on a failed read where the sign-in form falls open', async () => {
        const { isDiscordIdBannedStrict } = await vi.importActual<typeof import('../lib/db/system')>('../lib/db/system');
        expect(await isDiscordIdBannedStrict(BOT_MEMBER_DISCORD)).toBe(false);
        h.bannedRow = { id: 1 };
        expect(await isDiscordIdBannedStrict(BOT_MEMBER_DISCORD)).toBe(true);
        h.bannedRow = null;
        h.bannedError = { code: '08006' };
        await expect(isDiscordIdBannedStrict(BOT_MEMBER_DISCORD)).rejects.toThrow('isDiscordIdBannedStrict');
    });
});

// Keeps the token name in the file's vocabulary: the finish names it, and no test here reads it back.
void BOT_TOKEN;
