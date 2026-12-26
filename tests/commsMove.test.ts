import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Where a member's dock is — the self-report (user:set_radio_channel → reportOwnVoiceChannel, kept
// for a stale 16.0 tab) through setVoiceChannel. tests/commsVoiceServer.test.ts) and the lease
// writes the column through (radio:lease); setVoiceChannel signals nobody any more.
// =============================================================================
//
// The console's "Transfer Operator" used to call user:set_radio_channel with the TARGET's id in
// `userId` — a field the dispatcher forces to the CALLER — so it re-dialled the dispatcher and
// toasted success. And the self-report stored any string at all. These tests run the real
// lib/radio.ts + lib/db/users.ts + lib/db/bans.ts against a row store that models what the code
// relies on: the org and deleted_at predicates, an UPDATE naming an unknown column refused
// (PGRST204), `.single()` answering PGRST116 for anything but one row, and the user embed (role
// → role_permissions, unit) getUserById reads.

type Row = Record<string, unknown>;

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    /** The columns these paths name, per table. An UPDATE naming any other one is refused. */
    const COLUMNS: Record<string, readonly string[]> = {
        users: ['id', 'organization_id', 'unit_id', 'role_id', 'name', 'discord_id', 'deleted_at', 'voice_channel_name'],
        roles: ['id', 'organization_id', 'name', 'is_system'],
        units: ['id', 'organization_id', 'has_radio_channel', 'is_restricted'],
        radio_channels: ['id', 'organization_id'],
        service_requests: ['id', 'organization_id', 'client_id', 'status'],
        request_responders: ['request_id', 'user_id'],
        organization_bans: ['id', 'organization_id', 'user_id', 'discord_id', 'reason', 'expires_at', 'banned_at', 'lifted_at'],
        organizations: ['id', 'features'],
    };
    type Pred = { op: 'eq' | 'is' | 'in' | 'neq'; col: string; val: unknown };
    const state = {
        tables: {} as Record<string, Row[]>,
        /** role_permissions, per users row (keyed `${org}:${id}`). */
        grants: new Map<string, string[]>(),
        /** Every UPDATE: its table, its patch and the ids it matched. */
        updates: [] as Array<{ table: string; patch: Row; matched: unknown[] }>,
        emits: [] as Array<{ org: unknown; event: string; payload: Record<string, unknown> }>,
        sighted: [] as Array<[string, string]>,
    };
    const nullish = (v: unknown) => v === null || v === undefined;
    const hit = (r: Row, p: Pred): boolean => {
        const v = r[p.col];
        switch (p.op) {
            case 'eq': return !nullish(v) && String(v) === String(p.val);
            case 'neq': return !nullish(v) && String(v) !== String(p.val);
            case 'in': return (p.val as unknown[]).map(String).includes(String(v));
            case 'is': return p.val === null ? nullish(v) : v === p.val;
        }
    };
    /** `user_id.eq.6,discord_id.eq.123` → one OR group. */
    const parseOr = (s: string): Pred[] => s.split(',').map((part) => {
        const m = /^([a-z_]+)\.eq\.(.+)$/.exec(part.trim());
        if (!m) throw new Error(`fake: unmodelled or() member ${part}`);
        return { op: 'eq', col: m[1], val: m[2] };
    });
    /** The user row as getUserById's embed select returns it (toUser reads role.role_permissions and unit.id). */
    const userEmbed = (u: Row): Row => ({
        ...u,
        role: {
            id: u.role_id,
            name: 'role',
            role_permissions: (state.grants.get(`${u.organization_id}:${u.id}`) ?? []).map((name) => ({ permission: { name } })),
        },
        unit: u.unit_id == null ? null : { id: u.unit_id },
        limiting_markers: [],
    });
    const project = (table: string, r: Row, cols: string | null): Row => {
        if (cols === null) return { ...r };
        if (table === 'users' && cols.includes('role:')) return userEmbed(r);
        const out: Row = {};
        for (const c of cols.split(',').map((s) => s.trim()).filter(Boolean)) out[c] = r[c] ?? null;
        return out;
    };

    function from(table: string) {
        const preds: Pred[] = [];
        const ors: Pred[][] = [];
        let verb: 'select' | 'update' = 'select';
        let patch: Row = {};
        let cols: string | null = null;
        let limit: number | null = null;
        const settle = (): { data: Row[] | null; error: { code: string; message: string } | null } => {
            const list = (state.tables[table] ||= []);
            const matched = list.filter((r) => preds.every((p) => hit(r, p)) && ors.every((g) => g.some((p) => hit(r, p))));
            if (verb === 'update') {
                const unknown = Object.keys(patch).filter((k) => !(COLUMNS[table] ?? []).includes(k));
                if (unknown.length) return { data: null, error: { code: 'PGRST204', message: `Could not find the '${unknown[0]}' column` } };
                for (const r of matched) Object.assign(r, patch);
                state.updates.push({ table, patch: { ...patch }, matched: matched.map((r) => r.id) });
            }
            const rows = limit === null ? matched : matched.slice(0, limit);
            return { data: rows.map((r) => project(table, r, cols)), error: null };
        };
        const b = {
            select: (c?: string) => { cols = c ?? null; return b; },
            update: (p: Row) => { verb = 'update'; patch = p; return b; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return b; },
            neq: (col: string, val: unknown) => { preds.push({ op: 'neq', col, val }); return b; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return b; },
            in: (col: string, val: unknown[]) => { preds.push({ op: 'in', col, val }); return b; },
            or: (s: string) => { ors.push(parseOr(s)); return b; },
            order: () => b,
            limit: (n: number) => { limit = n; return b; },
            maybeSingle: async () => {
                const s = settle();
                if (s.error) return { data: null, error: s.error };
                if ((s.data?.length ?? 0) > 1) return { data: null, error: { code: 'PGRST116', message: 'more than one row' } };
                return { data: s.data?.[0] ?? null, error: null };
            },
            single: async () => {
                const s = settle();
                if (s.error) return { data: null, error: s.error };
                if ((s.data?.length ?? 0) !== 1) return { data: null, error: { code: 'PGRST116', message: 'not exactly one row' } };
                return { data: s.data?.[0] ?? null, error: null };
            },
            then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(settle()).then(ok, bad),
        };
        return b;
    }
    return { state, client: { from } };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.client,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: (org: unknown, event: string, payload: Record<string, unknown> = {}) => {
        h.state.emits.push({ org, event, payload });
        return Promise.resolve();
    },
}));
vi.mock('../lib/db/organizations.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations.js')>()),
    // The floor refuses a suspended org; the answer for this suite's living orgs.
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
}));
vi.mock('../lib/db/comms.js', () => ({
    ensureRequestNet: async (organizationId: string, requestId: string) => { h.state.sighted.push([organizationId, requestId]); },
}));

