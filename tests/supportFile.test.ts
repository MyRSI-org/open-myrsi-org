// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Filing a bug or an ask (lib/db/support/file.ts)
// =============================================================================
// The writer over a fake of PostgREST and 046's CHECKs (tests/fixtures/supportDb.ts). Every refusal writes nothing.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
// The two readers the Marketplace's live-work asks reach (lib/db/marketplace/liveWork.ts), stood in for here.
const mk = vi.hoisted(() => ({ readContracts: vi.fn(), reportDesk: vi.fn() }));
vi.mock('../lib/db/marketplace/reads/contracts', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/marketplace/reads/contracts')>()),
    readContracts: mk.readContracts,
}));
vi.mock('../lib/db/marketplace/moderation', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/marketplace/moderation')>()),
    reportDesk: mk.reportDesk,
}));

const { resetSupportWorld, seedUser, world, reports, events, ORG, OTHER_ORG, CLIENT_ROLE, fakeSupabase } = await import('./fixtures/supportDb');
const { fileSupportReport, filingLimitWords, suggestedLane, SUPPORT_FILE_WORDS } = await import('../lib/db/support/file');
const { supportActions } = await import('../api/actions/support');
const { pickEnvelope } = await import('../lib/support/envelope');
const { supportFingerprint } = await import('../lib/support/fingerprint');
const { HELP_ANSWER_ENTRIES } = await import('../lib/help/answerIds');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');
const { BadRequest } = await import('../api/actions/badRequest');

const T0 = Date.parse('2026-11-08T12:00:00.000Z');
const MEMBER = { id: 11, roleId: 2, permissions: ['request:dispatch', 'user:toggle_duty'] };
const CLIENT = { id: 12, roleId: CLIENT_ROLE, permissions: ['request:create', 'marketplace:view'] };
const OTHER = { id: 13, roleId: 2, permissions: [] as string[] };
const STRANGER = { id: 21, roleId: 2, permissions: [] as string[] };

const at = (ms: number) => vi.setSystemTime(new Date(ms));
const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };
const nothingWritten = () => { expect(reports()).toEqual([]); expect(events()).toEqual([]); };

/** The sheet's nine lines, as a browser would send them. */
const sheet = (over: Record<string, unknown> = {}) => ({
    screen: { view: 'dispatch', record: 'SR-4471' },
    build: { version: '16.0.0', deploy: 'd4a91f2' },
    when: { timeZone: 'Europe/London' },
    running: { app: 'installed', browser: 'Chrome 141', os: 'Win' },
    viewport: { width: 1512, height: 842, zoom: 125 },
    role: { name: 'Responder', clearance: { level: 2, name: 'L2' }, onDuty: true },
    network: { online: true, realtime: 'connected' },
    clicks: ['Refuse', 'Open SR-4471', 'Dispatch'],
    console: ['GET /api/query 500'],
    struck: [],
    ...over,
});
const bug = (who: { id: number; roleId: number; permissions: string[] }, over: Record<string, unknown> = {}, words = 'Refuse is greyed out', org = ORG) =>
    fileSupportReport(org, who, 'bug', { words, envelope: sheet(over) });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at(T0);
    resetSupportWorld();
    seedUser({ id: 11, roleName: 'Responder', clearance: { level: 2, name: 'L2' }, onDuty: false });
    seedUser({ id: 12, roleName: 'Client', clearance: null });
    seedUser({ id: 13, roleName: 'Responder' });
    seedUser({ id: 21, org: OTHER_ORG, roleName: 'Admin' });
});
afterEach(() => { vi.useRealTimers(); });

