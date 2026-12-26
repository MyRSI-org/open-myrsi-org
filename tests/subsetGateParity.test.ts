// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SESSION_READ_OMITS } from '../lib/sessionUser';
import { sessionTripwire } from './helpers/sessionTripwire';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The read gates are one function: handleState asks assertSubsetReadable and so does the bot, so the same subset for the same viewer answers the same status
// and body on both, in the same order. Every subset any gate names is swept for three viewers, over the real maps.
//
// Mutation-proved: each gate taken out of assertSubsetReadable in turn (the retired words, the Client denial, the Client ONE 404, the permission, the module
// switch, the module's ONE 404), and two gates swapped (Client below the permission; the permission below the switch). Retired words below the Client denial
// is not observable today: no name is both retired and on SUBSET_DENIED_TO_CLIENTS.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
    viewer: null as any,
    client: false,
    moduleOn: true,
    moduleThrows: false,
    governmentOn: true,
    reached: [] as string[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '11111111-1111-4111-8111-111111111111', ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/commsBot/link', () => ({ readBotPanel: async () => { h.reached.push('readBotPanel'); return { configured: true, enabled: false }; } }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: 5, exp: Date.now() + 1000 }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/maintenanceAdmin', async (importOriginal) => ({ ...(await importOriginal<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/db', () => new Proxy({
    getPlatformSettings: async () => ({}),
    // The session's member as the lean read hands it (a read of a dropped field throws: tests/helpers/sessionTripwire.ts).
    getUserById: async () => sessionTripwire(h.viewer, SESSION_READ_OMITS),
    findActiveBan: async () => null,
    resolveActingUser: async (u: unknown) => u,
    isClientCaller: async () => h.client,
    isModuleOn: async () => {
        if (h.moduleThrows) throw new Error('down');
        return h.moduleOn;
    },
    isGovernmentEnabled: async () => h.governmentOn,
    getRequestsState: async () => { h.reached.push('requests'); return { requests: [] }; },
} as Record<string, unknown>, {
    // Any other reader: a read past the gates, recorded by name, with nothing to say. Vitest asks a mock for `then` and friends as well.
    get(target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        if (key in target) return target[key];
        return async () => { h.reached.push(key); return {}; };
    },
    has: () => true,
}));

const { default: query, assertSubsetReadable, RETIRED_SUBSETS, SUBSET_CLIENT_GONE_WORDS, SUBSET_DENIED_TO_CLIENTS, SUBSET_FEATURE_OFF_GONE_WORDS, SUBSET_REQUIRED_FEATURE, SUBSET_REQUIRED_PERMISSION } = await import('../api/query');

const CTX = { type: 'TENANT' as const, organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };

async function viaState(subset: string, extra: Record<string, unknown> = {}): Promise<{ status: number; body: unknown }> {
    const res: any = { status(c: number) { res.statusCode = c; return res; }, json(b: unknown) { res.body = b; return res; }, setHeader: () => res, statusCode: 0, body: undefined };
    await query({ method: 'GET', query: { target: 'state', subset, ...extra }, headers: { cookie: 'myrsi_session=tok', host: 'org.example.test' } } as never, res);
    return { status: res.statusCode, body: res.body };
}

const member = (permissions: string[]) => sessionTripwire({ id: 5, organizationId: ORG, roleId: 2, discordId: '300000000000000003', permissions, auth_user_id: null, tokensValidFrom: null }, SESSION_READ_OMITS);

beforeEach(() => {
    h.viewer = member([]);
    h.client = false;
    h.moduleOn = true;
    h.moduleThrows = false;
    h.governmentOn = true;
    h.reached = [];
});

describe('discord_bot, Connections\' panel, through the real gates', () => {
    it('with no permission: refused, and the panel is never read', async () => {
        expect((await viaState('discord_bot')).status).toBe(403);
        expect(h.reached).toEqual([]);
    });

    it('a Client, whatever the role holds: refused, and the panel is never read', async () => {
        h.client = true;
        h.viewer = member(['admin:config:discord']);
        expect((await viaState('discord_bot')).status).toBe(403);
        expect(h.reached).toEqual([]);
    });

    it('a holder of admin:config:discord reads it under discordBot', async () => {
        h.viewer = member(['admin:config:discord']);
        const { status, body } = await viaState('discord_bot');
        expect(status).toBe(200);
        expect((body as { discordBot?: unknown }).discordBot).toEqual({ configured: true, enabled: false });
        expect(h.reached).toEqual(['readBotPanel']);
    });
});

// The read half of the `hr:` and `qm:` denials. Reached only by a Client role that drifted, so every permission is held here; the
// denial is the role id's.
describe('the hr and qm reads, to a Client holding every permission', () => {
    const READS = ['hr', 'hr_job_detail', 'hr_transfer_detail', 'hr_template_detail', 'hr_position_detail',
        'quartermaster', 'qm_issuances', 'qm_stock_health', 'qm_catalog_detail', 'qm_location_detail', 'qm_issuance_detail'];
    it.each(READS)('%s is refused in words, its reader never runs, and a member holding the same passes the gates', async (subset) => {
        h.viewer = member(Object.values(SUBSET_REQUIRED_PERMISSION));
        expect(await assertSubsetReadable(CTX, h.viewer, subset)).toBeNull();
        h.client = true;
        expect(await viaState(subset)).toEqual({ status: 403, body: { message: 'This area is not available to clients.' } });
        expect(h.reached).toEqual([]);
    });

    it("an applicant's openings stay a Client's", async () => {
        h.client = true;
        expect(await assertSubsetReadable(CTX, h.viewer, 'people_openings')).toBeNull();
    });
});

// The client request notices: a Client's bell is their own, read with no permission.
describe('a Client reads their own bell', () => {
    it('notifications passes every gate for a Client holding nothing', async () => {
        h.client = true;
        h.viewer = member([]);
        expect(await assertSubsetReadable(CTX, h.viewer, 'notifications')).toBeNull();
    });
});

describe('each gate answers its own words, on both doors', () => {
    const named: Array<[string, string, () => void, number, string]> = [
        ['a retired subset', 'warrants', () => undefined, 410, RETIRED_SUBSETS.warrants],
        ['a retired subset, to a Client: the words before the denial', 'warrants', () => { h.client = true; }, 410, RETIRED_SUBSETS.warrants],
        ['denied to a Client, whatever the role holds', 'ops_awards_pending', () => { h.client = true; h.viewer = member(['admin:award:commendation']); }, 403, 'This area is not available to clients.'],
        ['a record that answers a Client its ONE 404', 'gov_case', () => { h.client = true; }, 404, SUBSET_CLIENT_GONE_WORDS.gov_case],
        ['no permission', 'ops_awards_pending', () => undefined, 403, 'Insufficient permissions'],
        ['the module off for a holder', 'academy_transcript', () => { h.moduleOn = false; h.viewer = member(Object.values(SUBSET_REQUIRED_PERMISSION)); }, 404, SUBSET_FEATURE_OFF_GONE_WORDS.academy_transcript],
    ];
    for (const [what, subset, arrange, status, message] of named) {
        it(`${what}: ${status}`, async () => {
            arrange();
            const refused = await assertSubsetReadable(CTX, h.viewer, subset);
            expect(refused?.status).toBe(status);
            expect((refused?.body as { message?: string }).message).toBe(message);
            expect(await viaState(subset)).toEqual({ status: refused?.status, body: refused?.body });
            expect(h.reached).toEqual([]);
        });
    }

    it('the module off, on a subset with no ONE 404: 403 in words, the permission asked first', async () => {
        const subset = Object.keys(SUBSET_REQUIRED_FEATURE).find((s) => !(s in SUBSET_FEATURE_OFF_GONE_WORDS) && SUBSET_REQUIRED_FEATURE[s] !== 'government' && SUBSET_REQUIRED_PERMISSION[s] && !(s in RETIRED_SUBSETS))!;
        h.moduleOn = false;
        expect(await assertSubsetReadable(CTX, member([]), subset)).toEqual({ status: 403, body: { message: 'Insufficient permissions' } });
        h.viewer = member([SUBSET_REQUIRED_PERMISSION[subset]]);
        expect(await assertSubsetReadable(CTX, h.viewer, subset)).toEqual({ status: 403, body: { message: 'This module is not enabled for this organization.' } });
        expect(await viaState(subset)).toEqual({ status: 403, body: { message: 'This module is not enabled for this organization.' } });
    });

    it('Government off asks Government\'s own switch', async () => {
        const subset = Object.keys(SUBSET_REQUIRED_FEATURE).find((s) => SUBSET_REQUIRED_FEATURE[s] === 'government' && !(s in RETIRED_SUBSETS) && !(s in SUBSET_FEATURE_OFF_GONE_WORDS))!;
        h.viewer = member(Object.values(SUBSET_REQUIRED_PERMISSION));
        h.governmentOn = false;
        expect(await assertSubsetReadable(CTX, h.viewer, subset)).toEqual({ status: 403, body: { message: 'This module is not enabled for this organization.' } });
        h.governmentOn = true;
        expect(await assertSubsetReadable(CTX, h.viewer, subset)).toBeNull();
    });

    it('a read that may go on answers null, and reaches its reader on the browser\'s door', async () => {
        h.viewer = member(['request:view']);
        expect(await assertSubsetReadable(CTX, h.viewer, 'requests')).toBeNull();
        await viaState('requests');
        expect(h.reached).toContain('requests');
    });

    it('a Client holding nothing reads the Client words, not the permission\'s: the denial is asked first', async () => {
        h.client = true;
        const refused = await assertSubsetReadable(CTX, h.viewer, 'ops_awards_pending');
        expect(refused).toEqual({ status: 403, body: { message: 'This area is not available to clients.' } });
        expect(await viaState('ops_awards_pending')).toEqual(refused);
    });

    it('no org is refused before anything is read: never an org-less gate', async () => {
        await expect(assertSubsetReadable({ type: 'TENANT' }, member([]), 'requests')).rejects.toThrow('organizationId is required');
    });

    it('a failed read throws, as it did inline: the bot says so and handleState answers its 500, never a false refusal', async () => {
        h.viewer = member(Object.values(SUBSET_REQUIRED_PERMISSION));
        h.moduleThrows = true;
        const subset = Object.keys(SUBSET_REQUIRED_FEATURE).find((s) => SUBSET_REQUIRED_FEATURE[s] !== 'government' && !(s in RETIRED_SUBSETS))!;
        await expect(assertSubsetReadable(CTX, h.viewer, subset)).rejects.toThrow('down');
        expect((await viaState(subset)).status).toBe(500);
    });
});

describe('every subset any gate names, on both doors, for three viewers', () => {
    const SUBSETS = [...new Set([
        ...Object.keys(RETIRED_SUBSETS),
        ...Object.keys(SUBSET_CLIENT_GONE_WORDS),
        ...SUBSET_DENIED_TO_CLIENTS,
        ...Object.keys(SUBSET_FEATURE_OFF_GONE_WORDS),
        ...Object.keys(SUBSET_REQUIRED_FEATURE),
        ...Object.keys(SUBSET_REQUIRED_PERMISSION),
    ])];
    const ALL = [...new Set(Object.values(SUBSET_REQUIRED_PERMISSION))];
    const VIEWERS: Array<[string, () => void]> = [
        ['a member holding nothing', () => { h.viewer = member([]); }],
        ['a holder of every permission with every module off', () => { h.viewer = member(ALL); h.moduleOn = false; h.governmentOn = false; }],
        ['a Client holding every permission', () => { h.viewer = member(ALL); h.client = true; }],
    ];

    it('the list is the real one, not an empty loop', () => {
        expect(SUBSETS.length).toBeGreaterThan(100);
    });

    for (const [who, arrange] of VIEWERS) {
        it(`${who}: where the gates refuse, handleState sends those very bytes`, async () => {
            arrange();
            const disagreements: unknown[] = [];
            let refusals = 0;
            // A read the gates pass goes on to its real reader, which is not this file's business: only "a read that may go on", above, follows one through.
            for (const subset of SUBSETS) {
                const refused = await assertSubsetReadable(CTX, h.viewer, subset);
                if (!refused) continue;
                refusals++;
                const state = await viaState(subset);
                if (state.status !== refused.status || JSON.stringify(state.body) !== JSON.stringify(refused.body)) disagreements.push({ subset, refused, state });
            }
            expect(disagreements).toEqual([]);
            expect(refusals).toBeGreaterThan(10);
        }, timeBudget(60_000));
    }
});

// `main`'s config part is a PARAMETER of `main`, never a new subset name; every gate map, the bot's door
// (assertSubsetReadable, which knows no part) and handleState judge it as `main`, and only its reader is lighter.
describe("main's config part, through the same gates as main", () => {
    const GATE_MAPS = () => [
        ...Object.keys(RETIRED_SUBSETS), ...Object.keys(SUBSET_CLIENT_GONE_WORDS), ...SUBSET_DENIED_TO_CLIENTS,
        ...Object.keys(SUBSET_FEATURE_OFF_GONE_WORDS), ...Object.keys(SUBSET_REQUIRED_FEATURE), ...Object.keys(SUBSET_REQUIRED_PERMISSION),
    ];

    it('no gate names `main` or a part of it: there is no other name to gate', () => {
        expect(GATE_MAPS().filter((name) => name === 'main' || name.startsWith('main_') || name.includes('config_part'))).toEqual([]);
    });

    const VIEWERS: Array<[string, () => void]> = [
        ['a member holding nothing', () => { h.viewer = member([]); }],
        ['a Client holding nothing', () => { h.viewer = member([]); h.client = true; }],
        ['a holder of every permission with every module off', () => { h.viewer = member([...new Set(Object.values(SUBSET_REQUIRED_PERMISSION))]); h.moduleOn = false; h.governmentOn = false; }],
    ];
    for (const [who, arrange] of VIEWERS) {
        it(`${who}: the gates answer for main as for the part, and the part reaches its own reader alone`, async () => {
            arrange();
            expect(await assertSubsetReadable(CTX, h.viewer, 'main')).toBeNull();
            h.reached = [];
            expect((await viaState('main', { part: 'config' })).status).toBe(200);
            expect(h.reached).toContain('getMainConfigState');
            expect(h.reached).not.toContain('getMainState');
            h.reached = [];
            expect((await viaState('main')).status).toBe(200);
            expect(h.reached).toContain('getMainState');
            expect(h.reached).not.toContain('getMainConfigState');
        });
    }

    it('a part it does not know is refused in words after the gates, and no reader runs', async () => {
        h.reached = [];
        expect(await viaState('main', { part: 'roster' })).toEqual({ status: 400, body: { message: 'Invalid part' } });
        expect(h.reached.filter((r) => r.startsWith('getMain'))).toEqual([]);
    });
});
