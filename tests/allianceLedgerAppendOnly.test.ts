// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The share ledger is append-only
// =============================================================================
// Each record our feed considered for a partner is ledgered ONCE per outcome and reason (037's key), after the response is
// built: a later pull for the same outcome and reason adds nothing, and one for ANOTHER reason adds its own line and never
// rewrites the first (a full send after a send with its place cut is on the ledger).
// A ledger that cannot be written serves nothing. No path updates or deletes a line: every writer this slice has, run end
// to end, touches the table only by INSERT ... ON CONFLICT DO NOTHING.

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

const { resetAllianceWorld, world, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const fw = await import('./fixtures/allianceFeedWorld');
const alliances = await import('../lib/db/alliances');
const { serveFeed, _resetFeedKeyLimit } = await import('../lib/db/feedGate');
const { getPublicFeedData } = await import('../lib/db/system');
type FeedGateClient = import('../lib/db/feedGate').FeedGateClient;

async function allied(): Promise<void> {
    await alliances.sendAllianceRequest(ORG_A, ORG_B, 'Alliance', null, U.aSender);
    await alliances.respondToAllianceRequest(fw.pairRow().id as string, ORG_B, 'alliance', U.bSigner);
}
const serve = (key: string, org: string = ORG_A) => serveFeed(key, org, undefined, {
    client: world.store.client as unknown as FeedGateClient,
    getFeedData: (s, o, scope) => getPublicFeedData(s, o, scope),
});
const ids = (xs: unknown[]) => (xs as Array<{ id: string }>).map((x) => x.id).sort();
async function served(key: string) {
    const out = await serve(key);
    if (!out.ok) throw new Error(`expected a feed, got ${out.reason}`);
    return out.payload;
}
const table = (t: string) => world.store.tables[t] ?? [];
const { signSharing, setSharing, withdrawSharing } = await import('../lib/db/alliances/sharing');
const { appendShareLedger, SHARE_LEDGER_TABLE } = await import('../lib/db/alliances/ledger');

beforeEach(async () => {
    resetAllianceWorld();
    fw.seedFeedIntel();
    _resetFeedKeyLimit();
    await allied();
    await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
});

const ledgerRows = () => table('alliance_share_ledger');
const lineOf = (recordId: string, outcome: string) => ledgerRows().find((r) => r.record_id === recordId && r.outcome === outcome);
/** One record's lines in the order written, as `outcome:reason`. */
const linesOf = (recordId: string) => ledgerRows().filter((r) => r.record_id === recordId).map((r) => `${String(r.outcome)}:${String(r.reason)}`);

describe('once per outcome and reason', () => {
    it('a second pull of the same records adds no line', async () => {
        await served(fw.keyA());
        const first = ledgerRows().length;
        expect(first).toBeGreaterThan(0);
        _resetFeedKeyLimit();
        await served(fw.keyA());
        expect(ledgerRows().length).toBe(first);
    });

    it('kept back again for another reason: its own line, the first standing as written (never rewritten)', async () => {
        await served(fw.keyA());
        expect(lineOf('r-high', 'withheld')).toMatchObject({ reason: 'ceiling', level: 2 });
        await setSharing(ORG_A, ORG_B, { sendReports: false }, U.aSigner);
        _resetFeedKeyLimit();
        await served(fw.keyA());
        expect(linesOf('r-high')).toEqual(['withheld:ceiling', 'withheld:kind_off']);
        expect(lineOf('r-high', 'withheld')).toMatchObject({ reason: 'ceiling', level: 2 });
    });

    it('places off, then on, then served again: a full `sent` line beside the cut one, and the same reason twice is one line', async () => {
        await setSharing(ORG_A, ORG_B, { sendBulletins: true }, U.aSigner);
        _resetFeedKeyLimit();
        await served(fw.keyA());
        expect(linesOf('b-1')).toEqual(['sent:places_stripped']);
        await setSharing(ORG_A, ORG_B, { sendPlaces: true }, U.aSigner);
        _resetFeedKeyLimit();
        expect((await served(fw.keyA())).bulletins).toEqual([expect.objectContaining({ id: 'b-1', location: 'Port Olisar' })]);
        expect(linesOf('b-1')).toEqual(['sent:places_stripped', 'sent:null']);
        const count = ledgerRows().length;
        _resetFeedKeyLimit();
        await served(fw.keyA());
        expect(linesOf('b-1')).toEqual(['sent:places_stripped', 'sent:null']);
        expect(ledgerRows().length).toBe(count);
    });

    it('one write naming a record under two reasons keeps both; the same reason twice in it is one line', async () => {
        const pull = { organizationId: ORG_A, partnerOrgId: ORG_B, allianceId: fw.pairRow().id as string, keyId: fw.keyA() };
        const n = await appendShareLedger(world.store.client as never, pull, [
            { kind: 'report', recordId: 'r-x', level: 1, outcome: 'withheld', reason: 'ceiling' },
            { kind: 'report', recordId: 'r-x', level: 1, outcome: 'withheld', reason: 'caveat' },
            { kind: 'report', recordId: 'r-x', level: 1, outcome: 'withheld', reason: 'caveat' },
        ]);
        expect(n).toBe(2);
        expect(linesOf('r-x')).toEqual(['withheld:ceiling', 'withheld:caveat']);
    });

    it('a record sent after it was withheld gets its second line, the first kept', async () => {
        await served(fw.keyA());
        await setSharing(ORG_A, ORG_B, { ceiling: 2 }, U.aSigner);
        _resetFeedKeyLimit();
        await served(fw.keyA());
        expect(lineOf('r-high', 'withheld')).toMatchObject({ reason: 'ceiling' });
        expect(lineOf('r-high', 'sent')).toMatchObject({ reason: null, partner_org_id: ORG_B, api_key_id: fw.keyA() });
    });

    it('a line whose outcome and reason break 035\'s pair is refused before anything is written', async () => {
        const pull = { organizationId: ORG_A, partnerOrgId: ORG_B, allianceId: fw.pairRow().id as string, keyId: fw.keyA() };
        await expect(appendShareLedger(world.store.client as never, pull, [{ kind: 'report', recordId: 'r-x', level: 0, outcome: 'sent', reason: 'member' }])).rejects.toThrow();
        await expect(appendShareLedger(world.store.client as never, pull, [{ kind: 'report', recordId: 'r-x', level: 0, outcome: 'withheld', reason: null }])).rejects.toThrow();
        expect(ledgerRows()).toEqual([]);
    });
});

describe('a ledger that cannot be written fails the pull closed', () => {
    it('nothing is served', async () => {
        world.store.fail = (c) => (c.table === 'alliance_share_ledger' ? { code: '53300', message: 'too many connections' } : null);
        expect(await serve(fw.keyA())).toEqual({ ok: false, reason: 'unavailable' });
    });
});

describe('no update or delete path on the ledger', () => {
    it('every writer of this slice, run end to end, touches the ledger only by insert-or-nothing', async () => {
        await served(fw.keyA());
        await setSharing(ORG_A, ORG_B, { sendBulletins: true }, U.aSigner);
        _resetFeedKeyLimit();
        await served(fw.keyA());
        await withdrawSharing(ORG_A, ORG_B, U.aSigner);
        await signSharing(ORG_A, ORG_B, undefined, U.aSigner);
        _resetFeedKeyLimit();
        await served(fw.keyA());
        await alliances.dissolveAlliance(fw.pairRow().id as string, ORG_A, U.aSigner);
        const calls = world.store.calls.filter((c) => c.table === SHARE_LEDGER_TABLE);
        expect(calls.length).toBeGreaterThan(0);
        for (const c of calls) expect({ verb: c.verb, ignoreDuplicates: c.options?.ignoreDuplicates }).toEqual({ verb: 'upsert', ignoreDuplicates: true });
        expect(ledgerRows().length).toBeGreaterThan(0);
    });

    it('and no source outside the writer names the table with a write verb (the guard on paths not run above)', () => {
        const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const name of readdirSync(dir)) {
                const p = path.join(dir, name);
                if (statSync(p).isDirectory()) walk(p);
                else if (/\.tsx?$/.test(name)) files.push(p);
            }
        };
        walk(path.join(root, 'lib'));
        walk(path.join(root, 'api'));
        files.push(path.join(root, 'server.ts'));
        const writer = path.join(root, 'lib', 'db', 'alliances', 'ledger.ts');
        const WRITE = /from\(\s*(['"`]alliance_share_ledger['"`]|SHARE_LEDGER_TABLE)\s*\)\s*\.\s*(update|delete|upsert|insert)\s*\(/;
        const offenders = files.filter((f) => f !== writer && WRITE.test(readFileSync(f, 'utf8').replace(/\s+/g, ' ')));
        expect(offenders).toEqual([]);
        const rpcs = files.filter((f) => /rpc\(\s*['"`][a-z_]*share_ledger/.test(readFileSync(f, 'utf8')));
        expect(rpcs).toEqual([]);
    }, timeBudget(60_000));
});