describe('a Client files', () => {
    it('a bug from a screen a Client opens: with the org, their own row, one filed event', async () => {
        const r = await bug(CLIENT, { screen: { view: 'requests', record: null } });
        expect(r.witnessed).toBe(false);
        expect(reports()).toHaveLength(1);
        expect(reports()[0]).toMatchObject({ id: r.reportId, organization_id: ORG, kind: 'bug', reporter_id: 12, screen: 'requests', state: 'with_org', words: 'Refuse is greyed out' });
        expect(events()).toEqual([expect.objectContaining({ report_id: r.reportId, actor: 'member', actor_user_id: 12, act: 'filed', words: null })]);
    });

    it('an ask, with what they do today, in Feature asks', async () => {
        const r = await fileSupportReport(ORG, CLIENT, 'ask', { words: 'A minimum stock level', whatInstead: 'A spreadsheet', envelope: sheet({ screen: { view: 'dashboard', record: null } }) });
        expect(reports()[0]).toMatchObject({ id: r.reportId, kind: 'ask', lane: 'ask', what_instead: 'A spreadsheet', blocking: false });
    });

    it('the Marketplace on for Clients: a Client reports from it; the switches unread: refused', async () => {
        world.features = { marketplace: { enabled: true } };
        await bug(CLIENT, { screen: { view: 'marketplace', record: null } });
        expect(reports()).toHaveLength(1);
        resetSupportWorld();
        seedUser({ id: 12, roleName: 'Client' });
        world.featuresFail = true;
        const e = await caught(bug(CLIENT, { screen: { view: 'marketplace', record: null } }));
        expect(e).toBeInstanceOf(RenderableDenial);
        nothingWritten();
    });
});

describe('the Marketplace switched off: a Client reports from it while their live work keeps it open', () => {
    const TRADER = { id: 12, roleId: CLIENT_ROLE, permissions: ['request:create', 'marketplace:view', 'marketplace:contract'] };
    const contractsPage = (live: number) => ({ rows: live > 0 ? [{ id: 'c-1' }] : [], counts: { state: 'ok', data: { offered: 0, live, completed: 0, cancelled: 0 } } });
    const fromMarket = (who: typeof TRADER, view = 'marketplace-listing') =>
        fileSupportReport(ORG, who, 'bug', { words: 'The contract will not complete', envelope: { screen: { view, record: null }, struck: [] } });

    beforeEach(() => {
        mk.readContracts.mockReset();
        mk.reportDesk.mockReset();
        world.features = { marketplace: { enabled: false } };
    });

    it('a contract under way: filed from the listing and the Marketplace, asked through the browser\'s own read', async () => {
        mk.readContracts.mockResolvedValue(contractsPage(1));
        await fromMarket(TRADER);
        await fromMarket(TRADER, 'marketplace');
        expect(reports().map((r) => r.screen)).toEqual(['marketplace-listing', 'marketplace']);
        expect(mk.readContracts).toHaveBeenCalledWith(ORG, 12, { scope: 'mine', band: 'live', limit: 1 });
        expect(mk.reportDesk).not.toHaveBeenCalled();
    });

    it('the Marketplace on for members but hidden from Clients: the same', async () => {
        world.features = { marketplace: { enabled: true, client_visible: false } };
        mk.readContracts.mockResolvedValue(contractsPage(1));
        await fromMarket(TRADER);
        expect(reports()).toHaveLength(1);
    });

    it('no live work, a read that fails, or no contract permission: refused in words, nothing written', async () => {
        mk.readContracts.mockResolvedValue(contractsPage(0));
        expect(await caught(fromMarket(TRADER))).toMatchObject({ message: SUPPORT_FILE_WORDS.clientScreen, httpStatus: 403 });
        mk.readContracts.mockRejectedValue(new Error('down'));
        expect(await caught(fromMarket(TRADER))).toMatchObject({ message: SUPPORT_FILE_WORDS.clientScreen, httpStatus: 403 });
        mk.readContracts.mockClear();
        expect(await caught(fromMarket(CLIENT))).toMatchObject({ message: SUPPORT_FILE_WORDS.clientScreen, httpStatus: 403 });
        expect(mk.readContracts).not.toHaveBeenCalled();
        nothingWritten();
    });

    it('live work opens nothing else: a member view is refused without a read', async () => {
        mk.readContracts.mockResolvedValue(contractsPage(1));
        expect(await caught(bug(TRADER, { screen: { view: 'dispatch', record: null } }))).toMatchObject({ httpStatus: 403 });
        expect(mk.readContracts).not.toHaveBeenCalled();
        nothingWritten();
    });
});

