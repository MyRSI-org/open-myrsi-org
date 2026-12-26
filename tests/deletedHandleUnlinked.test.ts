import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A departed member's handle links nothing new
// =============================================================================
// Deleting an account empties `users.rsi_handle` ('' — the column is NOT NULL), and a member who
// comes back is a live member with '' until they add it again. Two lookups turn a typed RSI handle
// into a member (the v15 dossier's third went with it), and each now.
//   - skips deleted rows (`.is('deleted_at', null)`), so a handle kept from before v16 never
//     attaches a new ad-hoc request and never links an HR case file (whose approval would promote
//     the deleted account).
//   - looks nobody up for a blank handle (the ad-hoc request; the HR path refuses a blank handle
//     before its lookup), since '' now matches every emptied row.
// Behaviour over a stub that HONOURS `.is`, `.ilike` (LIKE semantics, escapes, case-insensitive) and
// `.maybeSingle()`'s "more than one row is an error", with a live control for each path so a lookup
// that silently links nobody cannot pass.

type Row = Record<string, unknown>;
type Filter = [op: string, col: string, val: unknown];
interface Query { table: string; verb: string; select: string; filters: Filter[] }

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Row[]>,
        queries: [] as Query[],
        /** A read fault for the `users` handle lookup (an error the lookup must not read as "nobody"). */
        failHandleLookup: false,
    };
    const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
    /** Postgres LIKE: `\x` is literal x, `%` any run, `_` one character; PostgREST reads `*` as `%`. */
    const likeRe = (pattern: string) => {
        let out = '';
        for (let i = 0; i < pattern.length; i++) {
            const c = pattern[i];
            if (c === '\\' && i + 1 < pattern.length) { out += escapeRe(pattern[++i]); continue; }
            if (c === '%' || c === '*') { out += '[\\s\\S]*'; continue; }
            if (c === '_') { out += '[\\s\\S]'; continue; }
            out += escapeRe(c);
        }
        return new RegExp(`^${out}$`, 'i');
    };
    const test = ([op, col, val]: Filter, r: Row): boolean => {
        if (col.includes('.')) return true; // an embed filter: the parent is not narrowed here
        switch (op) {
            case 'eq': return r[col] === val;
            case 'is': return val === null ? r[col] === null || r[col] === undefined : r[col] === val;
            case 'ilike': return typeof r[col] === 'string' && likeRe(String(val)).test(r[col] as string);
            case 'in': return Array.isArray(val) && val.includes(r[col]);
            default: return true; // or / not / order-only filters: not modelled, never narrow
        }
    };
    function makeBuilder(table: string) {
        const q: Query = { table, verb: 'select', select: '', filters: [] };
        let payload: Row | Row[] | null = null;
        let head = false;
        const settle = (): { data: unknown; error: unknown; count?: number | null } => {
            state.queries.push(q);
            if (q.verb === 'insert') {
                const list = (Array.isArray(payload) ? payload : [payload]) as Row[];
                const base = (state.rows[table] ??= []).length;
                const out = list.map((r, i) => ({ id: r.id ?? `${table}-${base + i + 1}`, ...r }));
                state.rows[table].push(...out);
                return { data: out, error: null };
            }
            const hit = (state.rows[table] ?? []).filter((r) => q.filters.every((f) => test(f, r)));
            if (head) return { data: null, error: null, count: hit.length };
            return { data: hit.map((r) => ({ ...r })), error: null };
        };
        const b: Record<string, unknown> = {};
        const rec = (op: string) => (col: string, val: unknown) => { q.filters.push([op, col, val]); return b; };
        for (const op of ['eq', 'neq', 'is', 'ilike', 'in', 'gt', 'gte', 'lt', 'lte', 'contains']) b[op] = rec(op);
        b.or = (expr: string) => { q.filters.push(['or', '', expr]); return b; };
        b.not = (col: string, _op: string, val: unknown) => { q.filters.push(['not', col, val]); return b; };
        b.order = () => b;
        b.limit = () => b;
        b.range = () => b;
        b.select = (cols?: string, opts?: { head?: boolean }) => { if (q.verb === 'select') q.select = cols ?? ''; if (opts?.head) head = true; return b; };
        b.insert = (p: Row | Row[]) => { q.verb = 'insert'; payload = p; return b; };
        b.update = () => { q.verb = 'update'; return b; };
        b.delete = () => { q.verb = 'delete'; return b; };
        b.single = async () => {
            const r = settle();
            const rows = Array.isArray(r.data) ? r.data : [];
            return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'not one row' } };
        };
        b.maybeSingle = async () => {
            const r = settle();
            if (state.failHandleLookup && table === 'users' && q.filters.some(([op, col]) => op === 'ilike' && col === 'rsi_handle')) {
                return { data: null, error: { code: '57P01', message: 'terminating connection' } };
            }
            const rows = Array.isArray(r.data) ? r.data : [];
            // PostgREST: more than one row is an error, never "the first".
            if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } };
            return { data: rows[0] ?? null, error: null };
        };
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(settle()).then(onF, onR);
        return b;
    }
    return { state, supabase: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    supabase: h.supabase,
    broadcastToOrg: async () => undefined,
    // The request floor is a CLIENT rule, keyed on the Client ROLE ID (1 here).
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: vi.fn().mockResolvedValue(0),
}));
vi.mock('../lib/push', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/push')>()),
    sendPushToStaff: vi.fn().mockResolvedValue(undefined),
    sendPushToUsers: vi.fn().mockResolvedValue(undefined),
    sendPushToPermission: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../lib/db/duty', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/duty')>()),
    getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 2 }),
}));

