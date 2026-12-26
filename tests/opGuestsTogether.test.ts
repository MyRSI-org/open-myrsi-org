import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The guests' rule reads together what does not need the rest
// =============================================================================
// The REAL projectOperationsForReader (lib/db/opGuests.ts) over a PostgREST evaluator answered a wave at a time:
//   - a list of joint operations from many hosts asks about their alliances in one read for each side of the stored pair,
//     never one a host, and keeps exactly what allyKeepsClosedOp keeps; nothing closed asks nothing; a failed read throws;
//   - who the people are beside the books preset (asked only where some operation would be narrowed);
//   - the labels beside the certificates, every guest org's three certificate reads together, and an org whose reads failed
//     is null on its own guests alone.

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ fake: null as null | { tables: Record<string, Array<Record<string, unknown>>>; calls: Array<{ table: string }>; supabase: { from(t: string): unknown }; failOn(t: string, n: number): void; logic: boolean; maxRows: number } }));
const fake = () => h.fake as NonNullable<typeof h.fake>;

vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    return {
        supabase: { from: heldFrom((t) => fake().supabase.from(t)), rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
const pay = vi.hoisted(() => ({ withheld: true, asked: 0, usersRead: -1, alliancesRead: -1 }));
vi.mock('../lib/db/financeBooks', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/financeBooks')>()),
    othersMoneyWithheldFrom: async () => { pay.asked++; pay.usersRead = fake().calls.filter((c) => c.table === 'users').length; pay.alliancesRead = fake().calls.filter((c) => c.table === 'org_alliances').length; return pay.withheld; },
}));
// Here one org is withheld from nobody.
vi.mock('../lib/db/alliances/reads/partners', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/alliances/reads/partners')>()),
    orgsWithheldFrom: async () => new Set<string>(),
}));

import { makeFakePostgrest } from './helpers/fakePostgrest';
import { countOf, inWaves, waveOf } from './helpers/statementWaves';
import { allyKeepsClosedOp, projectOperationsForReader, readGuestsOf } from '../lib/db/opGuests';
import { readDoor, type ReadDoor } from '../lib/db/readPace';
import { readGuestLabels } from '../lib/db/guestLabels';
import type { HydratedOperation } from '../types';