describe('filings sent at the same moment: settled after the insert, where each sees the others', () => {
    const distinct = (who: typeof MEMBER, n: number) => bug(who, { console: [`TypeError: cannot read ${'abcdefghijklmnopqrstuvwxyz'[n]}`] }, `Fault ${'abcdefghijklmnopqrstuvwxyz'[n]}`);

    it('twenty at once from one member: five land, fifteen are refused in the words of the limit, no row or event left behind', async () => {
        const settled = await Promise.allSettled(Array.from({ length: 20 }, (_, n) => distinct(MEMBER, n)));
        const landed = settled.filter((s) => s.status === 'fulfilled');
        const refused = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected').map((s) => s.reason);
        expect(landed).toHaveLength(5);
        expect(reports()).toHaveLength(5);
        expect(events()).toHaveLength(5);
        expect(new Set(events().map((e) => e.report_id))).toEqual(new Set(reports().map((r) => r.id)));
        expect(refused).toHaveLength(15);
        for (const e of refused) expect(e).toMatchObject({ httpStatus: 429, clientCode: 'SUPPORT_FILE_RATE_LIMITED', message: expect.stringMatching(/^You've sent five reports in the last hour\. You can send another in 6[01] minutes\.$/) });
    });

    it('three in the hour and four at once: two more land', async () => {
        for (let n = 0; n < 3; n++) { at(T0 + n * 60_000); await distinct(MEMBER, n); }
        at(T0 + 10 * 60_000);
        const settled = await Promise.allSettled([3, 4, 5, 6].map((n) => distinct(MEMBER, n)));
        expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(2);
        expect(reports()).toHaveLength(5);
        expect(events()).toHaveLength(5);
    });

    it('the same thing three times at once: one report and two witnesses', async () => {
        const results = await Promise.all([bug(MEMBER), bug(MEMBER), bug(MEMBER)]);
        expect(reports()).toHaveLength(1);
        expect(reports()[0].witness_count).toBe(3);
        expect(new Set(results.map((r) => r.reportId))).toEqual(new Set([reports()[0].id]));
        expect(results.filter((r) => r.witnessed)).toHaveLength(2);
        expect(events().map((e) => e.act).sort()).toEqual(['filed', 'witnessed', 'witnessed']);
    });

    it('a third press read while the second is still being taken back: a witness on the report that stands, its words kept', async () => {
        // The second filing's take-back (its DELETE) is held until the third has read, counted and written its event.
        const realFrom = fakeSupabase.from;
        let release: () => void = () => {};
        const held = new Promise<void>((r) => { release = r; });
        let deletes = 0;
        fakeSupabase.from = (table: string) => {
            const q = realFrom(table);
            if (table !== 'support_reports') return q;
            const del = q.delete.bind(q);
            const settle = q.then.bind(q);
            q.delete = () => {
                deletes += 1;
                q.then = ((ok, bad) => held.then(() => settle(ok, bad))) as typeof q.then;
                return del();
            };
            return q;
        };
        try {
            const first = bug(MEMBER, {}, 'Refuse is greyed out');
            const second = bug(MEMBER, {}, 'Refuse is greyed out');
            for (let i = 0; i < 200 && deletes === 0; i++) await new Promise((r) => setTimeout(r, 0));
            expect(deletes).toBe(1);
            expect(reports()).toHaveLength(2);
            const third = await bug(MEMBER, {}, 'And now Dispatch is greyed out as well');
            release();
            const answers = [...(await Promise.all([first, second])), third];
            expect(reports()).toHaveLength(1);
            const [standing] = reports();
            expect(standing.witness_count).toBe(3);
            for (const a of answers) expect(a.reportId).toBe(standing.id);
            expect(third.witnessed).toBe(true);
            expect(events().filter((e) => e.report_id === standing.id).map((e) => [e.act, e.words]))
                .toEqual(expect.arrayContaining([['filed', null], ['witnessed', null], ['witnessed', 'And now Dispatch is greyed out as well']]));
            expect(events()).toHaveLength(3);
        } finally {
            release();
            fakeSupabase.from = realFrom;
        }
    });

    it('six of the same thing at once: every press answered, one report counting six', async () => {
        const settled = await Promise.allSettled(Array.from({ length: 6 }, (_, n) => bug(MEMBER, {}, `press ${n}`)));
        expect(settled.filter((s) => s.status === 'rejected')).toEqual([]);
        expect(reports()).toHaveLength(1);
        expect(reports()[0].witness_count).toBe(6);
        expect(events().map((e) => e.act).sort()).toEqual(['filed', 'witnessed', 'witnessed', 'witnessed', 'witnessed', 'witnessed']);
    });

    it('three and six of the same thing, started a step apart: every answer names the one report, every press counted', async () => {
        const tick = async (n: number) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
        const missed: unknown[] = [];
        for (const n of [3, 6]) {
            for (let step = 0; step <= 16; step++) {
                resetSupportWorld();
                seedUser({ id: 11, roleName: 'Responder', clearance: { level: 2, name: 'L2' }, onDuty: false });
                const settled = await Promise.allSettled(Array.from({ length: n }, async (_, k) => { await tick(k * step); return bug(MEMBER, {}, `press ${k}`); }));
                const ids = reports().map((r) => r.id);
                const answered = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value.reportId] : []));
                if (ids.length !== 1 || answered.length !== n || answered.some((id) => id !== ids[0]) || reports()[0].witness_count !== n) {
                    missed.push({ n, step, rows: ids.length, answered: answered.length, count: reports()[0]?.witness_count });
                }
            }
        }
        expect(missed).toEqual([]);
    });
});

