// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Over the constraint-true fake with the real floor, the real cut and the real door (unmocked here), LiveKit as
// tests/fixtures/fakeLiveKitRooms.ts.
//   - A room's count is read under either spelling, a count it cannot read is unknown, and the minute pass lists the
//     people in every room whatever the count says, so a walker-back is out and a removal LiveKit refused is retried.
//   - A session that ends (sign-out, a manager's revoke) ends every voice seat and takes the member out of every room
//     LiveKit lists them in, whatever their right to the net.
//   - Radio status shows an operation's net exactly to whom the operation net's own floor admits.
//   - LOW 3: a missing operation and a hidden one take the same reads before their one refusal;
//   - review: past 50 rooms, the minute pass reads every room within ceil(N / 50) minutes whatever LiveKit's order, and the
//     session-ended cut reads every room;
//   - Where the minute pass reads is a place by room name, so opening or shutting rooms moves no room out of every read
//     (MEDIUM 1); sign-out takes an ally's guest off a joint operation's net on the host's LiveKit (MEDIUM 2); every org with
//     a LiveKit is reached within ceil(O / C) passes (MEDIUM 3); one session-ended read of an org's LiveKit at a time (LOW 1).
//   - An occupant the pass cannot name (a number past users.id's range) or whose read fails never holds the room place (HIGH
//     1); the next pass starts at the first org the last one missed, started or not (MEDIUM 1); sign-out pages the accepted
//     links (LOW 1); a slow host LiveKit never holds back the member's own removal (LOW 2).
// =============================================================================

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

const { checkOrgNets, checkRoom, endSessionVoice, endSessionsVoice, memberIdOfIdentity, roomsAfter, netCheckPlaces, runNetChecks, NET_CHECK_BUDGET_MS } = await import('../lib/commsCut');
const { membersOfOrg } = await import('../lib/db/commsVoice');
const { getRadioStatus, authorizeRoomForUser, judgeRoom } = await import('../lib/radio');
const { signalSessionEnded } = await import('../lib/db/commsCutSignal');
const { opNetIdentityOf } = await import('../lib/db/opGuests');
const { roomCountOf } = await vi.importActual<typeof import('../lib/livekitRooms')>('../lib/livekitRooms');
const { getUserById } = await import('../lib/db/users');
const { member } = await import('./fixtures/commsVoiceDb');
const { cache } = await import('../lib/cache');
const { lk, fakeRooms: liveKitFake } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, OP_SECRET, OP_DONE, M, R, seedWorld, seedLease, isoIn } = W;

const removedFrom = (room: string) => lk.removed.filter(r => r.room === room).map(r => r.identity).sort();
const originalFrom = (h.db.client as unknown as { from: unknown }).from;
const leasesOf = (id: number): string[] => (h.db.tables.comms_voice_leases ?? []).filter(l => l.user_id === id).map(l => String(l.room)).sort();

beforeEach(() => {
    (h.db.client as unknown as { from: unknown }).from = originalFrom;
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    netCheckPlaces.reset();
    h.audits = [];
});

describe('A count is read under either spelling, and an unreadable one is unknown', () => {
    it('both spellings give the count; neither, or two that disagree, is unknown; a count that is not a whole number is unreadable', () => {
        expect(roomCountOf({ name: 'r', numParticipants: 3 })).toBe(3);
        expect(roomCountOf({ name: 'r', num_participants: 3 })).toBe(3);
        expect(roomCountOf({ name: 'r', num_participants: '3' })).toBe(3);
        expect(roomCountOf({ name: 'r', num_participants: 2, numParticipants: 2 })).toBe(2);
        expect(roomCountOf({ name: 'r' })).toBeNull();
        expect(roomCountOf({ name: 'r', num_participants: 1, numParticipants: 0 })).toBeNull();
        expect(roomCountOf({ name: 'r', num_participants: -1 })).toBeUndefined();
        expect(roomCountOf({ name: 'r', numParticipants: 1.5 })).toBeUndefined();
    });
});

describe('The minute pass lists every room, whatever its count', () => {
    for (const countAs of ['zero', 'none'] as const) {
        it(`a room LiveKit reports as ${countAs === 'zero' ? '0' : 'having no count'}: listed, and a member who lost it is out`, async () => {
            lk.countAs = countAs;
            lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
            lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
            const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
            expect(lk.listed.map(l => l.room).sort()).toEqual(['radio-unit-10', 'radio-unit-20']);
            expect(out.removed).toBe(1);
            expect(removedFrom('radio-unit-20')).toEqual([String(M.onDuty)]);
            expect(lk.in('org-key', 'radio-unit-10')).toEqual([String(M.onDuty)]);
            expect(h.audits).toContainEqual(expect.objectContaining({ event: 'comms.cut.removed', room: 'radio-unit-20', reason: 'minute_pass' }));
        });
    }

    it('a removal LiveKit refused is retried on the next pass, though the room still reports 0', async () => {
        lk.countAs = 'zero';
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        lk.wontRemove.add('org-key');
        const first = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(first).toMatchObject({ removed: 0, unreached: 1, carrierDown: true });
        lk.wontRemove.clear();
        const next = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' }, Date.now() + 60_000);
        expect(next.removed).toBe(1);
        expect(lk.in('org-key', 'radio-unit-20')).toEqual([]);
    });
});

