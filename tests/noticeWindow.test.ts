import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The notice window. The org's notices used to be read as the newest 100 by posting date, so a notice left up for
// months fell out of that window behind 100 newer ones that had already come down: gone from every member's home and
// from the desk's Up now. getAnnouncementsState now reads TWO windows, each org-scoped and filtered to the viewer's
// audience IN SQL: every notice up now (to NOTICE_UP_CAP) and the latest to come down (NOTICE_PAST_CAP), each with its
// own list meta. This fake honours the filters the read sends (eq, overlaps, the up `or`, lte, order, limit), so the
// windows are what is proved.
// =============================================================================

type Row = { id: string; organization_id: string; publish_date: string; expiry_date: string | null; audience: string[]; title: string; body: string; author: string; type: string };

const h = vi.hoisted(() => ({
    rows: [] as Row[],
    reads: [] as Array<Array<{ m: string; a: unknown[] }>>,
    // The org's system roles: by default the Client role placed as 9; a test may leave it unplaced or make the read throw.
    systemRoles: (async () => ({ client: { id: 9, name: 'Client' } })) as () => Promise<unknown>,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = () => {
        const chain: Array<{ m: string; a: unknown[] }> = [];
        const preds: Array<(r: Row) => boolean> = [];
        const orders: Array<{ col: keyof Row; asc: boolean }> = [];
        let lim: number | null = null;
        const b: Record<string, unknown> = {};
        const rec = (m: string, a: unknown[]) => { chain.push({ m, a }); };
        b.select = (...a: unknown[]) => { rec('select', a); return b; };
        b.eq = (c: keyof Row, v: unknown) => { rec('eq', [c, v]); preds.push((r) => r[c] === v); return b; };
        b.overlaps = (c: keyof Row, v: string[]) => { rec('overlaps', [c, v]); preds.push((r) => (r[c] as string[]).some((w) => v.includes(w))); return b; };
        b.lte = (c: keyof Row, v: string) => { rec('lte', [c, v]); preds.push((r) => r[c] !== null && Date.parse(String(r[c])) <= Date.parse(v)); return b; };
        b.or = (expr: string) => {
            rec('or', [expr]);
            const m = /^expiry_date\.is\.null,expiry_date\.gt\."([^"]+)"$/.exec(expr);
            if (!m) throw new Error(`unexpected or(): ${expr}`);
            const at = Date.parse(m[1]);
            preds.push((r) => r.expiry_date === null || Date.parse(r.expiry_date) > at);
            return b;
        };
        b.order = (c: keyof Row, o?: { ascending?: boolean }) => { rec('order', [c, o]); orders.push({ col: c, asc: o?.ascending !== false }); return b; };
        b.limit = (n: number) => { rec('limit', [n]); lim = n; return b; };
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
            h.reads.push(chain);
            let out = h.rows.filter((r) => preds.every((p) => p(r)));
            out = [...out].sort((x, y) => {
                for (const { col, asc } of orders) {
                    const a = String(x[col] ?? ''); const z = String(y[col] ?? '');
                    if (a !== z) return (a < z ? -1 : 1) * (asc ? 1 : -1);
                }
                return 0;
            });
            if (lim !== null) out = out.slice(0, lim);
            return Promise.resolve({ data: out.map((r) => ({ ...r })), error: null }).then(onF, onR);
        };
        return b;
    };
    return {
        supabase: { from: () => makeBuilder() },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
        getSystemRoles: () => h.systemRoles(),
        // lib/db/common's own rule: no caller, a Client role that cannot be placed or a read that throws is a Client.
        isClientCaller: async (_o: string, u: { roleId?: number | null } | null | undefined) => {
            if (!u) return true;
            const id = ((await h.systemRoles().catch(() => null)) as { client?: { id?: unknown } } | null)?.client?.id;
            return typeof id !== 'number' || u.roleId === id;
        },
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
        broadcastToOrg: () => {},
        safeFetch: async () => [],
    };
});

const { getAnnouncementsState } = await import('../lib/db');
const { NOTICE_UP_CAP, NOTICE_PAST_CAP } = await import('../lib/orgNotices');

const ORG = 'org-1';
const OTHER = 'org-2';
const DAY = 86_400_000;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const pad = (n: number) => String(n).padStart(4, '0');

const row = (over: Partial<Row> & { id: string }): Row => ({
    organization_id: ORG, publish_date: iso(NOW - DAY), expiry_date: null, audience: ['Member'], title: over.id, body: 'b', author: 'Mira Sovik', type: 'Information', ...over,
});

const MEMBER = { role: 'Member', roleId: 3, permissions: ['request:accept'] };
const ADMIN = { role: 'Admin', roleId: 1, permissions: ['admin:access', 'request:accept'] };
const CLIENT = { role: 'Client', roleId: 9, permissions: [] as string[] };
const MANAGER = { role: 'Admin', roleId: 1, permissions: ['admin:access', 'admin:config:notices'] };

beforeEach(() => {
    h.rows = [];
    h.reads = [];
    h.systemRoles = async () => ({ client: { id: 9, name: 'Client' } });
});