describe('the double press is the same thing: a different thing from one screen is its own report', () => {
    const ask = (words: string, over: Record<string, unknown> = {}) =>
        fileSupportReport(ORG, MEMBER, 'ask', { envelope: sheet({ screen: { view: 'me', record: null }, console: [] }), words, ...over });

    it('two different asks from one screen inside 60 s: two rows, each with what they do today and its credit', async () => {
        await ask('Export the board to CSV', { whatInstead: 'I copy it by hand' });
        at(T0 + 30_000);
        const second = await ask('Let me pin a channel', { whatInstead: 'A sticky note on my monitor', creditOk: true });
        expect(second.witnessed).toBe(false);
        expect(reports().map((r) => [r.words, r.what_instead, r.credit_ok])).toEqual([
            ['Export the board to CSV', 'I copy it by hand', false],
            ['Let me pin a channel', 'A sticky note on my monitor', true],
        ]);
    });

    it('the same ask again (case and spacing aside): a witness, and the credit ticked the second time is kept', async () => {
        await ask('Export the board to CSV', { whatInstead: 'By hand' });
        at(T0 + 20_000);
        const second = await ask('export the board  to csv', { whatInstead: 'by hand', creditOk: true });
        expect(second.witnessed).toBe(true);
        expect(reports()).toHaveLength(1);
        expect(reports()[0]).toMatchObject({ witness_count: 2, credit_ok: true });
    });

    it('the same ask with a different "today instead": its own row, nothing lost', async () => {
        await ask('Export the board to CSV', { whatInstead: 'By hand' });
        at(T0 + 20_000);
        await ask('Export the board to CSV', { whatInstead: 'A spreadsheet macro' });
        expect(reports().map((r) => r.what_instead)).toEqual(['By hand', 'A spreadsheet macro']);
    });

    it('two different bugs on one screen with no console line, or with the screen and console struck: two rows, the second blocking kept', async () => {
        const quiet = (words: string, over: Record<string, unknown>, blocking = false) =>
            fileSupportReport(ORG, MEMBER, 'bug', { words, blocking, envelope: sheet(over) });
        await quiet('The roster is empty', { console: [] });
        at(T0 + 10_000);
        await quiet('Save does nothing', { console: [] }, true);
        at(T0 + 20_000);
        await quiet('A third thing', { struck: ['screen', 'console'] });
        at(T0 + 30_000);
        await quiet('A fourth thing', { struck: ['screen', 'console'] });
        expect(reports().map((r) => [r.words, r.blocking, r.witness_count])).toEqual([
            ['The roster is empty', false, 1], ['Save does nothing', true, 1], ['A third thing', false, 1], ['A fourth thing', false, 1],
        ]);
    });

    it('the same fault (one console signature), the second filing blocking: a witness, and the report reads blocking', async () => {
        await bug(MEMBER);
        at(T0 + 15_000);
        const second = await fileSupportReport(ORG, MEMBER, 'bug', { words: 'Now it blocks the shift', blocking: true, envelope: sheet() });
        expect(second.witnessed).toBe(true);
        expect(reports()).toHaveLength(1);
        expect(reports()[0]).toMatchObject({ witness_count: 2, blocking: true });
        expect(events().map((e) => [e.act, e.words])).toEqual([['filed', null], ['witnessed', 'Now it blocks the shift']]);
    });

    it('the same words with no console line: a witness', async () => {
        await bug(MEMBER, { console: [] });
        at(T0 + 15_000);
        expect((await bug(MEMBER, { console: [] })).witnessed).toBe(true);
        expect(reports()).toHaveLength(1);
    });
});