const { createAdHocServiceRequest, ADHOC_HANDLE_AMBIGUOUS_MESSAGE, ADHOC_HANDLE_UNCHECKED_MESSAGE } = await import('../lib/db/requests');
const { createHRApplication, HR_HANDLE_AMBIGUOUS_MESSAGE, HR_HANDLE_UNCHECKED_MESSAGE } = await import('../lib/db/hr');
const { hrSelfApplicationLimiter } = await import('../lib/authRateLimit');

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const DISPATCHER = 9;
/** Left before v16: the clearing is forward only, so this row still carries its handle. A Client at 0: a gate run against it refuses. */
const OLD_DEPARTED = 6;
const NEW_DEPARTED = 7;
/** Live, in good standing. */
const LIVE = 8;
/** Came back after deleting: live, and no handle yet. */
const RETURNER = 10;

const usersQueries = () => h.state.queries.filter((q) => q.table === 'users');
const handleLookups = () => usersQueries().filter((q) => q.filters.some(([op, col]) => op === 'ilike' && col === 'rsi_handle'));
const inserted = (table: string) => h.state.queries.filter((q) => q.table === table && q.verb === 'insert').length;
const lastRow = (table: string) => (h.state.rows[table] ?? []).at(-1);

beforeEach(() => {
    h.state.queries = [];
    h.state.failHandleLookup = false;
    h.state.rows = {
        service_types: [{ id: 901, organization_id: ORG, name: 'Medical' }, { id: 902, organization_id: ORG, name: 'Rescue' }],
        users: [
            { id: OLD_DEPARTED, organization_id: ORG, rsi_handle: 'OldTimer', deleted_at: '2025-03-01T00:00:00.000Z', role_id: 1, reputation: 0, name: 'Deleted User', discord_id: 'discord-6' },
            { id: NEW_DEPARTED, organization_id: ORG, rsi_handle: '', deleted_at: '2026-09-28T00:00:00.000Z', role_id: 1, reputation: 0, name: 'Deleted User', discord_id: 'discord-7' },
            { id: LIVE, organization_id: ORG, rsi_handle: 'LiveOne', deleted_at: null, role_id: 1, reputation: 50, name: 'Live One', discord_id: 'discord-8' },
            { id: DISPATCHER, organization_id: ORG, rsi_handle: 'Dispatch', deleted_at: null, role_id: 3, reputation: 80, name: 'Dispatch', discord_id: 'discord-9' },
            { id: 11, organization_id: OTHER_ORG, rsi_handle: 'Elsewhere', deleted_at: null, role_id: 1, reputation: 50, name: 'Elsewhere', discord_id: 'discord-11' },
        ],
        service_requests: [],
        hr_applications: [],
    };
    hrSelfApplicationLimiter._reset?.();
});

/** Only the returner holds '' among live rows — the one row a blank lookup would attach to. */
const seedReturner = () => {
    h.state.rows.users = h.state.rows.users.filter((u) => u.id !== NEW_DEPARTED);
    h.state.rows.users.push({ id: RETURNER, organization_id: ORG, rsi_handle: '', deleted_at: null, role_id: 1, reputation: 0, name: 'Back Again', discord_id: 'discord-10' });
};