const US = '80000000-0000-4000-8000-000000000008';
const org = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000001`;
/** Hosts either side of us in the stored pair. */
const HOSTS = [1, 2, 3, 0x90000000, 0x90000001, 0x90000002].map(org);
const DAY = 24 * 60 * 60 * 1000;
const opId = (n: number): string => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const op = (n: number, organizationId: string, extra: Row = {}): HydratedOperation => ({
    id: opId(n), organizationId, name: `Op ${n}`, type: 'Combat', status: 'Scheduled', isSpecial: false, isJoint: true, clearanceLevel: 0,
    ownerId: 1, participants: [], log: [], commsPlan: [], limitingMarkers: [], alliedOrgs: [], viewer: { staff: false, deputy: false, onRoster: false, run: false },
    ...extra,
}) as unknown as HydratedOperation;
const closed = (locksInMs: number): Row => ({ status: 'Concluded', activeEndTime: new Date(Date.now() - DAY).toISOString(), debriefLocksAt: new Date(Date.now() + locksInMs).toISOString() });
const ME = { id: 1, organizationId: US, roleId: 2, permissions: ['operations:view'] };

beforeEach(() => {
    h.fake = makeFakePostgrest() as unknown as typeof h.fake;
    fake().logic = true;
    pay.withheld = true;
    pay.asked = 0;
    const t = fake().tables;
    t.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: US, name, is_system: true }));
    t.users = [{ id: 1, organization_id: US, rsi_handle: 'Me' }];
    t.org_alliances = HOSTS.map((p, i) => {
        const [a, b] = US < p ? [US, p] : [p, US];
        return { id: `pair-${i}`, org_a_id: a, org_b_id: b, type: i === 1 ? 'Rivalry' : 'Alliance', status: i === 4 ? 'Dissolved' : 'Active' };
    });
});

describe('the hosts\' alliances', () => {
    it('many closed operations of many hosts: one read for each side of the pair, and the operations kept are allyKeepsClosedOp\'s', async () => {
        const ops = HOSTS.flatMap((host, i) => [op(i * 10 + 1, host, closed(DAY)), op(i * 10 + 2, host, closed(-DAY)), op(i * 10 + 3, host)]);
        const { answer, waves } = await inWaves(() => projectOperationsForReader(ME, ops));
        expect(countOf(waves, 'org_alliances')).toBe(2);
        expect(waves[waveOf(waves, 'org_alliances')].filter((t) => t === 'org_alliances')).toHaveLength(2);
        // Beside the Client gate: neither decides whether the other is asked.
        expect(waveOf(waves, 'roles')).toBe(waveOf(waves, 'org_alliances'));
        for (const [i, o] of ops.entries()) expect(answer[i] !== null, o.id).toBe(await allyKeepsClosedOp(US, o.organizationId as string, o));
        // The open operations, and the closed ones of the four hosts still allied, their debrief open.
        expect(answer.filter((o) => o !== null).map((o) => (o as HydratedOperation).id)).toEqual([1, 3, 13, 21, 23, 31, 33, 43, 51, 53].map(opId));
    });

    it('nothing closed, or only our own closed: no read of them', async () => {
        const { waves } = await inWaves(() => projectOperationsForReader(ME, [op(1, HOSTS[0]), op(2, US, closed(DAY))]));
        expect(countOf(waves, 'org_alliances')).toBe(0);
    });

    it('a failed read throws, whichever side it is: never an operation kept or dropped on a guess', async () => {
        for (const n of [1, 2]) {
            h.fake = Object.assign(makeFakePostgrest(), { logic: true }) as unknown as typeof h.fake;
            fake().tables.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: US, name, is_system: true }));
            fake().failOn('org_alliances', n);
            await expect(projectOperationsForReader(ME, [op(1, HOSTS[0], closed(DAY)), op(2, HOSTS[3], closed(DAY))])).rejects.toThrow('Failed to read the alliance');
        }
    });

    it('a Client by the role id reads none of them, whatever the alliances say', async () => {
        const read = await projectOperationsForReader({ ...ME, roleId: 1 }, [op(1, HOSTS[0], closed(DAY)), op(2, HOSTS[0]), op(3, US)]);
        expect(read.map((o) => o?.id ?? null)).toEqual([null, null, opId(3)]);
    });
});

describe('the crew\'s pay', () => {
    const crew = (staff: boolean) => op(1, US, { viewer: { staff, deputy: false, onRoster: false, run: staff }, participants: [{ userId: 1, payoutSharePercent: 40 }, { userId: 2, payoutSharePercent: 60 }].map((p) => ({ ...p, user: { id: p.userId, organizationId: US } })) });
    const shares = (o: HydratedOperation | null) => (o?.participants ?? []).map((p) => p.payoutSharePercent ?? null);

    it('narrowed where the preset withholds it, asked once; not where it does not; never asked about the reader\'s own to run', async () => {
        expect(shares((await projectOperationsForReader(ME, [crew(false)]))[0])).toEqual([40, null]);
        expect(pay.asked).toBe(1);
        pay.withheld = false;
        expect(shares((await projectOperationsForReader(ME, [crew(false)]))[0])).toEqual([40, 60]);
        pay.asked = 0;
        pay.withheld = true;
        expect(shares((await projectOperationsForReader(ME, [crew(true)]))[0])).toEqual([40, 60]);
        expect(pay.asked).toBe(0);
    });

    it('asked beside who the people are, not after them', async () => {
        await projectOperationsForReader(ME, [{ ...crew(false), log: [{ id: 1, authorId: 1, entryType: 'INFO' }, { id: 2, authorId: 9, entryType: 'INFO' }] } as unknown as HydratedOperation]);
        expect(fake().calls.filter((c) => c.table === 'users')).toHaveLength(1);
        expect(pay.usersRead).toBe(0);
    });

    it('asked beside whether a closed operation\'s host is still an ally, not after it', async () => {
        const read = await projectOperationsForReader(ME, [crew(false), op(9, HOSTS[0], closed(DAY))]);
        expect(fake().calls.filter((c) => c.table === 'org_alliances').length).toBeGreaterThan(0);
        expect(pay.alliancesRead).toBe(0);
        expect(shares(read[0])).toEqual([40, null]);
    });

    it('in a list of both, the staff\'s own is whole and the other narrowed, the preset asked once', async () => {
        const read = await projectOperationsForReader(ME, [crew(true), { ...crew(false), id: opId(2) } as HydratedOperation, op(3, HOSTS[0])]);
        expect([shares(read[0]), shares(read[1])]).toEqual([[40, 60], [40, null]]);
        expect(pay.asked).toBe(1);
    });
});

describe('the reads apart from the copying (the list: beside what fills its rows)', () => {
    it('the rule is applied to the operations as they then are, in their order, and a row it drops stays dropped', async () => {
        const ops = [op(1, US), op(2, HOSTS[0], closed(-DAY)), op(3, HOSTS[0])];
        const asRead = await readGuestsOf(ME, ops);
        for (const o of ops) (o as unknown as Row).seatSummary = { total: 4, claimed: 1, mine: null };
        expect(asRead(ops).map((o) => (o ? [o.id, o.seatSummary?.total] : null))).toEqual([[opId(1), 4], null, [opId(3), 4]]);
        expect((await projectOperationsForReader(ME, ops)).map((o) => o?.id ?? null)).toEqual([opId(1), null, opId(3)]);
        expect((await readGuestsOf(ME, []))([])).toEqual([]);
    });

    it('every statement of theirs takes a place of the list\'s door', async () => {
        let places = 0;
        fake().tables.users.push({ id: 9, organization_id: HOSTS[1], rsi_handle: 'Pilot' });
        fake().tables.organizations = [{ id: HOSTS[1], name: 'Ally', slug: 'ally' }];
        fake().tables.org_directory_profiles = [];
        fake().tables.member_profiles = [];
        const door = (async <T>(read: () => Promise<T>) => { places += 1; return read(); }) as ReadDoor;
        await readGuestsOf(ME, [op(1, US, { log: [{ id: 1, authorId: 9, entryType: 'INFO' }] }), op(2, HOSTS[0], closed(DAY))], { door });
        // The books preset, the hosts' alliances and the people; then the label's two faces, the handle and the callsign.
        expect(places).toBe(3 + 4);
    });

    it('a list\'s own door holds them: a place taken there is waited for', async () => {
        const door = readDoor(1);
        let free!: () => void;
        const taken = door(() => new Promise<void>((r) => { free = r; }));
        let done = false;
        const read = readGuestsOf(ME, [op(1, US, { log: [{ id: 1, authorId: 9, entryType: 'INFO' }] })], { door }).then(() => { done = true; });
        for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
        expect([done, fake().calls.filter((c) => c.table === 'users').length]).toEqual([false, 0]);
        free();
        await Promise.all([taken, read]);
        expect(fake().calls.filter((c) => c.table === 'users')).toHaveLength(1);
    });

    it('through a door the faces, the people and their callsigns are together; without one a statement at a time, and the labels are the same', async () => {
        const t = fake().tables;
        t.organizations = [1, 2].map((n) => ({ id: org(n), name: `Ally ${n}`, slug: `ally-${n}` }));
        t.org_directory_profiles = [1, 2].map((n) => ({ organization_id: org(n), display_name: `Ally ${n}`, rsi_org_url: null }));
        t.users = [1, 2].flatMap((n) => [{ id: 10 + n, organization_id: org(n), rsi_handle: `Pilot${n}` }, { id: 20 + n, organization_id: org(3 - n), rsi_handle: 'Elsewhere' }]);
        t.member_profiles = [{ user_id: 11, organization_id: org(1), callsign: 'Viper' }, { user_id: 12, organization_id: org(1), callsign: 'Wrong org' }];
        const people = [1, 2].flatMap((n) => [{ userId: 10 + n, orgId: org(n) }, { userId: 20 + n, orgId: org(n) }]);
        const inARow = await inWaves(() => readGuestLabels(US, people));
        expect(inARow.waves.every((w) => w.length === 1)).toBe(true);
        const together = await inWaves(() => readGuestLabels(US, people, readDoor(6)));
        expect(together.waves[0]).toEqual(['member_profiles', 'member_profiles', 'org_directory_profiles', 'organizations', 'users', 'users']);
        expect(together.waves).toHaveLength(1);
        expect([...together.answer]).toEqual([...inARow.answer]);
        // Each is read in the org they are named in: a person of another org reads as the fallback there.
        expect(JSON.stringify([...together.answer])).not.toMatch(/Elsewhere|Wrong org/);
        expect(together.answer.get(11)).toMatchObject({ handle: 'Viper' });
    });

    it('a failed read rejects, as it did', async () => {
        fake().failOn('org_alliances', 1);
        await expect(readGuestsOf(ME, [op(1, HOSTS[0], closed(DAY))])).rejects.toThrow('Failed to read the alliance');
    });
});

describe('the labels and the certificates', () => {
    const GUESTS = [org(1), org(2), org(3)];
    const seeded = () => {
        const t = fake().tables;
        t.organizations = GUESTS.map((id, i) => ({ id, name: `Ally ${i}`, slug: `ally-${i}` }));
        t.org_directory_profiles = [];
        t.users = [{ id: 1, organization_id: US, rsi_handle: 'Me' }, ...GUESTS.map((g, i) => ({ id: 11 + i, organization_id: g, rsi_handle: `Pilot${i}` }))];
        t.member_profiles = [];
        t.operation_guest_certifications = GUESTS.map((g, i) => ({ organization_id: US, operation_id: opId(1), ally_org_id: g, certification_id: 70 + i }));
        t.alliance_shared_certifications = GUESTS.map((g, i) => ({ organization_id: g, certification_id: 70 + i }));
        t.certifications = GUESTS.map((g, i) => ({ id: 70 + i, organization_id: g, name: `Cert ${i}` }));
        t.user_certifications = GUESTS.map((_, i) => ({ user_id: 11 + i, certification_id: 70 + i }));
        return op(1, US, { viewer: { staff: true, deputy: false, onRoster: false, run: true }, participants: GUESTS.map((g, i) => ({ userId: 11 + i, user: { id: 11 + i, organizationId: g } })) });
    };

    it('the picks beside the labels, then every guest org\'s reads together, at most six at once; each guest carries its own', async () => {
        const o = seeded();
        const { answer, waves } = await inWaves(() => projectOperationsForReader(ME, [o]));
        expect(waveOf(waves, 'operation_guest_certifications')).toBe(waveOf(waves, 'organizations'));
        const at = waveOf(waves, 'alliance_shared_certifications');
        expect(countOf(waves.slice(at, at + 2), 'alliance_shared_certifications') + countOf(waves.slice(at, at + 2), 'certifications') + countOf(waves.slice(at, at + 2), 'user_certifications')).toBe(9);
        for (const w of waves) expect(w.filter((t) => /certifications$/.test(t) && t !== 'operation_guest_certifications').length).toBeLessThanOrEqual(6);
        const guests = JSON.stringify(answer[0]);
        for (const i of [0, 1, 2]) { expect(guests).toContain(`Cert ${i}`); expect(guests).toContain(`Pilot${i}`); }
    });

    it.each(['alliance_shared_certifications', 'certifications', 'user_certifications'])('a failed read of %s is null on that org\'s guests alone', async (table) => {
        const o = seeded();
        fake().failOn(table, 2);
        const [read] = await projectOperationsForReader(ME, [o]);
        const text = JSON.stringify(read);
        expect([0, 1, 2].map((i) => text.includes(`Cert ${i}`))).toEqual([true, false, true]);
        expect(text.match(/"certifications":null/g)).toHaveLength(1);
        expect([0, 1, 2].every((i) => text.includes(`Pilot${i}`))).toBe(true);
    });

    it('a label that cannot be read throws, the certificates read or not', async () => {
        const o = seeded();
        fake().failOn('member_profiles', 1);
        await expect(projectOperationsForReader(ME, [o])).rejects.toThrow('Failed to read');
    });

    it('people over one read\'s hundred are placed together, and one failed read throws', async () => {
        const o = seeded();
        fake().tables.users.push(...Array.from({ length: 250 }, (_, i) => ({ id: 1000 + i, organization_id: US, rsi_handle: `M${i}` })));
        const big = { ...o, participants: [], log: Array.from({ length: 250 }, (_, i) => ({ id: i, authorId: 1000 + i, entryType: 'INFO' })) } as unknown as HydratedOperation;
        const { waves } = await inWaves(() => projectOperationsForReader(ME, [big]));
        expect(waves[waveOf(waves, 'users')].filter((t) => t === 'users')).toHaveLength(3);
        fake().failOn('users', fake().calls.filter((c) => c.table === 'users').length + 2);
        await expect(projectOperationsForReader(ME, [big])).rejects.toThrow('Failed to read the operation people');
    });
});