describe('the screen: a view the app has; for a Client, one a Client can open', () => {
    it("a Client's member view is refused in words, audited, nothing written", async () => {
        const e = await caught(bug(CLIENT, { screen: { view: 'dispatch', record: null } }));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ message: SUPPORT_FILE_WORDS.clientScreen, clientCode: 'SUPPORT_SCREEN_REFUSED', httpStatus: 403, auditEvent: 'authz.support_screen.denied' });
        nothingWritten();
    });

    it('a member files from it', async () => {
        await bug(MEMBER, { screen: { view: 'dispatch', record: null } });
        expect(reports()[0].screen).toBe('dispatch');
    });

    it('a Client role that cannot be placed counts as the Client role, and says why', async () => {
        world.clientRole.set(ORG, null);
        const e = await caught(bug(MEMBER, { screen: { view: 'dispatch', record: null } }));
        expect(e).toMatchObject({ message: SUPPORT_FILE_WORDS.clientRoleUnplaced, clientCode: 'CLIENT_ROLE_UNPLACED', httpStatus: 503 });
        nothingWritten();
        await bug(MEMBER, { screen: { view: 'requests', record: null } });
        expect(reports()).toHaveLength(1);
    });

    it('a view the app does not have is refused, for anyone', async () => {
        const e = await caught(bug(MEMBER, { screen: { view: 'not-a-view', record: null } }));
        expect(e).toBeInstanceOf(BadRequest);
        expect((e as Error).message).toBe(SUPPORT_FILE_WORDS.unknownScreen);
        nothingWritten();
    });
});

describe('five an hour, counted in the database', () => {
    const five = async (who = MEMBER) => {
        for (let i = 0; i < 5; i++) {
            at(T0 + i * 60_000);
            await bug(who, { screen: { view: ['dispatch', 'requests', 'roster', 'operations', 'fleet'][i], record: null } });
        }
    };

    it('the sixth is refused in words, saying when the next may go, and writes nothing', async () => {
        await five();
        at(T0 + 10 * 60_000);
        const e = await caught(bug(MEMBER, { screen: { view: 'wiki', record: null } }));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ httpStatus: 429, clientCode: 'SUPPORT_FILE_RATE_LIMITED', message: filingLimitWords(50) });
        expect((e as Error).message).toBe("You've sent five reports in the last hour. You can send another in 50 minutes.");
        expect(reports()).toHaveLength(5);
        expect(events()).toHaveLength(5);
    });

    it('once the first is an hour old, the next goes', async () => {
        await five();
        at(T0 + 60 * 60_000 + 1);
        await bug(MEMBER, { screen: { view: 'wiki', record: null } });
        expect(reports()).toHaveLength(6);
    });

    it("another member's five are theirs", async () => {
        await five(OTHER);
        at(T0 + 10 * 60_000);
        await bug(MEMBER, { screen: { view: 'wiki', record: null } });
        expect(reports().filter((r) => r.reporter_id === 11)).toHaveLength(1);
    });
});

describe('the double press: the same member and fingerprint inside 60 s is a witness', () => {
    it('at 59 s: the same report, its count 2, a witnessed event with the second words', async () => {
        const first = await bug(MEMBER);
        at(T0 + 59_000);
        const second = await bug(MEMBER, {}, 'Still greyed out after a reload');
        expect(second).toEqual({ reportId: first.reportId, witnessed: true });
        expect(reports()).toHaveLength(1);
        expect(reports()[0].witness_count).toBe(2);
        expect(events().map((e) => [e.act, e.words])).toEqual([['filed', null], ['witnessed', 'Still greyed out after a reload']]);
    });

    it('the same words: the event carries none', async () => {
        await bug(MEMBER);
        at(T0 + 30_000);
        await bug(MEMBER);
        expect(events().map((e) => [e.act, e.words])).toEqual([['filed', null], ['witnessed', null]]);
    });

    it('at 61 s: a second report', async () => {
        const first = await bug(MEMBER);
        at(T0 + 61_000);
        const second = await bug(MEMBER);
        expect(second.witnessed).toBe(false);
        expect(second.reportId).not.toBe(first.reportId);
        expect(reports().map((r) => r.witness_count)).toEqual([1, 1]);
    });

    it("another member's same thing is their own report", async () => {
        await bug(MEMBER);
        at(T0 + 10_000);
        await bug(OTHER);
        expect(reports()).toHaveLength(2);
    });

    it('a witness whose event fails takes its count back and the filing fails', async () => {
        await bug(MEMBER);
        at(T0 + 10_000);
        world.faults['support_report_events:insert'] = { code: 'XX000', message: 'down' };
        await expect(bug(MEMBER)).rejects.toThrow(/the witness event failed/);
        expect(reports()[0].witness_count).toBe(1);
        expect(events()).toHaveLength(1);
    });
});