const adHoc = (handle: string) => createAdHocServiceRequest(
    { unregisteredClientRsiHandle: handle, serviceType: 'Medical', location: 'Port Olisar', description: 'walk-in', urgency: 'Medium' } as never,
    DISPATCHER, ORG,
);

describe('an ad-hoc request (createAdHocServiceRequest)', () => {
    it('live control: a live member\'s handle attaches the request to them, and their standing is checked', async () => {
        await adHoc('liveone');
        expect(lastRow('service_requests')?.client_id).toBe(LIVE);
        expect(usersQueries().some((q) => q.select === 'reputation, role_id' && q.filters.some(([, c, v]) => c === 'id' && v === LIVE))).toBe(true);
    });

    it('a departed member\'s kept handle attaches nothing, and no standing check runs against them', async () => {
        // The departed row is a Client at 0: had it linked, the floor would have refused the filing.
        await adHoc('OldTimer');
        expect(inserted('service_requests')).toBe(1);
        expect(lastRow('service_requests')?.client_id ?? null).toBeNull();
        expect(lastRow('service_requests')?.unregistered_client_rsi_handle).toBe('OldTimer');
        expect(usersQueries().some((q) => q.select === 'reputation, role_id')).toBe(false);
        // Every handle read carried the not-deleted filter and the org.
        expect(handleLookups().length).toBeGreaterThan(0);
        for (const q of handleLookups()) {
            expect(q.filters).toContainEqual(['is', 'deleted_at', null]);
            expect(q.filters).toContainEqual(['eq', 'organization_id', ORG]);
        }
    });

    it.each([[''], ['   ']])('a blank handle %j looks nobody up, even with one handle-less member in the org', async (blank) => {
        seedReturner();
        await adHoc(blank);
        expect(handleLookups()).toEqual([]);
        expect(lastRow('service_requests')?.client_id ?? null).toBeNull();
        expect(usersQueries().some((q) => q.select === 'reputation, role_id')).toBe(false);
    });

    it('a handle with surrounding spaces is looked up trimmed', async () => {
        await adHoc('  LiveOne ');
        expect(lastRow('service_requests')?.client_id).toBe(LIVE);
    });

    it('another org\'s member is never linked', async () => {
        await adHoc('Elsewhere');
        expect(lastRow('service_requests')?.client_id ?? null).toBeNull();
    });

    // Fold 3 review: "nobody" only when the lookup SAID nobody. Filing unlinked skips the client's
    // reputation floor, so a failed or ambiguous lookup refuses in words and files nothing.
    it('a lookup that failed files nothing: it is not "an unregistered walk-in"', async () => {
        h.state.failHandleLookup = true;
        await expect(adHoc('LiveOne')).rejects.toThrow(ADHOC_HANDLE_UNCHECKED_MESSAGE);
        expect(inserted('service_requests')).toBe(0);
    });

    it('two live members with one handle (any case) file nothing: the floor cannot say whose standing to check', async () => {
        h.state.rows.users.push({ id: 12, organization_id: ORG, rsi_handle: 'liveone', deleted_at: null, role_id: 1, reputation: 0, name: 'Twin', discord_id: 'discord-12' });
        await expect(adHoc('LiveOne')).rejects.toThrow(ADHOC_HANDLE_AMBIGUOUS_MESSAGE);
        expect(inserted('service_requests')).toBe(0);
    });
});

const recruiter = { id: DISPATCHER, permissions: ['hr:recruiter'], rsiHandle: 'Dispatch' };
const fileFor = (handle: string) => createHRApplication({
    rsiHandle: handle, name: 'Walk In', discordId: 'typed-discord', referral: 'RECRUITER', notes: 'n', userId: DISPATCHER, user: recruiter,
} as never, ORG);