describe('every notice up now is read, not the newest 100', () => {
    // One notice posted 300 days ago with no expiry, then 100 newer ones that all came down yesterday.
    const seed = () => {
        h.rows = [
            row({ id: 'long-running', publish_date: iso(NOW - 300 * DAY) }),
            ...Array.from({ length: 100 }, (_, i) => row({ id: `down-${pad(i)}`, publish_date: iso(NOW - (i + 1) * 3_600_000), expiry_date: iso(NOW - DAY) })),
        ];
    };

    it('a notice published before 100 newer expired ones still shows as up now, for a member and for the desk', async () => {
        seed();
        for (const viewer of [MEMBER, ADMIN, MANAGER]) {
            const { announcements, noticesUpMeta } = await getAnnouncementsState(ORG, viewer);
            expect(announcements.map((a) => a.id)).toContain('long-running');
            expect(noticesUpMeta).toEqual({ cap: NOTICE_UP_CAP, returned: 1, saturated: false, oldestIncludedAt: expect.any(String) });
        }
    });

    it('the past window is the latest to come down, its own cap, and says when it is full', async () => {
        seed();
        h.rows.push(...Array.from({ length: 30 }, (_, i) => row({ id: `older-${pad(i)}`, publish_date: iso(NOW - 400 * DAY), expiry_date: iso(NOW - (50 + i) * DAY) })));
        const { announcements, noticesPastMeta } = await getAnnouncementsState(ORG, MANAGER);
        expect(noticesPastMeta?.cap).toBe(NOTICE_PAST_CAP);
        expect(noticesPastMeta?.saturated).toBe(true);
        // The 100 that came down yesterday are the latest; the 30 older ones are outside the window.
        expect(announcements.filter((a) => a.id.startsWith('older-'))).toEqual([]);
        expect(announcements.filter((a) => a.id.startsWith('down-'))).toHaveLength(100);
    });

    it('one list, newest posted first, each notice once', async () => {
        seed();
        const { announcements } = await getAnnouncementsState(ORG, MEMBER);
        const times = announcements.map((a) => Date.parse(a.publishDate));
        expect([...times].sort((a, z) => z - a)).toEqual(times);
        expect(new Set(announcements.map((a) => a.id)).size).toBe(announcements.length);
        expect(announcements.at(-1)?.id).toBe('long-running');
    });

    it('a notice whose time has come is down, not up (the card\'s rule: up only while its expiry is ahead)', async () => {
        h.rows = [row({ id: 'edge', expiry_date: iso(NOW - 1) }), row({ id: 'ahead', expiry_date: iso(NOW + DAY) })];
        const { noticesUpMeta, noticesPastMeta } = await getAnnouncementsState(ORG, MEMBER);
        expect(noticesUpMeta?.returned).toBe(1);
        expect(noticesPastMeta?.returned).toBe(1);
    });
});

describe('a saturated read says so', () => {
    it('more notices up than the cap: the up meta is saturated and the read holds exactly the cap', async () => {
        h.rows = Array.from({ length: NOTICE_UP_CAP + 5 }, (_, i) => row({ id: `up-${pad(i)}`, publish_date: iso(NOW - i * 60_000) }));
        const { announcements, noticesUpMeta } = await getAnnouncementsState(ORG, MEMBER);
        expect(noticesUpMeta?.saturated).toBe(true);
        expect(noticesUpMeta?.returned).toBe(NOTICE_UP_CAP);
        expect(announcements).toHaveLength(NOTICE_UP_CAP);
    });

    it('the audience runs in SQL before the cap: another audience\'s notices never use up a member\'s window', async () => {
        h.rows = [
            ...Array.from({ length: NOTICE_UP_CAP + 5 }, (_, i) => row({ id: `client-${pad(i)}`, audience: ['Client'], publish_date: iso(NOW - i * 60_000) })),
            row({ id: 'for-members', publish_date: iso(NOW - 30 * DAY) }),
        ];
        const { announcements, noticesUpMeta } = await getAnnouncementsState(ORG, MEMBER);
        expect(announcements.map((a) => a.id)).toEqual(['for-members']);
        expect(noticesUpMeta).toMatchObject({ returned: 1, saturated: false });
        // Both windows carried the viewer's words.
        const overlaps = h.reads.map((c) => c.find((x) => x.m === 'overlaps')?.a);
        expect(overlaps).toEqual([['audience', ['Member']], ['audience', ['Member']]]);
    });
});