describe('A session that ends takes the member\'s voice with it, whatever they may hear', () => {
    it('every seat ends, and LiveKit takes them out of every room, those no seat names too; nobody else is touched', async () => {
        seedLease(h.db, M.dispatcher, ORG, { talk: 'radio-dispatch', monitors: ['radio-ops'] });
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-dispatch' });
        lk.countAs = 'none';
        lk.seat('org-key', 'radio-dispatch', String(M.dispatcher), String(M.onDuty));
        lk.seat('org-key', 'radio-unit-10', String(M.dispatcher));
        lk.seat('org-key', `op-radio-${OP_LIVE}`, String(M.dispatcher));

        // The minute pass alone keeps him: he may hear every one of these nets.
        expect((await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' })).removed).toBe(0);

        const out = await endSessionVoice(ORG, M.dispatcher, 'session_ended');
        expect(out.unreached).toEqual([]);
        expect(leasesOf(M.dispatcher)).toEqual([]);
        expect(leasesOf(M.onDuty)).toEqual(['radio-dispatch']);
        for (const room of ['radio-dispatch', 'radio-unit-10', `op-radio-${OP_LIVE}`]) {
            expect(lk.in('org-key', room), room).not.toContain(String(M.dispatcher));
        }
        expect(lk.in('org-key', 'radio-dispatch')).toEqual([String(M.onDuty)]);
        const rooms = h.audits.filter(a => a.event === 'comms.cut.removed' && a.reason === 'session_ended').map(a => a.room).sort();
        expect(rooms).toEqual(['op-radio-11111111-1111-4111-8111-111111111111', 'radio-dispatch', 'radio-unit-10']);
        expect(h.audits.every(a => a.targetUserId === M.dispatcher)).toBe(true);
    });

    it('through the door: signalSessionEnded runs it behind the caller', async () => {
        lk.seat('org-key', 'radio-dispatch', String(M.dispatcher));
        expect(signalSessionEnded(ORG, M.dispatcher)).toBeUndefined();
        await vi.waitFor(() => { expect(lk.in('org-key', 'radio-dispatch')).toEqual([]); });
    });

    it('LiveKit down: the seats still end, the removal is audited as unreached, and nothing throws', async () => {
        seedLease(h.db, M.dispatcher, ORG, { talk: 'radio-dispatch' });
        lk.seat('org-key', 'radio-dispatch', String(M.dispatcher));
        lk.down.add('org-key');
        const out = await endSessionVoice(ORG, M.dispatcher, 'session_ended');
        expect(out.unreached).toEqual(['radio-dispatch']);
        expect(leasesOf(M.dispatcher)).toEqual([]);
        expect(h.audits).toContainEqual(expect.objectContaining({ event: 'comms.cut.unreached', room: 'radio-dispatch', reason: 'session_ended' }));
    });
});

describe('Radio status shows an operation net exactly to whom its own floor admits', () => {
    const OP_DRAFT = '55555555-5555-4555-8555-555555555555';
    const OP_PIN = '66666666-6666-4666-8666-666666666666';
    const COMMS_ONLY = 30;
    const OP_ROOMS = [OP_LIVE, OP_SECRET, OP_DONE, OP_DRAFT, OP_PIN].map(id => `op-radio-${id}`);

    function seedOps(): void {
        h.db.tables.users.push(member(h.db, { id: COMMS_ONLY, org: ORG, roleId: R.custom, perms: ['user:manage:self', 'comms:manage'], clearance: 9, name: 'Cass' }));
        h.db.tables.operations.push(
            { id: OP_DRAFT, organization_id: ORG, name: 'Op Draft', status: 'Planning', owner_id: null, clearance_level: 0 },
            { id: OP_PIN, organization_id: ORG, name: 'Op Pin', status: 'Active', owner_id: null, clearance_level: 0, is_special: true },
        );
        h.db.tables.operation_participants.push({ operation_id: OP_PIN, user_id: M.noUnit, rsvp_status: 'Going', joined_at: isoIn(-1000) });
        h.db.tables.radio_channels.forEach(c => { if (c.organization_id === ORG) lk.seat('org-key', `radio-${c.id}`, '999'); });
        for (const room of OP_ROOMS) lk.seat('org-key', room, String(M.onDuty));
    }

    async function admits(viewer: number, room: string): Promise<boolean> {
        try {
            await authorizeRoomForUser(ORG, viewer, room);
            return true;
        } catch {
            return false;
        }
    }

    async function compare(label: string): Promise<{ shown: number; hidden: number }> {
        let shown = 0;
        let hidden = 0;
        for (const viewer of [COMMS_ONLY, M.dispatcher, M.onDuty, M.cleared, M.noUnit, M.lead, M.adminAccess, M.commsOnly]) {
            const user = await getUserById(viewer, ORG);
            const read = await getRadioStatus(ORG, user!);
            if (!('source' in read) || read.source !== 'live') throw new Error(`${label}: expected a live read`);
            const seen = new Set(read.activeChannels.map(r => r.roomName).filter(n => n.startsWith('op-radio-')));
            for (const room of OP_ROOMS) {
                const admitted = await admits(viewer, room);
                expect(seen.has(room), `${label}: member ${viewer} on ${room}: status ${seen.has(room)}, floor ${admitted}`).toBe(admitted);
                if (admitted) shown++; else hidden++;
            }
        }
        return { shown, hidden };
    }

    it('over a viewer matrix: comms management only, operations view, uncleared, cleared, a draft off its roster, a PIN roster', async () => {
        seedOps();
        const { shown, hidden } = await compare('as seeded');
        expect(shown).toBeGreaterThan(3);
        expect(hidden).toBeGreaterThan(10);
        const user = await getUserById(COMMS_ONLY, ORG);
        const read = await getRadioStatus(ORG, user!);
        expect(JSON.stringify(read)).not.toMatch(/op-radio-/);
        expect(JSON.stringify(read)).toMatch(/radio-dispatch/);
    });

    it('with Operations switched off, and a marker on the live operation', async () => {
        seedOps();
        h.db.tables.operation_limiting_markers = [{ operation_id: OP_LIVE, marker_id: 7 }];
        h.db.clearance.set(`${ORG}:${M.cleared}`, { level: 5, markers: [7] });
        await compare('marker');
        h.db.tables.organizations = [W.org(ORG, { features: { operations: { enabled: false } } }), W.org(W.OTHER)];
        cache.clear();
        const { shown } = await compare('operations off');
        expect(shown).toBe(0);
    });
});

describe('LOW 3: a missing operation takes the same reads as a hidden one before the one refusal', () => {
    async function readsOf(room: string): Promise<{ tables: string[]; words: string }> {
        cache.clear();
        const before = h.db.calls.length;
        const words = await authorizeRoomForUser(ORG, M.onDuty, room).then(() => 'granted', (e: unknown) => (e as Error).message);
        return { tables: h.db.calls.slice(before).map(c => `${c.table}.${c.verb}`), words };
    }

    it('the same tables, in the same order, and the same words', async () => {
        const hidden = await readsOf(`op-radio-${OP_SECRET}`);
        const missing = await readsOf('op-radio-77777777-7777-4777-8777-777777777777');
        expect(hidden.words).toBe('You are not authorized to join this operation\'s radio.');
        expect(missing.words).toBe(hidden.words);
        expect(missing.tables).toEqual(hidden.tables);
        expect(hidden.tables.length).toBeGreaterThan(2);
    });
});

describe('review: past 50 rooms, every room is read', () => {
    const N_READ = 50;
    /** `count` channel rooms of ORG, each holding someone the pass cannot name (left alone). */
    function seatChannels(count: number): void {
        for (let i = 0; i < count; i++) {
            const id = `ch-${String(i).padStart(3, '0')}`;
            h.db.tables.radio_channels.push({ id, organization_id: ORG, name: `Net ${i}`, sort_order: 100 + i });
            lk.seat('org-key', `radio-${id}`, '99999999');
        }
    }
    async function firstRemoval(passes: number, before?: (m: number) => void): Promise<number> {
        for (let m = 0; m < passes; m++) {
            before?.(m);
            const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' }, m * 60_000);
            if (out.removed > 0) return m;
        }
        return -1;
    }

    it('121 rooms: the walker-back in the last is out within ceil(121 / 50) passes', async () => {
        seatChannels(120);
        lk.countAs = 'none';
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const at = await firstRemoval(Math.ceil(121 / N_READ));
        expect(at).toBeGreaterThanOrEqual(0);
        expect(lk.in('org-key', 'radio-unit-20')).toEqual([]);
    });

    it('whatever order LiveKit lists the rooms in, a new shuffle every read, he is out as soon', async () => {
        seatChannels(120);
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        let s = 7;
        const rnd = (): number => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
        lk.orderRooms = (names) => names.map(n => [rnd(), n] as const).sort((a, b) => a[0] - b[0]).map(([, n]) => n);
        const at = await firstRemoval(Math.ceil(121 / N_READ));
        expect(at).toBeGreaterThanOrEqual(0);
    });

    it('a slow LiveKit that answers 30 lists a pass: each read starts where the last one\'s answers stopped', async () => {
        seatChannels(99);
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty)); // the 100th room by name
        lk.listLimit = 30;
        // 30 rooms a read, each read starting after the last room answered: rooms 1-30, 31-60, 61-90, then 91-100 (verify LOW 1:
        // it was 50 - 30 rooms a turn of ceil(100 / 50) minutes, 42 passes).
        const at = await firstRemoval(Math.ceil(100 / 30));
        expect(at).toBe(Math.ceil(100 / 30) - 1);
        expect(lk.in('org-key', 'radio-unit-20')).toEqual([]);
    });

    it('a room LiveKit will never list holds the place for one read only, and the rooms after it are still read', async () => {
        seatChannels(99);
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const { fakeRooms } = await import('./fixtures/fakeLiveKitRooms');
        const real = fakeRooms.listParticipants;
        fakeRooms.listParticipants = async (...args) => {
            if (args[3] === 'radio-ch-030') throw Object.assign(new Error('LiveKit ListParticipants returned 500.'), { status: 500 });
            return real(...args);
        };
        try {
            // Reads: 1-30 (31 fails, the place stops at 30), 31 failing at the head (passed over), 32-81, 82-100.
            const at = await firstRemoval(5);
            expect(at).toBe(3);
        } finally {
            fakeRooms.listParticipants = real;
        }
    });

    it('the place: the next read starts at the first name after the last room read, round to the first', () => {
        const rooms = ['radio-a', 'radio-c', 'radio-e'].map(name => ({ name }));
        const names = (cursor: string | null) => roomsAfter(rooms, cursor).map(r => r.name);
        expect(names(null)).toEqual(['radio-a', 'radio-c', 'radio-e']);
        expect(names('radio-a')).toEqual(['radio-c', 'radio-e', 'radio-a']);
        expect(names('radio-b')).toEqual(['radio-c', 'radio-e', 'radio-a']);
        expect(names('radio-e')).toEqual(['radio-a', 'radio-c', 'radio-e']);
        expect(names('radio-z')).toEqual(['radio-a', 'radio-c', 'radio-e']);
        expect(roomsAfter([], 'radio-a')).toEqual([]);
    });

    it('the place, over changing rooms: every room is read within ceil(U / 50) reads, U the names open meanwhile', () => {
        // A pure model of the minute pass's place over 15 sizes, with rooms opening and shutting at random every read.
        let s = 11;
        const rnd = (): number => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
        for (const base of [1, 7, 49, 50, 51, 99, 100, 101, 120, 121, 150, 200, 250, 999, 1000]) {
            const steady = Array.from({ length: base }, (_, i) => `radio-s${String(i).padStart(4, '0')}`);
            const churn = Array.from({ length: 20 }, (_, i) => `radio-c${String(i).padStart(4, '0')}`);
            let cursor: string | null = null;
            const lastRead = new Map<string, number>();
            const opened = new Set<string>(steady);
            let worstGap = 0;
            const passes = 4 * Math.ceil((base + churn.length) / N_READ) + 5;
            for (let pass = 0; pass < passes; pass++) {
                const open = [...steady, ...churn.filter(() => rnd() < 0.5)].sort();
                for (const n of open) opened.add(n);
                const read = roomsAfter(open.map(name => ({ name })), cursor).slice(0, N_READ);
                for (const r of read) {
                    // Passes from the last read of this room (or from before the first pass) to this one.
                    if (!r.name.startsWith('radio-c')) worstGap = Math.max(worstGap, pass - (lastRead.get(r.name) ?? -1));
                    lastRead.set(r.name, pass);
                }
                cursor = read[read.length - 1].name;
            }
            const bound = Math.ceil(opened.size / N_READ);
            expect(worstGap, `base ${base}`).toBeLessThanOrEqual(bound);
            for (const n of steady) expect(passes - (lastRead.get(n) ?? -1), `base ${base} ${n}`).toBeLessThanOrEqual(bound);
        }
    });

    it('the session-ended cut reads every room: a kept token in the 61st is found and taken out', async () => {
        seatChannels(60);
        lk.seat('org-key', 'radio-dispatch', String(M.dispatcher)); // no lease row: a kept token
        lk.orderRooms = (names) => [...names.filter(n => n !== 'radio-dispatch'), 'radio-dispatch'];
        const out = await endSessionVoice(ORG, M.dispatcher, 'session_ended');
        expect(out.cut).toEqual(['radio-dispatch']);
        expect(lk.in('org-key', 'radio-dispatch')).toEqual([]);
        expect(new Set(lk.listed.map(l => l.room)).size).toBe(61);
        expect(h.audits).toContainEqual(expect.objectContaining({ event: 'comms.cut.removed', room: 'radio-dispatch', reason: 'session_ended' }));
    });
});