describe('the envelope: rebuilt, scrubbed, and the server writes role, clearance, duty and the instant', () => {
    it('role and clearance from the server whatever the payload says', async () => {
        at(T0 + 5_000);
        await bug(MEMBER, { role: { name: 'Admin', clearance: { level: 9, name: 'Top Secret' }, onDuty: true }, when: { at: '2020-01-01T00:00:00.000Z', timeZone: 'Europe/London' } });
        const env = reports()[0].envelope as Record<string, unknown>;
        expect(env.role).toEqual({ name: 'Responder', clearance: { level: 2, name: 'L2' }, onDuty: false });
        expect(env.when).toEqual({ at: new Date(T0 + 5_000).toISOString(), timeZone: 'Europe/London' });
    });

    it('a line the sheet did not send is not added: no role line, no role', async () => {
        const s = sheet() as Record<string, unknown>;
        delete s.role;
        delete s.when;
        await fileSupportReport(ORG, MEMBER, 'bug', { words: 'x', envelope: s });
        const env = reports()[0].envelope as Record<string, unknown>;
        expect(env.role).toBeNull();
        expect(env.when).toBeNull();
        expect(env.struck).toEqual([]);
    });

    it('a struck line stays empty, named, and is in no part of the fingerprint or the lane', async () => {
        await bug(MEMBER, { struck: ['role', 'console', 'screen', 'when'], console: ['403 POST /api/services request:triage SecurityDenial'] });
        const row = reports()[0];
        const env = row.envelope as Record<string, unknown>;
        expect(env.role).toBeNull();
        expect(env.console).toBeNull();
        expect(env.screen).toBeNull();
        expect(env.when).toBeNull();
        expect(env.struck).toEqual(['screen', 'when', 'role', 'console']);
        expect(row.screen).toBeNull();
        expect(row.fingerprint).toBe(supportFingerprint('bug', pickEnvelope({ struck: ['screen', 'console'] })));
        expect(row.lane).toBe('app');
    });

    it('the server scrubs again: a token, an email, a query string and a Discord id do not survive', async () => {
        await bug(MEMBER, { console: ['GET https://x.test/cb?code=abc123&state=zz 401 for pilot@example.com', 'access_token=s3cr3tvalue user 300000000000000003 Bearer abcdefghijklmnop'] });
        const lines = (reports()[0].envelope as { console: string[] }).console;
        expect(lines.join('\n')).not.toMatch(/abc123|zz|pilot@example\.com|s3cr3tvalue|300000000000000003|abcdefghijklmnop/);
        expect(lines[0]).toBe('GET https://x.test/cb 401 for [email]');
    });

    it('nothing but the nine lines and the struck list is stored', async () => {
        await bug(MEMBER, { secret: 'x', frame: 'org/a/support/x.webp', screen: { view: 'dispatch', record: 'SR-1', extra: 'y' } });
        const env = reports()[0].envelope as Record<string, unknown>;
        expect(Object.keys(env).sort()).toEqual(['build', 'clicks', 'console', 'network', 'role', 'running', 'screen', 'struck', 'viewport', 'when']);
        expect(env.screen).toEqual({ view: 'dispatch', record: 'SR-1' });
    });
});

