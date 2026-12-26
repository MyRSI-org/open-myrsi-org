// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// An ask is owed work to whoever can GIVE it (`access_ask`, action, source access_ask, subject the ask's uuid). Every path
// leaves no open row behind.
//   - the member gains it by a role move or a grant change no hook sees, or an office seat: the clock grants (told);
//   - a decline (named to the decider, told, the words kept, the cool-down); a decline of an ask now held closes as granted;
//   - a withdrawal (system:withdrawn, nobody told, a day's cool-down);
//   - the member gone (accessAsksMemberGone, the ask deleted) or moved to the Client role with no site seeing it (the clock);
//   - the module off, or the key off the list: the clock closes (told);
//   - a recipient gone (their own copy), a recipient no longer able (the clock, their own copy), an ask with no copy left owed
//     again; a resolve that failed before a delete: platform_daily's orphan pass; closed asks past 180 days deleted;
//   - a failed holder read closes nothing.
//
// Mutation-proved (each red, each restored): the granted branch dropped from settleAccessAsks (the clock grants nobody: red);
// a failed holder read taken as "not held" AND the ask closed (red: closed on a failed read); accessAsksMemberGone's delete
// dropped (the words outlive the member: red); the no_longer_able resolve dropped (red); the orphan pass dropped (red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/accessAsksDb')).supabaseServerMock());

const h = vi.hoisted(() => ({
    notifies: [] as Array<Record<string, unknown>>,
    resolves: [] as Array<Record<string, unknown>>,
    resolveFails: false,
    officeHeld: new Set<string>(),
    officeUnread: false,
    switches: {} as Record<string, boolean | null>,
    /** Run once inside the next notify(), before its rows are written (a close racing an owe). */
    duringNotify: null as null | ((i: Record<string, unknown>) => Promise<unknown>),
}));