describe('Where the minute pass reads is a place by room name, so opening or shutting rooms moves no room out', () => {
    const TARGET = 'radio-unit-20'; // M.onDuty may not hear unit 20's net (he is in unit 10)
    function channel(id: string, i: number): void {
        h.db.tables.radio_channels.push({ id, organization_id: ORG, name: `Net ${id}`, sort_order: 100 + i });
    }
    /** `count` channel rooms named radio-ch-NNN (sorting before the target), each holding someone the pass leaves alone. */
    function seatChannels(count: number): void {
        for (let i = 0; i < count; i++) {
            const id = `ch-${String(i).padStart(3, '0')}`;
            channel(id, i);
            lk.seat('org-key', `radio-${id}`, '99999999');
        }
    }
    function setOpen(room: string, open: boolean): void {
        const key = `org-key|${room}`;
        if (open && !lk.rooms.has(key)) lk.seat('org-key', room, '99999999');
        if (!open) lk.rooms.delete(key);
    }
    const openNames = (): string[] => [...lk.rooms.keys()].filter(k => k.startsWith('org-key|')).map(k => k.slice('org-key|'.length)).sort();
    /** The schedule this fix replaced (a start from the minute and N): what the verifier's walker-back dodged. */
    function minuteWindow(names: string[], minute: number): string[] {
        const turn = Math.floor(minute / Math.ceil(names.length / 50));
        const start = (((minute * 50 + turn) % names.length) + names.length) % names.length;
        return [...names.slice(start), ...names.slice(0, start)].slice(0, 50);
    }
    /**
     * The walker-back's best choice this minute: the spares open that keep his room out of this read, knowing both the place and
     * the old schedule (out of both if he can, else out of the old one, else out of the place's).
     */
    function dodge(spares: string[], minute: number): void {
        let best = -1;
        let bestMask = 0;
        for (let mask = 0; mask < 2 ** spares.length; mask++) {
            spares.forEach((room, i) => setOpen(room, (mask & (1 << i)) !== 0));
            const open = openNames();
            const place = roomsAfter(open.map(name => ({ name })), netCheckPlaces.roomOf(ORG)).slice(0, 50).map(r => r.name);
            const score = (minuteWindow(open, minute).includes(TARGET) ? 0 : 2) + (place.includes(TARGET) ? 0 : 1);
            if (score > best) { best = score; bestMask = mask; }
        }
        spares.forEach((room, i) => setOpen(room, (bestMask & (1 << i)) !== 0));
    }
    /** `passes` minute passes; he walks back the moment he is out. The most passes from one removal (or the start) to the next. */
    async function worstGap(passes: number, before: (m: number) => void): Promise<{ removals: number; gap: number }> {
        let last = -1;
        let gap = 0;
        let removals = 0;
        for (let m = 0; m < passes; m++) {
            before(m);
            if ((await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' }, m * 60_000)).removed > 0) {
                removals++;
                gap = Math.max(gap, m - last);
                last = m;
                lk.seat('org-key', TARGET, String(M.onDuty));
            }
        }
        return { removals, gap: Math.max(gap, passes - last) };
    }

    it('a walker-back holding four spare rooms (two named before his, two after) and the place itself: out every ceil(U / 50) passes', async () => {
        seatChannels(219);
        const spares = ['sp-0', 'sp-1', 'zz-0', 'zz-1'];
        spares.forEach((id, i) => channel(id, 900 + i));
        lk.seat('org-key', TARGET, String(M.onDuty));
        // U = 219 + his + 4 spares.
        const { removals, gap } = await worstGap(25, (m) => dodge(spares.map(id => `radio-${id}`), m));
        expect(removals).toBeGreaterThanOrEqual(5);
        expect(gap).toBeLessThanOrEqual(Math.ceil(224 / 50));
        expect(h.audits.filter(a => a.event === 'comms.cut.removed' && a.room === TARGET)).toHaveLength(removals);
    }, timeBudget(240_000));

    it('no attacker, one unrelated room opening and shutting at random: never unread past ceil(U / 50) passes', async () => {
        seatChannels(119);
        channel('zz-0', 900);
        lk.seat('org-key', TARGET, String(M.onDuty));
        let s = 4;
        const rnd = (): number => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
        // 12 passes in a row unread at N = 120 or 121 (bound 5).
        const { gap } = await worstGap(30, () => setOpen('radio-zz-0', rnd() < 0.5));
        expect(gap).toBeLessThanOrEqual(Math.ceil(121 / 50));
    }, timeBudget(240_000));
});

describe('Sign-out takes an ally\'s guest off a joint operation\'s net, on the host\'s LiveKit', () => {
    const OP_ROOM = `op-radio-${OP_LIVE}`;
    beforeEach(() => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
    });

    it('a guest with no lease row is out; the host\'s own member beside him stays; the line is in the guest\'s org', async () => {
        const guest = opNetIdentityOf(OP_LIVE, M.otherMember);
        const host = opNetIdentityOf(OP_LIVE, M.onDuty);
        lk.seat('org-key', OP_ROOM, guest, host);
        // The host's minute pass alone keeps him: he may still hear the net.
        expect(await judgeRoom(OTHER, M.otherMember, OP_ROOM)).toBe('holds');
        const out = await endSessionVoice(OTHER, M.otherMember, 'session_ended');
        expect(out).toEqual({ cut: [OP_ROOM], unreached: [], unreadable: [] });
        expect(lk.in('org-key', OP_ROOM)).toEqual([host]);
        expect(lk.removed).toEqual([{ key: 'org-key', room: OP_ROOM, identity: guest }]);
        expect(h.audits).toContainEqual(expect.objectContaining({
            event: 'comms.cut.removed', organizationId: OTHER, targetUserId: M.otherMember, room: OP_ROOM, reason: 'session_ended',
        }));
    });

    it('through the door, when the guest\'s own org has no LiveKit at all', async () => {
        h.db.tables.settings = h.db.tables.settings.filter(r => !(r.organization_id === OTHER && r.key === 'radioConfig'));
        lk.seat('org-key', OP_ROOM, opNetIdentityOf(OP_LIVE, M.otherMember));
        signalSessionEnded(OTHER, M.otherMember);
        await vi.waitFor(() => { expect(lk.in('org-key', OP_ROOM)).toEqual([]); });
    });

    it('only an accepted ally\'s Active operation is read: a pending link and a concluded operation are not, and the minute pass has both', async () => {
        const OP_DONE_ROOM = `op-radio-${OP_DONE}`;
        h.db.tables.operation_allied_orgs = [
            { id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: false },
            { id: 2, operation_id: OP_DONE, organization_id: OTHER, accepted: true },
        ];
        lk.seat('org-key', OP_ROOM, opNetIdentityOf(OP_LIVE, M.otherMember));
        lk.seat('org-key', OP_DONE_ROOM, opNetIdentityOf(OP_DONE, M.otherMember));
        await endSessionVoice(OTHER, M.otherMember, 'session_ended');
        expect(lk.listed.filter(l => l.key === 'org-key')).toEqual([]);
        // He holds neither, so the host's own pass takes him out of both.
        expect(await judgeRoom(OTHER, M.otherMember, OP_ROOM)).toBe('lost');
        expect(await judgeRoom(OTHER, M.otherMember, OP_DONE_ROOM)).toBe('lost');
    });

    it('the host\'s LiveKit down: nothing is told there, nothing throws, and his own org\'s nets are still read', async () => {
        lk.seat('org-key', OP_ROOM, opNetIdentityOf(OP_LIVE, M.otherMember));
        lk.seat('their-key', 'radio-dispatch', String(M.otherMember));
        lk.down.add('org-key');
        const out = await endSessionVoice(OTHER, M.otherMember, 'session_ended');
        expect(out).toEqual({ cut: ['radio-dispatch'], unreached: [], unreadable: [] });
        expect(lk.in('their-key', 'radio-dispatch')).toEqual([]);
    });
});