import { reportOwnVoiceChannel } from '../lib/radio';
import { setVoiceChannel } from '../lib/db/users';
import { radioTokenLimiter } from '../lib/authRateLimit';
import { cache } from '../lib/cache';
import { SecurityDenial } from '../lib/errors';
import { systemRoleRows } from './fixtures/upliftRowStore';

const ORG = 'org-a';
const OTHER = 'org-b';
const OP_ROOM = 'op-radio-11111111-1111-4111-8111-111111111111';

const MANAGER = ['user:manage:self', 'radio:manage', 'request:dispatch', 'operations:view'];
const STAFF = ['user:manage:self', 'request:accept', 'operations:view'];
const CLIENT = ['user:manage:self', 'request:create'];

interface Seed { id: number; org?: string; roleId: number; perms: string[]; unitId?: number | null; deleted?: boolean; voice?: string | null }
const user = (s: Seed): Row => {
    const org = s.org ?? ORG;
    h.state.grants.set(`${org}:${s.id}`, s.perms);
    return {
        id: s.id, organization_id: org, unit_id: s.unitId ?? null, role_id: s.roleId, name: `Member ${s.id}`,
        discord_id: `1000000000000000${String(s.id).padStart(2, '0')}`,
        deleted_at: s.deleted ? '2026-09-01T00:00:00Z' : null, voice_channel_name: s.voice ?? null,
    };
};

// Role ids: ORG's system roles are 101 Client, 102 Member, 103 Dispatcher, 104 Admin; 150 is custom.
beforeEach(() => {
    h.state.grants.clear();
    h.state.updates = [];
    h.state.emits = [];
    h.state.sighted = [];
    h.state.tables = {
        users: [
            user({ id: 1, roleId: 103, perms: MANAGER, voice: 'radio-ops' }),                 // the dispatcher (actor)
            user({ id: 2, roleId: 102, perms: STAFF, unitId: 10 }),                            // a member of unit 10
            user({ id: 3, roleId: 101, perms: CLIENT }),                                       // a client
            user({ id: 4, roleId: 102, perms: STAFF, deleted: true, voice: 'radio-ops' }),    // removed
            user({ id: 6, roleId: 102, perms: STAFF, voice: 'radio-ops' }),                    // banned
            user({ id: 7, roleId: 150, perms: [...STAFF, 'admin:access'] }),                  // admin:access, no radio:manage
            user({ id: 8, roleId: 102, perms: STAFF, unitId: 20 }),                            // a member of unit 20
            user({ id: 9, roleId: 103, perms: MANAGER }),                                      // a manager, in no unit
            user({ id: 11, roleId: 101, perms: [...CLIENT, 'radio:manage'] }),                 // a Client with radio:manage drifted on
            user({ id: 50, org: OTHER, roleId: 202, perms: STAFF, voice: 'radio-bravo' }),     // another org's member
        ],
        roles: [...systemRoleRows(ORG, 101), ...systemRoleRows(OTHER, 201)],
        units: [
            { id: 10, organization_id: ORG, has_radio_channel: true, is_restricted: false },
            { id: 20, organization_id: ORG, has_radio_channel: true, is_restricted: false },
            { id: 30, organization_id: ORG, has_radio_channel: false, is_restricted: false },
        ],
        radio_channels: [
            { id: 'dispatch', organization_id: ORG },
            { id: 'ops', organization_id: ORG },
            { id: 'bravo', organization_id: OTHER },
        ],
        service_requests: [
            { id: 'SR-OPEN01', organization_id: ORG, client_id: 3, status: 'Accepted' },
            { id: 'SR-SHUT01', organization_id: ORG, client_id: 3, status: 'Success' },
        ],
        request_responders: [{ request_id: 'SR-OPEN01', user_id: 2 }],
        organization_bans: [
            { id: 1, organization_id: ORG, user_id: 6, discord_id: null, reason: 'x', expires_at: null, banned_at: '2026-09-01T00:00:00Z', lifted_at: null },
        ],
        organizations: [{ id: ORG, features: {} }, { id: OTHER, features: {} }],
    };
    radioTokenLimiter._reset();
    cache.clear();
});