vi.mock('../lib/db/notifications', async (orig) => {
    const { db } = await import('./fixtures/accessAsksDb');
    const { formatResolvedBy } = await import('../lib/notificationSpine');
    return {
        ...(await orig<typeof import('../lib/db/notifications')>()),
        notify: async (i: Record<string, unknown>) => {
            h.notifies.push(i);
            const during = h.duringNotify;
            h.duringNotify = null;
            if (during) await during(i);
            const users = ((i.to as { users: number[] }).users ?? []).filter((u) => !((i.excludeUserIds as number[] | undefined) ?? []).includes(u));
            for (const u of users) {
                db.tables.notifications.push({
                    id: ++db.seq, organization_id: i.organizationId, user_id: u, kind: i.kind, source: i.source ?? null, source_id: i.sourceId ?? null,
                    type: i.type, title: i.title, body: i.body ?? null, metadata: i.metadata ?? {}, resolved_at: null, resolved_by: null,
                });
            }
            return { recipientIds: users, notificationIds: [] };
        },
        resolveNotifications: async (i: Record<string, unknown>) => {
            if (h.resolveFails) throw new Error('resolve failed');
            h.resolves.push(i);
            let n = 0;
            for (const r of db.tables.notifications) {
                if (r.organization_id === i.organizationId && r.source === i.source && r.source_id === i.sourceId && r.kind === 'action'
                    && r.resolved_at === null && (i.scope !== 'self' || r.user_id === i.userId)) {
                    r.resolved_at = new Date().toISOString();
                    r.resolved_by = formatResolvedBy(i.resolvedBy as Parameters<typeof formatResolvedBy>[0]);
                    n++;
                }
            }
            return n;
        },
    };
});
vi.mock('../lib/db/officeGrants', async (orig) => ({
    ...(await orig<typeof import('../lib/db/officeGrants')>()),
    officeHoldersOf: async () => (h.officeUnread ? { state: 'unread' } : { state: 'none' }),
    memberOfficeHold: async (_org: string, userId: number, _role: number, permission: string) =>
        (h.officeUnread ? 'unread' : h.officeHeld.has(`${userId}|${permission}`) ? 'held' : 'not_held'),
}));
vi.mock('../lib/db/common', async (orig) => ({
    ...(await orig<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    moduleSwitchOf: async (_org: string, key: string) => (key in h.switches ? h.switches[key] : true),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { db, seedOrg, ROLE, PERMS, fakeSupabase } = await import('./fixtures/accessAsksDb');
const A = await import('../lib/db/accessAsks');

let n = 0;
let ORG = '';
const ASKER = 20;

beforeEach(() => {
    ORG = `org-b9-pairs-${++n}`;
    seedOrg(ORG);
    h.notifies = [];
    h.resolves = [];
    h.resolveFails = false;
    h.officeHeld = new Set();
    h.officeUnread = false;
    h.switches = {};
    h.duringNotify = null;
});

const pid = (name: string) => 100 + PERMS.indexOf(name);
const askRow = (id: string) => db.tables.access_asks.find((r) => r.id === id);
const owed = (id: string) => db.tables.notifications.filter((r) => r.source === 'access_ask' && r.source_id === id && r.kind === 'action');
const openOwed = (id: string) => owed(id).filter((r) => r.resolved_at === null);
const told = (member: number) => db.tables.notifications.filter((r) => r.kind === 'fyi' && r.user_id === member).map((r) => r.type);
const user = (id: number) => db.tables.users.find((u) => u.id === id)!;
const ask = (member = ASKER, key = 'recruitment', reason = 'I run onboarding for my unit') => A.askAccess(ORG, member, { key, reason });
const clock = () => A.runAccessAsksClock();

describe('the opening: owed to whoever can give it, nobody else', () => {
    it('the Admin role by id and a manager holding the name exactly; never a manager without it, a holder who cannot give, the banned or the asker', async () => {
        const { id } = await ask();
        expect(askRow(id)).toMatchObject({ status: 'open', reason: 'I run onboarding for my unit', member_id: ASKER, ask_key: 'recruitment' });
        expect(owed(id).map((r) => r.user_id).sort()).toEqual([10, 11]);
        expect(owed(id).every((r) => r.type === 'access_ask')).toBe(true);
    });

    it('refused in words, nothing written: off the list, already held, the module off, a double press, nobody who can give', async () => {
        await expect(A.askAccess(ORG, ASKER, { key: 'finances', reason: 'x' })).rejects.toThrow('That cannot be asked for here.');
        await expect(A.askAccess(ORG, 13, { key: 'recruitment', reason: 'x' })).rejects.toThrow('You already have this.');
        await expect(A.askAccess(ORG, ASKER, { key: 'recruitment', reason: '   ' })).rejects.toThrow('Say why you need it.');
        h.switches.hr = false;
        await expect(ask()).rejects.toThrow('That module is switched off here.');
        h.switches.hr = null;
        await expect(ask()).rejects.toThrow('Could not check who can give this. Try again.');
        h.switches = {};
        await ask();
        await expect(ask()).rejects.toThrow('You already asked.');
        user(10).role_id = ROLE.member; // no Admin left: nobody holds academy:view exactly on a managing role
        await expect(ask(ASKER, 'my_courses')).rejects.toThrow('Nobody here can give this yet.');
        expect(db.tables.access_asks.filter((r) => r.ask_key !== 'recruitment')).toEqual([]);
    });
});

describe('gains it by any route: the clock grants', () => {
    it('a role move no hook sees', async () => {
        const { id } = await ask();
        user(ASKER).role_id = ROLE.hr;
        expect((await clock()).granted).toBe(1);
        expect(askRow(id)).toMatchObject({ status: 'granted' });
        expect(openOwed(id)).toEqual([]);
        expect(owed(id).every((r) => r.resolved_by === 'system:granted')).toBe(true);
        expect(told(ASKER)).toEqual(['access_ask_granted']);
    });

    it("a grant added to the member's role, and an office seat", async () => {
        const one = await ask();
        db.tables.role_permissions.push({ role_id: ROLE.member, permission_id: pid('hr:view') });
        const two = await ask(21, 'government');
        h.officeHeld.add('21|gov:view');
        await clock();
        expect(askRow(one.id)?.status).toBe('granted');
        expect(askRow(two.id)?.status).toBe('granted');
        expect([...openOwed(one.id), ...openOwed(two.id)]).toEqual([]);
    });

    it('a failed holder read closes nothing (the office half unread, then the grants unread)', async () => {
        const { id } = await ask();
        h.officeUnread = true;
        const pass = await clock();
        expect(pass.left).toBe(1);
        expect(askRow(id)?.status).toBe('open');
        expect(openOwed(id).length).toBe(2);
        h.officeUnread = false;
        db.faults.add('role_permissions:select');
        await clock();
        expect(askRow(id)?.status).toBe('open');
        expect(openOwed(id).length).toBe(2);
        expect(told(ASKER)).toEqual([]);
    });
});

describe('a decline, a withdrawal', () => {
    it('a decline in words: named to the decider, the member told, the words theirs to read, asking again cools for 7 days', async () => {
        const { id } = await ask();
        expect(await A.declineAccessAsk(ORG, 11, { id, words: 'Ask your unit lead first' })).toEqual({ id, outcome: 'declined' });
        expect(askRow(id)).toMatchObject({ status: 'declined', decline_words: 'Ask your unit lead first', decided_by: 11 });
        expect(openOwed(id)).toEqual([]);
        expect(owed(id).every((r) => r.resolved_by === 'user:11')).toBe(true);
        expect(told(ASKER)).toEqual(['access_ask_declined']);
        const mine = (await A.readMyAccessAsks(ORG, ASKER)).asks[0];
        expect(mine).toMatchObject({ id, key: 'recruitment', status: 'declined', words: 'Ask your unit lead first' });
        expect(Date.parse(mine.askAgainAt!) - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
        expect(Object.keys(mine)).not.toContain('decidedBy');
        await expect(ask()).rejects.toThrow('You asked for this recently.');
    });

    it('refuses the decider their own ask, an ask already closed, missing words; another org\'s id is a denial', async () => {
        const { id } = await ask(12, 'recruitment');
        await expect(A.declineAccessAsk(ORG, 12, { id, words: 'no' })).rejects.toThrow('You cannot decline your own ask.');
        await expect(A.declineAccessAsk(ORG, 11, { id, words: ' ' })).rejects.toThrow('Say why it was declined.');
        await A.withdrawAccessAsk(ORG, 12, id);
        await expect(A.declineAccessAsk(ORG, 11, { id, words: 'no' })).rejects.toThrow('This ask was already closed.');
        await expect(A.declineAccessAsk(`${ORG}-other`, 11, { id, words: 'no' })).rejects.toMatchObject({ name: 'SecurityDenial' });
    });

    it('a decline of an ask the member now holds closes it as granted and says so', async () => {
        const { id } = await ask();
        user(ASKER).role_id = ROLE.hr;
        const out = await A.declineAccessAsk(ORG, 11, { id, words: 'no' });
        expect(out).toMatchObject({ outcome: 'granted', message: 'They have it now, so the ask was closed.' });
        expect(askRow(id)?.status).toBe('granted');
        expect(openOwed(id)).toEqual([]);
    });

    it('a withdrawal: system:withdrawn, nobody told, a day before asking again; only the member\'s own open ask', async () => {
        const { id } = await ask();
        await expect(A.withdrawAccessAsk(ORG, 21, id)).rejects.toThrow('This ask was already closed.');
        await A.withdrawAccessAsk(ORG, ASKER, id);
        expect(askRow(id)?.status).toBe('withdrawn');
        expect(openOwed(id)).toEqual([]);
        expect(owed(id).every((r) => r.resolved_by === 'system:withdrawn')).toBe(true);
        expect(told(ASKER)).toEqual([]);
        await expect(ask()).rejects.toThrow('You asked for this recently.');
    });
});

describe('gone, closed, no longer able', () => {
    it('the member gone: their asks deleted with their words, every owed row resolved, nobody told', async () => {
        const { id } = await ask();
        await A.accessAsksMemberGone(ORG, ASKER);
        expect(db.tables.access_asks).toEqual([]);
        expect(openOwed(id)).toEqual([]);
        expect(owed(id).every((r) => r.resolved_by === 'system:gone')).toBe(true);
        expect(told(ASKER)).toEqual([]);
    });

    it('moved to the Client role with no site seeing it: the clock deletes', async () => {
        const { id } = await ask();
        user(ASKER).role_id = ROLE.client;
        expect((await clock()).gone).toBe(1);
        expect(askRow(id)).toBeUndefined();
        expect(openOwed(id)).toEqual([]);
    });

    it('the module off, or the key off the list: closed, the member told', async () => {
        const { id } = await ask();
        db.tables.access_asks.push({ id: '00000000-0000-4000-8000-0000000000aa', organization_id: ORG, member_id: 21, ask_key: 'finances', reason: 'x', status: 'open', closed_at: null, created_at: new Date().toISOString() });
        h.switches.hr = false;
        await clock();
        expect(askRow(id)?.status).toBe('closed');
        expect(askRow('00000000-0000-4000-8000-0000000000aa')?.status).toBe('closed');
        expect(openOwed(id)).toEqual([]);
        expect(owed(id).every((r) => r.resolved_by === 'system:closed')).toBe(true);
        expect(told(ASKER)).toEqual(['access_ask_closed']);
    });

    it('a recipient gone (their own copy), one no longer able (the clock, their own copy), an ask with no copy owed again', async () => {
        const { id } = await ask();
        user(11).deleted_at = new Date().toISOString();
        await A.accessAsksMemberGone(ORG, 11);
        expect(owed(id).find((r) => r.user_id === 11)?.resolved_by).toBe('system:gone');
        expect(openOwed(id).map((r) => r.user_id)).toEqual([10]);
        user(10).role_id = ROLE.member;
        await clock();
        expect(owed(id).find((r) => r.user_id === 10)?.resolved_by).toBe('system:no_longer_able');
        expect(openOwed(id)).toEqual([]);
        expect(askRow(id)?.status).toBe('open');
        db.tables.role_permissions.push({ role_id: ROLE.managersOnly, permission_id: pid('hr:view') });
        expect((await clock()).owed).toBe(1);
        expect(openOwed(id).map((r) => r.user_id)).toEqual([12]);
    });
});

describe("platform_daily's two cleanups", () => {
    it('an owed row whose ask is gone (the resolve failed before the delete) is resolved system:gone', async () => {
        const { id } = await ask();
        h.resolveFails = true;
        await A.accessAsksMemberGone(ORG, ASKER);
        expect(db.tables.access_asks).toEqual([]);
        expect(openOwed(id).length).toBe(2);
        h.resolveFails = false;
        expect((await A.pruneAccessAsks()).orphans.total).toBe(2);
        expect(openOwed(id)).toEqual([]);
    });

    it('closed asks past 180 days go, their words with them; an open ask never', async () => {
        const old = new Date(Date.now() - 181 * 86_400_000).toISOString();
        db.tables.access_asks.push(
            { id: '00000000-0000-4000-8000-0000000000b1', organization_id: ORG, member_id: 21, ask_key: 'intel', reason: 'x', status: 'declined', decline_words: 'no', closed_at: old, created_at: old },
            { id: '00000000-0000-4000-8000-0000000000b2', organization_id: ORG, member_id: 21, ask_key: 'government', reason: 'x', status: 'open', closed_at: null, created_at: old },
        );
        const out = await A.pruneAccessAsks();
        expect(out.pruned).toEqual({ total: 1, byOrg: { [ORG]: 1 } });
        expect(db.tables.access_asks.map((r) => r.id)).toEqual(['00000000-0000-4000-8000-0000000000b2']);
    });
});

describe('the reads', () => {
    it('the queue: open asks oldest first, the member as a chip, its meta; nothing closed', async () => {
        const one = await ask();
        const two = await ask(21, 'government');
        await A.withdrawAccessAsk(ORG, 21, two.id);
        const q = await A.readAccessAskQueue(ORG, undefined);
        expect(q.asks.map((r) => r.id)).toEqual([one.id]);
        expect(q.asks[0]).toMatchObject({ memberId: ASKER, member: { id: ASKER, name: `Member ${ASKER}` }, key: 'recruitment', reason: 'I run onboarding for my unit' });
        expect(q.meta).toEqual({ cap: 50, returned: 1, saturated: false, oldestIncludedAt: null });
        expect(q.next).toBeNull();
    });

    it('a failed read is a failure, never an empty list', async () => {
        db.faults.add('access_asks:select');
        await expect(A.readAccessAskQueue(ORG, undefined)).rejects.toThrow();
        await expect(A.readMyAccessAsks(ORG, ASKER)).rejects.toThrow('Could not read your requests.');
    });
});

// ── The review's three ─────────────────────────────────────────────────────────────────────

/** Run `during` once, just before the next `verb` request on `table` that `match` picks is answered (a write racing it). */
function onceBefore(table: string, verb: 'select' | 'delete', match: (cols?: string) => boolean, during: () => Promise<unknown>): () => void {
    const realFrom = fakeSupabase.from;
    let armed = true;
    const wrap = <Q extends PromiseLike<unknown>>(q: Q): Q => {
        if (!armed) return q;
        armed = false;
        const answer = q.then.bind(q);
        (q as unknown as { then: unknown }).then = (ok: never, bad: never) => during().then(() => answer(ok, bad));
        return q;
    };
    (fakeSupabase as { from: typeof realFrom }).from = ((t: string) => {
        const api = realFrom(t);
        if (t !== table) return api;
        return {
            ...api,
            select: (cols?: string, opts?: { count?: string; head?: boolean }) => {
                const q = api.select(cols, opts);
                return verb === 'select' && match(cols) ? wrap(q) : q;
            },
            delete: () => (verb === 'delete' ? wrap(api.delete()) : api.delete()),
        };
    }) as typeof realFrom;
    return () => { (fakeSupabase as { from: typeof realFrom }).from = realFrom; };
}
const copiesRead = (cols?: string) => cols === 'user_id';

describe('a close that lands while an ask is owed: no row is left open', () => {
    it('the clock: a decline between its read of the open asks and its owe', async () => {
        const { id } = await ask();
        const restore = onceBefore('notifications', 'select', copiesRead, () => A.declineAccessAsk(ORG, 11, { id, words: 'Not this month' }));
        try { await clock(); } finally { restore(); }
        expect(askRow(id)?.status).toBe('declined');
        expect(openOwed(id)).toEqual([]);
    });

    it('the clock: a withdrawal in the same window', async () => {
        const { id } = await ask();
        const restore = onceBefore('notifications', 'select', copiesRead, () => A.withdrawAccessAsk(ORG, ASKER, id));
        try { await clock(); } finally { restore(); }
        expect(askRow(id)?.status).toBe('withdrawn');
        expect(openOwed(id)).toEqual([]);
    });

    it('the ask itself: withdrawn from another tab while it was being owed', async () => {
        h.duringNotify = (i) => A.withdrawAccessAsk(ORG, ASKER, i.sourceId as string);
        const { id } = await ask();
        expect(askRow(id)?.status).toBe('withdrawn');
        expect(owed(id).map((r) => r.user_id).sort()).toEqual([10, 11]);
        expect(openOwed(id)).toEqual([]);
    });

    it('a gone site: an owe that lands before its delete is resolved after it', async () => {
        const { id } = await ask();
        for (const r of owed(id)) r.resolved_at = new Date().toISOString(); // no copy left: the next pass owes it again
        const restore = onceBefore('access_asks', 'delete', () => true, () => A.settleAccessAsks(ORG));
        try { await A.accessAsksMemberGone(ORG, ASKER); } finally { restore(); }
        expect(askRow(id)).toBeUndefined();
        expect(owed(id).length).toBeGreaterThan(2); // the pass did owe it again
        expect(openOwed(id)).toEqual([]);
    });
});

describe('the twin keys: one access, one ask', () => {
    it('a decline through the People Ops widget cools the People Ops page', async () => {
        const { id } = await ask(ASKER, 'recruitment');
        await A.declineAccessAsk(ORG, 11, { id, words: 'Not this month' });
        await expect(ask(ASKER, 'view:people-ops')).rejects.toThrow('You asked for this recently.');
        await expect(ask(ASKER, 'recruitment')).rejects.toThrow('You asked for this recently.');
    });

    it("an open ask through the page is the widget's ask too: never two open, never owed twice; another access is its own", async () => {
        await ask(ASKER, 'view:people-ops');
        const told = h.notifies.length;
        await expect(ask(ASKER, 'recruitment')).rejects.toThrow('You already asked.');
        expect(h.notifies.length).toBe(told);
        expect(db.tables.access_asks.filter((r) => r.member_id === ASKER && r.status === 'open')).toHaveLength(1);
        await expect(ask(ASKER, 'my_courses')).resolves.toMatchObject({ id: expect.any(String) });
    });
});

describe('the clock at volume', () => {
    it('a tick that runs out of time hands its place to the next, so the tail is reached', async () => {
        const first = await ask(ASKER);
        const later = await ask(21);
        user(21).role_id = ROLE.hr; // 21 gains it by a route no hook sees
        type Resume = Awaited<ReturnType<typeof A.runAccessAsksClock>>['resume'];
        let resume: Resume = null;
        const places: Resume[] = [];
        for (let tick = 0; tick < 2; tick++) {
            // Time runs out once one ask's work is done (its copies read): the 240 s at volume, in miniature.
            let expired = false;
            const restore = onceBefore('notifications', 'select', copiesRead, async () => { expired = true; });
            const base = Date.now();
            const spy = vi.spyOn(Date, 'now').mockImplementation(() => (expired ? base + 1e9 : base));
            try {
                resume = (await A.runAccessAsksClock({ stopAtMs: base + 1000, resume })).resume;
                places.push(resume);
            } finally { spy.mockRestore(); restore(); }
        }
        expect(places[0]).toMatchObject({ org: ORG, after: { id: first.id } });
        expect(askRow(later.id)?.status).toBe('granted');
        expect(places[1]).toBeNull(); // the last open ask reached: the next tick starts at the head again
        expect(askRow(first.id)?.status).toBe('open');
    });

    it('one pass reads who can give once per access, however many ask for it', async () => {
        await ask(ASKER);
        await ask(21);
        await ask(12);
        db.calls = [];
        await clock();
        expect(db.calls.filter((c) => c.table === 'organization_bans')).toHaveLength(1);
    });
});