describe('Every org with a LiveKit is reached within ceil(O / C) passes', () => {
    // The model: each org's check costs one second of the pass's clock at its ListRooms, and each org holds one room with an
    // identity the pass leaves alone, so an org whose check ran writes no `deferred` line and one that was deferred, or reached
    // its room only past the budget, writes one.
    function addOrg(id: string, keyOf: Map<string, string>): void {
        h.db.tables.organizations.push(W.org(id));
        h.db.tables.settings.push({ organization_id: id, key: 'radioConfig', value: { channelName: 'dispatch', url: W.LK_URL, apiKey: `key-${id}`, apiSecret: 's' } });
        h.db.tables.radio_channels.push({ id: 'dispatch', organization_id: id, name: 'Dispatch', sort_order: 10 });
        lk.seat(`key-${id}`, 'radio-dispatch', '99999999');
        keyOf.set(`key-${id}`, id);
    }
    const extra = (prefix: string, n: number): string => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const baseKeys = (): Map<string, string> => new Map<string, string>([['org-key', ORG], ['their-key', OTHER]]);
    interface Pass { started: string[]; deferred: Set<string>; removed: number; from: string | null; next: string | null }
    async function runPasses(n: number, keyOf: Map<string, string>): Promise<Pass[]> {
        const base = Date.now();
        let offset = 0;
        const spy = vi.spyOn(Date, 'now').mockImplementation(() => base + offset);
        let started: string[] = [];
        lk.onListRooms = (key) => { offset += 1000; started.push(keyOf.get(key) as string); };
        const out: Pass[] = [];
        try {
            for (let m = 0; m < n; m++) {
                started = [];
                const from = netCheckPlaces.org();
                const pass = await runNetChecks(m * 60_000);
                out.push({
                    started,
                    deferred: new Set(pass.lines.filter(l => l.outcome === 'deferred').map(l => l.organizationId)),
                    removed: pass.removed,
                    from,
                    next: netCheckPlaces.org(),
                });
            }
        } finally {
            spy.mockRestore();
            lk.onListRooms = null;
        }
        return out;
    }
    const reachedIn = (p: Pass, org: string): boolean => p.started.includes(org) && !p.deferred.has(org);
    /** The pass's orgs in the order it handed them out: id order round the ring from where it started. */
    const orderOf = (p: Pass, all: readonly string[]): string[] => {
        const at = p.from === null ? 0 : all.indexOf(p.from);
        return [...all.slice(at), ...all.slice(0, at)];
    };
    /** The orgs reached in a row from the start of the pass. */
    const reachedRun = (p: Pass, all: readonly string[]): number => {
        const order = orderOf(p, all);
        const miss = order.findIndex(o => !reachedIn(p, o));
        return miss === -1 ? order.length : miss;
    };
    /** The longest run of passes an org was not reached in. */
    const worstGap = (passes: readonly Pass[], all: readonly string[]): number => {
        let worst = 0;
        for (const org of all) {
            let run = 0;
            for (const p of passes) {
                run = reachedIn(p, org) ? 0 : run + 1;
                worst = Math.max(worst, run);
            }
        }
        return worst;
    };

    it('62 orgs, the budget reaching about half: each pass starts at the first org the pass before missed, and every org is reached within ceil(O / C) passes', async () => {
        const keyOf = baseKeys();
        lk.seat('org-key', 'radio-dispatch', '99999999');
        lk.seat('their-key', 'radio-dispatch', '99999999');
        for (let n = 1; n <= 60; n++) addOrg(extra('cccccccc', n), keyOf);
        const all = [...keyOf.values()].sort();
        const passes = await runPasses(24, keyOf);
        expect(Math.min(...passes.map(p => p.started.length))).toBeGreaterThan(20);
        for (const [m, p] of passes.entries()) {
            const order = orderOf(p, all);
            // Started in id order round the ring from where the pass began (the first pass from the first org).
            expect(p.from, `pass ${m}`).toBe(m === 0 ? null : passes[m - 1].next);
            expect([...p.started].sort(), `pass ${m}`).toEqual(order.slice(0, p.started.length).sort());
            // Some orgs started too late to judge their room: started, yet missed.
            expect(p.started.some(o => !reachedIn(p, o)), `pass ${m}`).toBe(true);
            // The next pass starts at the first org this one missed, its own first org aside.
            const miss = order.findIndex((o, at) => at > 0 && !reachedIn(p, o));
            expect(p.next, `pass ${m}`).toBe(order[miss === -1 ? 0 : miss]);
        }
        const perPass = Math.min(...passes.map(p => reachedRun(p, all)));
        expect(perPass).toBeGreaterThan(20);
        // One org went 4 passes in a row unjudged, the bound being 2.
        expect(worstGap(passes, all)).toBeLessThanOrEqual(Math.ceil(all.length / perPass));
    }, timeBudget(240_000));

    it('O = 2C with the walker-back\'s org last of those the first pass starts: out by the second pass, and no org goes unreached past ceil(O / C)', async () => {
        // C: orgs a pass starts under this model.
        const calib = baseKeys();
        lk.seat('org-key', 'radio-dispatch', '99999999');
        lk.seat('their-key', 'radio-dispatch', '99999999');
        for (let n = 1; n <= 78; n++) addOrg(extra('cccccccc', n), calib);
        const [first] = await runPasses(1, calib);
        const C = first.started.length;
        expect(C).toBeGreaterThan(20);
        expect(first.started.filter(o => !reachedIn(first, o)).length).toBeGreaterThan(0);

        seedWorld(h.db);
        cache.clear();
        lk.reset();
        netCheckPlaces.reset();
        h.audits = [];
        const keyOf = baseKeys();
        // C - 1 orgs that sort before ORG, then ORG and OTHER, then C - 1 after: O = 2C, ORG the C-th started.
        for (let n = 1; n <= C - 1; n++) addOrg(extra('00000000', n), keyOf);
        lk.seat('their-key', 'radio-dispatch', '99999999');
        for (let n = 1; n <= C - 1; n++) addOrg(extra('cccccccc', n), keyOf);
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const all = [...keyOf.values()].sort();
        expect(all.indexOf(ORG)).toBe(C - 1);
        const passes = await runPasses(20, keyOf);
        const out = passes.findIndex(p => p.removed > 0);
        expect(out).toBeGreaterThanOrEqual(0);
        expect(out).toBeLessThanOrEqual(1);
        expect(lk.in('org-key', 'radio-unit-20')).toEqual([]);
        expect(h.audits.filter(a => a.event === 'comms.cut.removed' && a.targetUserId === M.onDuty)).toHaveLength(1);
        const perPass = Math.min(...passes.map(p => reachedRun(p, all)));
        expect(worstGap(passes, all)).toBeLessThanOrEqual(Math.ceil(all.length / perPass));
    }, timeBudget(240_000));

    it('a pass whose first org reached its room only past the budget still moves on: the next starts at the first org missed after it', async () => {
        const keyOf = baseKeys();
        lk.seat('org-key', 'radio-dispatch', '99999999');
        lk.seat('their-key', 'radio-dispatch', '99999999');
        for (let n = 1; n <= 8; n++) addOrg(extra('cccccccc', n), keyOf);
        const all = [...keyOf.values()].sort();
        const base = Date.now();
        let offset = 0;
        const spy = vi.spyOn(Date, 'now').mockImplementation(() => base + offset);
        // Every check reaches its room past the budget, the pass's first included.
        lk.onListRooms = () => { offset = NET_CHECK_BUDGET_MS + 1; };
        const nexts: Array<string | null> = [];
        try {
            for (let m = 0; m < 3; m++) {
                offset = 0;
                await runNetChecks(m * 60_000);
                nexts.push(netCheckPlaces.org());
            }
        } finally {
            spy.mockRestore();
        }
        expect(nexts).toEqual([all[1], all[2], all[3]]);
    });

    it('a pass that reached every org starts at the same one again', async () => {
        const first: string[] = [];
        lk.onListRooms = (key) => { first.push(key); };
        await runNetChecks(0);
        const again: string[] = [];
        lk.onListRooms = (key) => { again.push(key); };
        await runNetChecks(60_000);
        expect([...first].sort()).toEqual(['org-key', 'their-key']);
        expect([...again].sort()).toEqual([...first].sort());
        expect(netCheckPlaces.org()).toBe([ORG, OTHER].sort()[0]);
        expect(NET_CHECK_BUDGET_MS).toBe(30_000);
    });
});