const voiceOf = (id: number, org = ORG) =>
    h.state.tables.users.find((u) => u.id === id && u.organization_id === org)?.voice_channel_name;
const userWrites = () => h.state.updates.filter((u) => u.table === 'users');

describe("user:set_radio_channel is the member's own dock, and only a net they may join", () => {
    it.each([null, undefined, ''])('%s clears it', async (value) => {
        await reportOwnVoiceChannel(ORG, 1, value);
        expect(voiceOf(1)).toBeNull();
        expect(userWrites()).toEqual([{ table: 'users', patch: { voice_channel_name: null }, matched: [1] }]);
    });

    it('stores a net the member may join, as the server derives it', async () => {
        await reportOwnVoiceChannel(ORG, 2, 'radio-unit-010');
        expect(voiceOf(2)).toBe('radio-unit-10');
    });

    it.each([
        ['a client, a standing net', 3, 'radio-dispatch'],
        ["a member, another unit's net", 8, 'radio-unit-10'],
        ["a client, their request's net once closed", 3, 'radio-req-SR-SHUT01'],
        ['any string at all', 2, 'the-bridge'],
        ["an operation's room", 2, OP_ROOM],
        ['a number', 2, 42],
    ])('refuses %s, and writes nothing', async (_label, id, room) => {
        const before = voiceOf(id);
        await expect(reportOwnVoiceChannel(ORG, id, room)).rejects.toBeInstanceOf(SecurityDenial);
        expect(voiceOf(id)).toBe(before);
        expect(userWrites()).toEqual([]);
    });

    it('mints nothing: no budget spent, no net row written', async () => {
        const check = vi.spyOn(radioTokenLimiter, 'check');
        await reportOwnVoiceChannel(ORG, 3, 'radio-req-SR-OPEN01');
        expect(voiceOf(3)).toBe('radio-req-SR-OPEN01');
        expect(check).not.toHaveBeenCalled();
        expect(h.state.sighted).toEqual([]);
        check.mockRestore();
    });

    it('fails closed without an organization', async () => {
        await expect(reportOwnVoiceChannel(undefined, 1, null)).rejects.toThrow('reportOwnVoiceChannel: organizationId is required');
        expect(h.state.updates).toEqual([]);
    });

    it('the action writes the calling member, from the userId the dispatcher forces', async () => {
        const { userActions } = await import('../api/actions/user');
        await userActions['user:set_radio_channel']({ userId: 2, channelName: 'radio-dispatch', organizationId: ORG });
        expect(voiceOf(2)).toBe('radio-dispatch');
        expect(userWrites().map((w) => w.matched)).toEqual([[2]]);
    });
});

describe("setVoiceChannel writes one column, on this org's live row", () => {
    it('writes the column and signals NOBODY', async () => {
        await setVoiceChannel(ORG, 2, 'radio-dispatch');
        await setVoiceChannel(ORG, 2, null);
        expect(userWrites().map((w) => w.patch)).toEqual([{ voice_channel_name: 'radio-dispatch' }, { voice_channel_name: null }]);
        expect(h.state.emits).toEqual([]);
    });

    it("refuses a removed member's row", async () => {
        await expect(setVoiceChannel(ORG, 4, 'radio-dispatch')).rejects.toBeInstanceOf(SecurityDenial);
        expect(voiceOf(4)).toBe('radio-ops');
    });

    it("refuses another org's member", async () => {
        await expect(setVoiceChannel(ORG, 50, 'radio-dispatch')).rejects.toBeInstanceOf(SecurityDenial);
        expect(voiceOf(50, OTHER)).toBe('radio-bravo');
    });

    it('refuses what is not a radio room before anything is written', async () => {
        for (const room of ['lobby', OP_ROOM, 'radio-', `radio-${'x'.repeat(260)}`]) {
            await expect(setVoiceChannel(ORG, 2, room)).rejects.toThrow('setVoiceChannel: not a radio room');
        }
        expect(h.state.updates).toEqual([]);
    });

    it('fails closed without an organization', async () => {
        await expect(setVoiceChannel('', 2, null)).rejects.toThrow('setVoiceChannel: organizationId is required');
        expect(h.state.updates).toEqual([]);
    });
});