describe('the lane it lands in', () => {
    const noAnswer = ['roster', 'operations', 'fleet', 'wiki'].find((v) => !HELP_ANSWER_ENTRIES.some((a) => a.screens.includes(v))) as string;
    it('a permission refusal in the console: Ours to answer; else Looks like the app', () => {
        expect(noAnswer).toBeTruthy();
        expect(suggestedLane('bug', pickEnvelope({ screen: { view: noAnswer }, console: ['403 POST /api/services'] }))).toBe('ours');
        expect(suggestedLane('bug', pickEnvelope({ screen: { view: noAnswer }, console: ['TypeError: x is undefined'] }))).toBe('app');
        expect(suggestedLane('bug', pickEnvelope({ screen: { view: 'requests' } }))).toBe('ours');
        expect(suggestedLane('ask', pickEnvelope({}))).toBe('ask');
    });
});

describe('another org, and what the payload cannot set', () => {
    it("another org's member filing into this org is a cross-org denial, nothing written", async () => {
        const e = await caught(bug(STRANGER));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        nothingWritten();
    });

    it('state, lane, origin, a merge, a thread, a count, another reporter and a frame are never taken from the payload', async () => {
        const r = await supportActions['support:file_report']({
            organizationId: ORG, user: MEMBER as never, words: 'x', envelope: sheet(), blocking: true, creditOk: true,
            ...({ state: 'answered', state_words: 'done', lane: 'ours', origin: 'help', merged_into: '0e000000-0000-4000-8000-000000000000', thread_id: 'x', witness_count: 40, reporterId: 13, reporter_id: 13, frame_path: `org/${ORG}/support/a.webp`, framePath: 'x', frameKey: 'x' } as object),
        } as never);
        expect(r).toMatchObject({ success: true, witnessed: false });
        expect(reports()[0]).toMatchObject({ reporter_id: 11, state: 'with_org', state_words: null, origin: 'org', merged_into: null, thread_id: null, witness_count: 1, blocking: true, credit_ok: false });
        expect(reports()[0].frame_path).toBeUndefined();
        const insert = world.calls.find((c) => c.table === 'support_reports' && c.verb === 'insert');
        // 16.0.6: the clicks and console lines carry the reporter's reach, read on the server (never the payload's).
        expect(Object.keys(insert?.rows?.[0] ?? {}).sort()).toEqual(['blocking', 'credit_ok', 'envelope', 'fingerprint', 'frame_reach', 'kind', 'lane', 'organization_id', 'reporter_id', 'screen', 'what_instead', 'words']);
        expect(insert?.rows?.[0]?.frame_reach).toEqual({ permissions: [...MEMBER.permissions].sort(), clearance: expect.any(Number), markers: [] });
    });

    it('an ask takes no blocking; the credit is off unless ticked', async () => {
        await fileSupportReport(ORG, MEMBER, 'ask', { words: 'x', blocking: true, envelope: sheet() });
        expect(reports()[0]).toMatchObject({ blocking: false, credit_ok: false });
    });
});

describe('the words, and the two writes standing together', () => {
    it('blank or too long is refused in words, nothing written', async () => {
        await expect(fileSupportReport(ORG, MEMBER, 'bug', { words: '   ', envelope: sheet() })).rejects.toThrow(SUPPORT_FILE_WORDS.bugBlank);
        await expect(fileSupportReport(ORG, MEMBER, 'ask', { words: '', envelope: sheet() })).rejects.toThrow(SUPPORT_FILE_WORDS.askBlank);
        await expect(fileSupportReport(ORG, MEMBER, 'bug', { words: 'x'.repeat(2001), envelope: sheet() })).rejects.toThrow(SUPPORT_FILE_WORDS.tooLong);
        await expect(fileSupportReport(ORG, MEMBER, 'ask', { words: 'x', whatInstead: 'y'.repeat(1001), envelope: sheet() })).rejects.toThrow(SUPPORT_FILE_WORDS.insteadTooLong);
        nothingWritten();
    });

    it('a filed event that fails takes the report back', async () => {
        world.faults['support_report_events:insert'] = { code: 'XX000', message: 'down' };
        await expect(bug(MEMBER)).rejects.toThrow(/the filed event failed/);
        nothingWritten();
    });

    it('a count that cannot be read refuses (never files on a guess)', async () => {
        world.faults['support_reports:select'] = { code: 'XX000', message: 'down' };
        await expect(bug(MEMBER)).rejects.toThrow(/the hourly count failed/);
        nothingWritten();
    });
});