describe('One session-ended read of an org\'s LiveKit at a time, the sign-outs meanwhile merged', () => {
    const MEMBERS = [M.noUnit, M.cleared, M.lead, M.unit20, M.offDuty];
    function seatRooms(count: number): void {
        for (let i = 0; i < count; i++) {
            const id = `ch-${String(i).padStart(3, '0')}`;
            h.db.tables.radio_channels.push({ id, organization_id: ORG, name: `Net ${i}`, sort_order: 100 + i });
            lk.seat('org-key', `radio-${id}`, '99999999');
        }
        MEMBERS.forEach((id, i) => lk.seat('org-key', `radio-ch-${String(i * 11).padStart(3, '0')}`, String(id)));
    }
    const stillIn = (): string[] => MEMBERS.filter(id => [...lk.rooms.values()].some(p => p.some(x => x.identity === String(id)))).map(String);

    it('five sign-outs at once: every one is out, and the org\'s rooms are listed twice, not five times', async () => {
        seatRooms(300);
        let roomReads = 0;
        lk.onListRooms = () => { roomReads++; };
        await Promise.all(MEMBERS.map(id => endSessionVoice(ORG, id, 'session_ended')));
        expect(stillIn()).toEqual([]);
        expect(roomReads).toBeLessThanOrEqual(2);
        expect(lk.listed.length).toBeLessThanOrEqual(2 * 300);
    }, timeBudget(60_000));

    it('one change naming five: one read for them all', async () => {
        seatRooms(300);
        let roomReads = 0;
        lk.onListRooms = () => { roomReads++; };
        await endSessionsVoice(ORG, MEMBERS);
        expect(stillIn()).toEqual([]);
        expect(roomReads).toBe(1);
        expect(lk.listed.length).toBe(300);
    }, timeBudget(60_000));

    it('five signals through the door: all out, the rooms listed at most twice', async () => {
        seatRooms(300);
        for (const id of MEMBERS) signalSessionEnded(ORG, id);
        await vi.waitFor(() => { expect(stillIn()).toEqual([]); }, { timeout: timeBudget(30_000) });
        expect(lk.listed.length).toBeLessThanOrEqual(2 * 300);
    }, timeBudget(60_000));

    it('a sign-out arriving while a read runs waits for the next one, so a room that read already passed still finds him', async () => {
        seatRooms(60);
        const { fakeRooms } = await import('./fixtures/fakeLiveKitRooms');
        const real = fakeRooms.listParticipants;
        let late: Promise<unknown> | null = null;
        fakeRooms.listParticipants = async (...args) => {
            const people = await real(...args);
            if (late === null && args[3] === 'radio-ch-001') {
                // radio-ch-001 has just been read: now he joins it and signs out.
                lk.seat('org-key', 'radio-ch-001', String(M.dispatcher));
                late = endSessionVoice(ORG, M.dispatcher, 'session_ended');
            }
            return people;
        };
        try {
            await endSessionVoice(ORG, M.noUnit, 'session_ended');
            expect(late).not.toBeNull();
            expect(await late).toEqual({ cut: ['radio-ch-001'], unreached: [], unreadable: [] });
            expect(lk.in('org-key', 'radio-ch-001')).toEqual(['99999999']);
        } finally {
            fakeRooms.listParticipants = real;
        }
    });
});

