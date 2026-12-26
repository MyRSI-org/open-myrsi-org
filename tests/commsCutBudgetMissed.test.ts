// An org the minute pass's budget cut part-way (a room judged, the rest deferred on the budget) is missed, not reached, so the next
// pass starts at it and its check goes on from its place. The fixer's clock model: one second of the clock per ListRooms, 300 ms per
// users read for each room judged.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';
import { timeBudget } from './helpers/timeBudget';

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    audits: [] as Array<Record<string, unknown>>,
}));

vi.unmock('../lib/db/commsCutSignal.js');
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { checkOrgNets, netCheckPlaces, runNetChecks } = await import('../lib/commsCut');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, M, seedWorld } = W;

const originalFrom = (h.db.client as unknown as { from: unknown }).from;
// M.onDuty (unit 10) may not hear unit 20's net; the room sorts last of ORG's.
const TARGET = 'radio-unit-20';
const ROOMS = 11;
const COST_MS = 300;

beforeEach(() => {
    (h.db.client as unknown as { from: unknown }).from = originalFrom;
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    netCheckPlaces.reset();
    h.audits = [];
});

/** Charge `costMs` of the clock to each users read by id (a room's occupants named). */
function chargeUsersReads(clock: { offset: number }, costMs: number): void {
    const client = h.db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> };
    const realFrom = client.from;
    client.from = (table: string) => {
        const b = realFrom(table);
        if (table !== 'users') return b;
        let byId = false;
        const realIn = b.in;
        b.in = (col: unknown, v: unknown) => {
            if (col === 'id') byId = true;
            return realIn(col, v);
        };
        const realThen = b.then;
        b.then = (resolve: unknown, reject: unknown) => {
            if (byId) clock.offset += costMs;
            return realThen(resolve, reject);
        };
        return b;
    };
}

const extra = (prefix: string, n: number): string => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

function addOrg(id: string, keyOf: Map<string, string>): void {
    h.db.tables.organizations.push(W.org(id));
    h.db.tables.settings.push({ organization_id: id, key: 'radioConfig', value: { channelName: 'dispatch', url: W.LK_URL, apiKey: `key-${id}`, apiSecret: 's' } });
    h.db.tables.radio_channels.push({ id: 'dispatch', organization_id: id, name: 'Dispatch', sort_order: 10 });
    // A bridge identity: not numeric, so no users read; the org's one room costs nothing past its ListRooms second.
    lk.seat(`key-${id}`, 'radio-dispatch', 'bridge-caller');
    keyOf.set(`key-${id}`, id);
}

function seatOrgRooms(): void {
    for (let i = 0; i < ROOMS; i++) {
        const id = `ch-${String(i).padStart(3, '0')}`;
        h.db.tables.radio_channels.push({ id, organization_id: ORG, name: `Net ${i}`, sort_order: 100 + i });
        lk.seat('org-key', `radio-${id}`, '99999999');
    }
    lk.seat('org-key', TARGET, String(M.onDuty));
}

/** Run `n` passes on the model clock: per pass, whether ORG's walker-back was removed and how many of ORG's rooms were deferred. */
async function passes(n: number, keyOf: Map<string, string>): Promise<Array<{ removed: number; orgDeferred: number }>> {
    const base = Date.now();
    const clock = { offset: 0 };
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => base + clock.offset);
    chargeUsersReads(clock, COST_MS);
    lk.onListRooms = () => { clock.offset += 1000; };
    const out: Array<{ removed: number; orgDeferred: number }> = [];
    try {
        for (let m = 0; m < n; m++) {
            const pass = await runNetChecks(m * 60_000);
            out.push({
                removed: pass.removed,
                orgDeferred: pass.lines.filter(l => l.organizationId === ORG && l.outcome === 'deferred').reduce((s, l) => s + l.count, 0),
            });
        }
    } finally {
        spy.mockRestore();
        lk.onListRooms = null;
        (h.db.client as unknown as { from: unknown }).from = originalFrom;
    }
    return out;
}

describe('A check the budget cut part-way is missed, so the next pass starts at that org', () => {
    it('ORG at index 25 of 58, 12 rooms, the walker-back in the last: he is out within ceil(58 / 24) x 1 = 3 passes', async () => {
        lk.seat('their-key', 'radio-dispatch', 'bridge-caller');
        const keyOf = new Map<string, string>([['org-key', ORG], ['their-key', OTHER]]);
        for (let n = 1; n <= 25; n++) addOrg(extra('00000000', n), keyOf);
        for (let n = 1; n <= 31; n++) addOrg(extra('cccccccc', n), keyOf);
        seatOrgRooms();
        const all = [...keyOf.values()].sort();
        expect(all).toHaveLength(58);
        expect(all.indexOf(ORG)).toBe(25);
        const recs = await passes(5, keyOf);
        // The case itself: the first pass reached ORG and the budget cut it part-way.
        expect(recs[0].orgDeferred).toBeGreaterThan(0);
        expect(recs[0].orgDeferred).toBeLessThan(ROOMS + 1);
        const outPass = recs.findIndex(r => r.removed > 0);
        expect(outPass).toBeGreaterThanOrEqual(0);
        expect(outPass).toBeLessThan(3);
    }, timeBudget(120_000));

    it('a check that judged every room before the budget is not missed; one that judged none is, as today; one cut part-way is too', async () => {
        seatOrgRooms();
        const done = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased', stopAtMs: Date.now() + 60_000 });
        expect(done.deferred).toBe(0);
        expect(done.starved).toBe(false);

        netCheckPlaces.reset();
        const none = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased', stopAtMs: Date.now() - 1 });
        expect(none.deferred).toBe(ROOMS + 1);
        expect(none.starved).toBe(true);

        netCheckPlaces.reset();
        const base = Date.now();
        const clock = { offset: 0 };
        const spy = vi.spyOn(Date, 'now').mockImplementation(() => base + clock.offset);
        chargeUsersReads(clock, COST_MS);
        try {
            // Room one is judged at once; the budget falls during the second room's users read.
            const part = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased', stopAtMs: base + COST_MS + 100 });
            expect(part.deferred).toBeGreaterThan(0);
            expect(part.deferred).toBeLessThan(ROOMS + 1);
            expect(part.starved).toBe(true);
        } finally {
            spy.mockRestore();
            (h.db.client as unknown as { from: unknown }).from = originalFrom;
        }
    });
});