describe('an HR case file (createHRApplication)', () => {
    it('live control: a live member\'s handle links the case file to them', async () => {
        await fileFor('LiveOne');
        expect(lastRow('hr_applications')).toMatchObject({ linked_user_id: LIVE, applicant_name: 'Live One', applicant_discord_id: 'discord-8' });
    });

    // Checked trimmed, so matched and stored trimmed.
    it('a handle pasted with spaces links and is stored as it was checked', async () => {
        await fileFor('  LiveOne ');
        expect(lastRow('hr_applications')).toMatchObject({ rsi_handle: 'LiveOne', linked_user_id: LIVE });
    });

    it('a departed member\'s kept handle links nobody: the typed name and Discord id stand, and no approval can promote the deleted account', async () => {
        await fileFor('OldTimer');
        const row = lastRow('hr_applications');
        expect(row).toMatchObject({ linked_user_id: null, applicant_name: 'Walk In', applicant_discord_id: 'typed-discord', rsi_handle: 'OldTimer' });
        expect(JSON.stringify(row)).not.toContain('discord-6');
        expect(handleLookups()[0].filters).toContainEqual(['is', 'deleted_at', null]);
    });

    it('a blank handle is refused before any lookup', async () => {
        seedReturner();
        await expect(fileFor('')).rejects.toThrow('That is not a valid RSI handle.');
        expect(handleLookups()).toEqual([]);
        expect(inserted('hr_applications')).toBe(0);
    });

    it('a lookup that failed, or that matched two live members, files no unlinked case file', async () => {
        h.state.failHandleLookup = true;
        await expect(fileFor('LiveOne')).rejects.toThrow(HR_HANDLE_UNCHECKED_MESSAGE);
        h.state.failHandleLookup = false;
        h.state.rows.users.push({ id: 12, organization_id: ORG, rsi_handle: 'LIVEONE', deleted_at: null, role_id: 1, reputation: 0, name: 'Twin', discord_id: 'discord-12' });
        await expect(fileFor('LiveOne')).rejects.toThrow(HR_HANDLE_AMBIGUOUS_MESSAGE);
        expect(inserted('hr_applications')).toBe(0);
    });
});

// A handle is one LIVE member's, so a member who left and came back on a new account shares it with their departed (not
// deleted) row. Both lookups take the live one; only two live members are ambiguous; a departed row alone answers as it
// did (it is linked, and on the ad-hoc path its standing is checked).
describe('a handle a departed row shares with a live member', () => {
    const LEFT_ROW = 13;
    const seedLeft = (handle: string, over: Row = {}) => h.state.rows.users.push({
        id: LEFT_ROW, organization_id: ORG, rsi_handle: handle, deleted_at: null, departed_at: '2026-10-01T00:00:00.000Z', role_id: 1, reputation: 50, name: 'Left Before', discord_id: 'discord-13', ...over,
    });

    it('the ad-hoc request and the case file link the live member, not the departed row', async () => {
        seedLeft('LIVEONE');
        await adHoc('liveone');
        expect(lastRow('service_requests')?.client_id).toBe(LIVE);
        await fileFor('LiveOne');
        expect(lastRow('hr_applications')).toMatchObject({ linked_user_id: LIVE, applicant_discord_id: 'discord-8' });
    });

    it('two live members still refuse both, in words that ask nobody to change a handle', async () => {
        seedLeft('LiveOne');
        h.state.rows.users.push({ id: 12, organization_id: ORG, rsi_handle: 'liveone', deleted_at: null, departed_at: null, role_id: 1, reputation: 50, name: 'Twin', discord_id: 'discord-12' });
        await expect(adHoc('LiveOne')).rejects.toThrow(ADHOC_HANDLE_AMBIGUOUS_MESSAGE);
        await expect(fileFor('LiveOne')).rejects.toThrow(HR_HANDLE_AMBIGUOUS_MESSAGE);
        for (const words of [ADHOC_HANDLE_AMBIGUOUS_MESSAGE, HR_HANDLE_AMBIGUOUS_MESSAGE]) expect(words).not.toMatch(/change/i);
        expect(inserted('service_requests') + inserted('hr_applications')).toBe(0);
    });

    it('a departed row alone answers as before: linked, its standing checked on the ad-hoc path', async () => {
        seedLeft('GoneAway');
        await adHoc('goneaway');
        expect(lastRow('service_requests')?.client_id).toBe(LEFT_ROW);
        expect(usersQueries().some((q) => q.select === 'reputation, role_id' && q.filters.some(([, c, v]) => c === 'id' && v === LEFT_ROW))).toBe(true);
        await fileFor('GoneAway');
        expect(lastRow('hr_applications')).toMatchObject({ linked_user_id: LEFT_ROW });
    });
});