/**
 * Refuse every users read whose `.in('id', ...)` names an id `refuse` picks, with this Postgres code, the way Postgres refuses an id
 * past users.id's integer range (22003). Counts the reads that named one. Undone by the file's beforeEach.
 */
function refuseUsersReads(refuse: (id: number) => boolean, code: string): { sent: number } {
    const seen = { sent: 0 };
    const client = h.db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> };
    const realFrom = client.from;
    client.from = (table: string) => {
        const b = realFrom(table);
        if (table !== 'users') return b;
        let refused = false;
        const realIn = b.in;
        b.in = (col: unknown, v: unknown) => {
            if (col === 'id' && Array.isArray(v) && v.some(x => refuse(Number(x)))) {
                refused = true;
                seen.sent++;
            }
            return realIn(col, v);
        };
        const realThen = b.then;
        b.then = (resolve: unknown, reject: unknown) => (refused
            ? Promise.resolve((resolve as (x: unknown) => unknown)({ data: null, error: { code, message: 'refused' } }))
            : realThen(resolve, reject));
        return b;
    };
    return seen;
}

describe('An occupant the pass cannot name never holds the room place', () => {
    const INT4_MAX = 2_147_483_647;
    const TARGET = 'radio-unit-20'; // M.onDuty is in unit 10: he may not hear unit 20's net

    it('a numeric identity names a member only inside users.id\'s range', () => {
        expect(memberIdOfIdentity('1')).toBe(1);
        expect(memberIdOfIdentity(String(INT4_MAX))).toBe(INT4_MAX);
        expect(memberIdOfIdentity(String(INT4_MAX + 1))).toBeNull();
        expect(memberIdOfIdentity('3000000000')).toBeNull();
        expect(memberIdOfIdentity('9007199254740991')).toBeNull();
        expect(memberIdOfIdentity('007')).toBeNull();
        expect(memberIdOfIdentity('0')).toBeNull();
        expect(memberIdOfIdentity('+15550100')).toBeNull();
    });

    it('membersOfOrg never sends an id past the range, and still names the members in it', async () => {
        const seen = refuseUsersReads(id => id > INT4_MAX, '22003');
        expect(await membersOfOrg(ORG, [3_000_000_000, INT4_MAX + 1, M.onDuty])).toEqual(new Set([M.onDuty]));
        expect(seen.sent).toBe(0);
    });

    it('a foreign identity 3000000000 beside the walker-back: he is out, the identity is left alone, and nothing failed', async () => {
        const seen = refuseUsersReads(id => id > INT4_MAX, '22003');
        lk.seat('org-key', TARGET, '3000000000', String(M.onDuty));
        const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' }, 0);
        expect(out).toMatchObject({ removed: 1, unnamed: 1, failed: false });
        expect(lk.in('org-key', TARGET)).toEqual(['3000000000']);
        expect(seen.sent).toBe(0);
    });

    it('the same on a deleted net\'s room: the deletion\'s checkRoom takes the walker-back out', async () => {
        const seen = refuseUsersReads(id => id > INT4_MAX, '22003');
        lk.seat('org-key', 'radio-ops', '3000000000', String(M.onDuty));
        h.db.tables.radio_channels = h.db.tables.radio_channels.filter(c => !(c.id === 'ops' && c.organization_id === ORG));
        const out = await checkRoom(ORG, 'radio-ops', 'net_deleted');
        expect(out).toMatchObject({ removed: 1, unnamed: 1, failed: false });
        expect(lk.in('org-key', 'radio-ops')).toEqual(['3000000000']);
        expect(seen.sent).toBe(0);
    });

    it('the rig\'s case: the foreign identity alone in the first room by name, the walker-back in another: out on the first check, the place past both', async () => {
        const seen = refuseUsersReads(id => id > INT4_MAX, '22003');
        lk.seat('org-key', 'radio-dispatch', '3000000000');
        lk.seat('org-key', TARGET, String(M.onDuty));
        const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' }, 0);
        expect(out).toMatchObject({ removed: 1, failed: false });
        expect(lk.in('org-key', TARGET)).toEqual([]);
        expect(lk.in('org-key', 'radio-dispatch')).toEqual(['3000000000']);
        expect(netCheckPlaces.roomOf(ORG)).toBe(TARGET);
        expect(seen.sent).toBe(0);
    });

    it('a room whose occupants\' read fails is passed, `failed`: the room after it is judged in the same check, and the place moves past both', async () => {
        // An id in range whose read the database refuses: that failure belongs to its room alone.
        refuseUsersReads(id => id === 424242, '57014');
        lk.seat('org-key', 'radio-dispatch', '424242');
        lk.seat('org-key', TARGET, String(M.onDuty));
        const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' }, 0);
        expect(out).toMatchObject({ removed: 1, failed: true });
        expect(lk.in('org-key', TARGET)).toEqual([]);
        expect(lk.in('org-key', 'radio-dispatch')).toEqual(['424242']);
        expect(netCheckPlaces.roomOf(ORG)).toBe(TARGET);
    });

    it('120 rooms, the read failing for every check of the third: every room is read within ceil(120 / 50) checks and the walker-back is out', async () => {
        refuseUsersReads(id => id === 424242, '57014');
        for (let i = 0; i < 119; i++) {
            const id = `ch-${String(i).padStart(3, '0')}`;
            h.db.tables.radio_channels.push({ id, organization_id: ORG, name: `Net ${i}`, sort_order: 100 + i });
            lk.seat('org-key', `radio-${id}`, i === 2 ? '424242' : '99999999');
        }
        lk.seat('org-key', TARGET, String(M.onDuty));
        const outs = [];
        for (let m = 0; m < Math.ceil(120 / 50); m++) outs.push(await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' }, m * 60_000));
        // 50 distinct rooms listed in 10 checks, unit 20's never.
        expect(new Set(lk.listed.map(l => l.room)).size).toBe(120);
        expect(outs.reduce((s, o) => s + o.removed, 0)).toBe(1);
        expect(lk.in('org-key', TARGET)).toEqual([]);
    });
});

describe('Sign-out pages the accepted links, so an old link on a live joint operation is still read', () => {
    const OP_ROOM = `op-radio-${OP_LIVE}`;
    function seedLinks(concluded: number): void {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        for (let n = 1; n <= concluded; n++) {
            const id = `55555555-0000-4000-8000-${String(n).padStart(12, '0')}`;
            h.db.tables.operations.push({ id, organization_id: ORG, name: `Old ${n}`, status: 'Concluded', owner_id: null, clearance_level: 0 });
            h.db.tables.operation_allied_orgs.push({ id: 1 + n, operation_id: id, organization_id: OTHER, accepted: true });
        }
    }

    it('200 newer accepted links on concluded operations: the guest on the Active net is out at sign-out, the links read to an empty page', async () => {
        seedLinks(200);
        const guest = opNetIdentityOf(OP_LIVE, M.otherMember);
        lk.seat('org-key', OP_ROOM, guest);
        const out = await endSessionVoice(OTHER, M.otherMember, 'session_ended');
        expect(out).toEqual({ cut: [OP_ROOM], unreached: [], unreadable: [] });
        expect(lk.in('org-key', OP_ROOM)).toEqual([]);
        // 200 links, the oldest one, then the empty page that ends the read.
        expect(h.db.calls.filter(c => c.table === 'operation_allied_orgs' && c.verb === 'select')).toHaveLength(3);
    });
});

describe('A slow host LiveKit never holds back the member\'s own removal', () => {
    const JOINT = (n: number): string => `66666666-0000-4000-8000-${String(n).padStart(12, '0')}`;
    function seedJointNets(count: number): void {
        h.db.tables.operation_allied_orgs = [];
        for (let n = 1; n <= count; n++) {
            h.db.tables.operations.push({ id: JOINT(n), organization_id: ORG, name: `Joint ${n}`, status: 'Active', owner_id: null, clearance_level: 0 });
            h.db.tables.operation_allied_orgs.push({ id: n, operation_id: JOINT(n), organization_id: OTHER, accepted: true });
        }
    }
    const isHostNet = (key: string, room: string): boolean => key === 'org-key' && room.startsWith('op-radio-');
    const goneFrom = (key: string, room: string, id: number): boolean => !lk.in(key, room).includes(String(id));
    const pause = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

    it('50 joint nets at 80 ms a list on the host: both members are out of their own room at once, and the nets are listed six at a time', async () => {
        seedJointNets(50);
        lk.seat('their-key', 'radio-dispatch', String(M.otherMember), String(M.otherDispatcher));
        lk.seat('org-key', `op-radio-${JOINT(7)}`, opNetIdentityOf(JOINT(7), M.otherMember));
        const real = liveKitFake.listParticipants;
        let hostLists = 0;
        let inFlight = 0;
        let peak = 0;
        liveKitFake.listParticipants = async (url: string, key: string, secret: string, room: string) => {
            if (!isHostNet(key, room)) return real(url, key, secret, room);
            hostLists++;
            peak = Math.max(peak, ++inFlight);
            try {
                await pause(80);
                return await real(url, key, secret, room);
            } finally {
                inFlight--;
            }
        };
        try {
            const t0 = Date.now();
            const first = endSessionVoice(OTHER, M.otherMember, 'session_ended');
            await pause(200);
            const second = endSessionVoice(OTHER, M.otherDispatcher, 'session_ended');
            let t1 = -1;
            let t2 = -1;
            while ((t1 < 0 || t2 < 0) && Date.now() - t0 < timeBudget(20_000)) {
                if (t1 < 0 && goneFrom('their-key', 'radio-dispatch', M.otherMember)) t1 = Date.now() - t0;
                if (t2 < 0 && goneFrom('their-key', 'radio-dispatch', M.otherDispatcher)) t2 = Date.now() - t0;
                await pause(5);
            }
            await Promise.all([first, second]);
            // 4,420 ms and 8,820 ms (the 50 lists one after another, ahead of every removal).
            expect(t1).toBeGreaterThanOrEqual(0);
            expect(t1).toBeLessThan(timeBudget(400));
            expect(t2).toBeGreaterThanOrEqual(200);
            expect(t2 - 200).toBeLessThan(timeBudget(400));
            // Each sign-out's joint part lists all 50 inside its deadline, six at a time.
            expect(peak).toBeLessThanOrEqual(6);
            expect(hostLists).toBe(100);
            expect(lk.in('org-key', `op-radio-${JOINT(7)}`)).toEqual([]);
        } finally {
            liveKitFake.listParticipants = real;
        }
    }, timeBudget(60_000));

    it('a host LiveKit that never answers: the joint part ends at its deadline with no list started after it, and the own room is cut at once', async () => {
        seedJointNets(50);
        lk.seat('their-key', 'radio-dispatch', String(M.otherMember));
        const real = liveKitFake.listParticipants;
        let hostLists = 0;
        let inFlight = 0;
        let peak = 0;
        liveKitFake.listParticipants = async (url: string, key: string, secret: string, room: string, opts?: { timeoutMs?: number }) => {
            if (!isHostNet(key, room)) return real(url, key, secret, room);
            hostLists++;
            peak = Math.max(peak, ++inFlight);
            try {
                // The host never answers: the call runs to the time it was given, then fails as the real client's would.
                await pause(opts?.timeoutMs ?? 60_000);
                throw Object.assign(new Error('LiveKit ListParticipants request failed.'), { failure: 'unreachable' });
            } finally {
                inFlight--;
            }
        };
        try {
            const t0 = Date.now();
            const done = endSessionVoice(OTHER, M.otherMember, 'session_ended');
            let tOwn = -1;
            while (tOwn < 0 && Date.now() - t0 < timeBudget(20_000)) {
                if (goneFrom('their-key', 'radio-dispatch', M.otherMember)) tOwn = Date.now() - t0;
                await pause(5);
            }
            await done;
            const total = Date.now() - t0;
            expect(tOwn).toBeGreaterThanOrEqual(0);
            expect(tOwn).toBeLessThan(timeBudget(1_000));
            // One deadline for the whole part (4 s), six lists at once, none started once too little of it is left.
            expect(total).toBeLessThan(4_000 + timeBudget(1_500));
            expect(peak).toBeLessThanOrEqual(6);
            expect(hostLists).toBeLessThanOrEqual(6);
        } finally {
            liveKitFake.listParticipants = real;
        }
    }, timeBudget(60_000));
});