describe('the two windows stay org-scoped and viewer-filtered', () => {
    it('every read is scoped to the org; another org\'s notice never arrives', async () => {
        h.rows = [row({ id: 'mine' }), row({ id: 'theirs', organization_id: OTHER })];
        for (const viewer of [MEMBER, MANAGER, undefined]) {
            const { announcements } = await getAnnouncementsState(ORG, viewer);
            expect(announcements.map((a) => a.id)).toEqual(['mine']);
        }
        for (const chain of h.reads) expect(chain).toContainEqual({ m: 'eq', a: ['organization_id', ORG] });
    });

    it('a Client never reads a Member or Admin notice, and reads its own without the poster', async () => {
        h.rows = [
            row({ id: 'm', audience: ['Member'] }), row({ id: 'a', audience: ['Admin'] }), row({ id: 'am', audience: ['Admin', 'Member'] }),
            row({ id: 'c', audience: ['Client'] }), row({ id: 'm-down', audience: ['Member'], expiry_date: iso(NOW - DAY) }),
        ];
        const { announcements } = await getAnnouncementsState(ORG, CLIENT);
        expect(announcements.map((a) => [a.id, a.author])).toEqual([['c', '']]);
    });

    it('an Admin reads the Members\' notices in both windows, and the manager reads every audience', async () => {
        h.rows = [
            row({ id: 'm', audience: ['Member'] }), row({ id: 'a', audience: ['Admin'], publish_date: iso(NOW - 2 * DAY) }),
            row({ id: 'c', audience: ['Client'], publish_date: iso(NOW - 3 * DAY) }),
            row({ id: 'm-down', audience: ['Member'], expiry_date: iso(NOW - DAY), publish_date: iso(NOW - 4 * DAY) }),
        ];
        expect((await getAnnouncementsState(ORG, ADMIN)).announcements.map((a) => a.id)).toEqual(['m', 'a', 'm-down']);
        expect((await getAnnouncementsState(ORG, MANAGER)).announcements.map((a) => a.id)).toEqual(['m', 'a', 'c', 'm-down']);
    });
});

describe('a Client is placed by the Client ROLE ID, never by what its role holds', () => {
    const seedAll = () => {
        h.rows = [
            row({ id: 'm', audience: ['Member'] }), row({ id: 'a', audience: ['Admin'], publish_date: iso(NOW - 2 * DAY) }),
            row({ id: 'c', audience: ['Client'], publish_date: iso(NOW - 3 * DAY) }),
        ];
    };

    it('a member on the system Client role whose role drifted to hold member and admin permissions reads the Client audience alone', async () => {
        seedAll();
        h.systemRoles = async () => ({ client: { id: 9, name: 'Client' } });
        const drifted = { role: 'Admin', roleId: 9, permissions: ['admin:access', 'request:accept', 'user:toggle_duty'] };
        const { announcements } = await getAnnouncementsState(ORG, drifted);
        expect(announcements.map((a) => [a.id, a.author])).toEqual([['c', '']]);
        // Both windows asked the database for the Client words only.
        const overlaps = h.reads.map((c) => c.find((x) => x.m === 'overlaps')?.a);
        expect(overlaps).toEqual([['audience', ['Client']], ['audience', ['Client']]]);
    });

    it('a member on the system Client role whose role drifted to hold admin:config:notices takes no manage bypass (verify round)', async () => {
        seedAll();
        h.systemRoles = async () => ({ client: { id: 9, name: 'Client' } });
        const drifted = { role: 'Client', roleId: 9, permissions: ['admin:config:notices'] };
        const { announcements } = await getAnnouncementsState(ORG, drifted);
        // The Client audience alone, without the poster's name: never every audience, never 'Mira Sovik'.
        expect(announcements.map((a) => [a.id, a.author])).toEqual([['c', '']]);
        const overlaps = h.reads.map((c) => c.find((x) => x.m === 'overlaps')?.a);
        expect(overlaps).toEqual([['audience', ['Client']], ['audience', ['Client']]]);
        // The same permission on any other role is the desk's bypass: every audience, the poster named.
        const { announcements: desk } = await getAnnouncementsState(ORG, { ...drifted, role: 'Admin', roleId: 1 });
        expect(desk.map((a) => [a.id, a.author])).toEqual([['m', 'Mira Sovik'], ['a', 'Mira Sovik'], ['c', 'Mira Sovik']]);
    });

    it('a manager whose role read throws is read as a Client (fail closed), never unfiltered', async () => {
        seedAll();
        h.systemRoles = async () => { throw new Error('roles read failed'); };
        const { announcements } = await getAnnouncementsState(ORG, MANAGER);
        expect(announcements.map((a) => a.id)).toEqual(['c']);
    });

    it('a role read that throws counts as a Client (fail closed)', async () => {
        seedAll();
        h.systemRoles = async () => { throw new Error('roles read failed'); };
        const { announcements } = await getAnnouncementsState(ORG, ADMIN);
        expect(announcements.map((a) => a.id)).toEqual(['c']);
    });

    it('a member on another role still reads by what they hold; an org whose Client role cannot be placed reads everyone as a Client (fail closed, 2026-11-03)', async () => {
        seedAll();
        h.systemRoles = async () => ({ client: { id: 9, name: 'Client' } });
        expect((await getAnnouncementsState(ORG, ADMIN)).announcements.map((a) => a.id)).toEqual(['m', 'a']);
        h.systemRoles = async () => ({});
        expect((await getAnnouncementsState(ORG, ADMIN)).announcements.map((a) => a.id)).toEqual(['c']);
        expect((await getAnnouncementsState(ORG, MANAGER)).announcements.map((a) => a.id)).toEqual(['c']);
        expect((await getAnnouncementsState(ORG, CLIENT)).announcements.map((a) => a.id)).toEqual(['c']);
    });
});
