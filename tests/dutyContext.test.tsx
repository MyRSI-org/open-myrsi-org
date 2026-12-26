import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, waitFor, screen } from '@testing-library/react';
import React from 'react';
import type { DutyShiftWire } from '../types';

// =============================================================================
// Foundation 03 — duty as a shift: the client contexts
// =============================================================================
// The contract the header, roster, dispatch board, pickers and forms code
// against.
//
//   useMembers() → { dutyMode, onDutyCount, shifts, myShift, shiftFor }
//   useAuth()    → { startDuty, topUpDuty, endDuty, clearDuty }   (via SessionContext)
//
// Three things are proved by RUNNING the providers against a fake API, never by
// reading their source:
//
//   1. The reading is the SERVER's. `onDutyCount` / `dutyMode` land from 'main'
//      and the whole board lands from the 'duty' subset, which the duty_update
//      handler and every duty method refetch. Nothing counts
//      `members.filter(isDuty)` any more.
//   2. Nothing about a member's heartbeat reaches the roster. The old
//      users_presence branch patched `isDuty` + a raw `lastActiveAt` onto every
//      roster row; the 'duty' branch fans the board out and touches no row.
//   3. Each duty method calls ONE action with the right payload, refetches ONLY the
//      board (not the boot bundle refreshUser() pulls), and holds the in-flight flag
//      for the round trip — releasing it when the action throws.
//
// MembersContext, DataContext, DataCoreContext and SessionContext are REAL. The
// thirteen feature contexts DataContext composes are Proxy stubs (the shape
// tests/stateGenerationGuard uses), the realtime client is a fake channel and the
// API is a recorder.

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface FakeChannel {
    name: string;
    handlers: Map<string, (payload: unknown) => void>;
    statusCb?: (status: string) => void;
    on(kind: string, filter: { event?: string }, cb: (payload: unknown) => void): FakeChannel;
    subscribe(cb?: (status: string) => void): FakeChannel;
}

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

const api = vi.hoisted(() => ({
    /** Every RPC, in order. */
    rpc: [] as Array<{ action: string; payload: unknown }>,
    /** Every subset fetched, in order. */
    fetched: [] as string[],
    /** How many times the boot bundle was pulled. */
    boots: 0,
    /** What getInitialState returns. */
    boot: {} as Record<string, unknown>,
    /** What getStateSubset returns, per subset. */
    subsets: {} as Record<string, unknown>,
    /** Actions that reject (the failure path). */
    failing: new Set<string>(),
}));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async (action: string, payload: unknown) => {
            api.rpc.push({ action, payload });
            if (api.failing.has(action)) throw new Error(`${action} refused`);
            return { data: null };
        },
        getStateSubset: async (subset: string) => {
            api.fetched.push(subset);
            return api.subsets[subset] ?? {};
        },
        getInitialState: async () => { api.boots += 1; return api.boot; },
    },
}));

const ui = vi.hoisted(() => ({ toggling: [] as boolean[] }));

vi.mock('../contexts/UIContext', () => ({
    useUI: () => ({
        setIsTogglingDuty: (v: boolean) => { ui.toggling.push(v); },
        addToast: () => {}, playSound: () => {}, setOperationAlert: () => {},
    }),
}));

/** A recording function for any property — DataContext only calls `set*` on these. */
const stub = () => {
    const cache = new Map<string, ReturnType<typeof vi.fn>>();
    return new Proxy({}, {
        get(_t, prop: string) {
            if (prop === 'then' || typeof prop === 'symbol') return undefined;
            if (!cache.has(prop)) cache.set(prop, vi.fn());
            return cache.get(prop);
        },
    });
};

for (const ctx of [
    'ConfigContext', 'OperationsContext', 'IntelContext', 'HRContext',
    'WarehouseContext', 'FleetContext',
    'GovernmentContext', 'RequestsContext', 'AnnouncementsContext', 'FinancesContext',
    'QuartermasterContext',
]) {
    const hook = 'use' + ctx.replace('Context', '');
    const value = stub();
    vi.doMock(`../contexts/${ctx}`, () => ({ [hook]: () => value }));
}

const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');
const { DataProvider } = await import('../contexts/DataContext');
const { SessionProvider, useSession } = await import('../contexts/SessionContext');

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const ORG = 'org-1';
const NOW = Date.parse('2026-09-20T20:00:00.000Z');
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const shift = (userId: number, over: Partial<DutyShiftWire> = {}): DutyShiftWire => ({
    id: `shift-${userId}`, userId, capability: 'Medical',
    startedAt: iso(-60_000), endsAt: iso(3 * 60 * 60_000), toppedUpAt: null,
    endedAt: null, endedReason: null, clearedBy: null, state: 'available', ...over,
});

/** A roster row (the lite shape 'main' ships) — `timezone` set so the auto-detect stays quiet. */
const user = (id: number, over: Record<string, unknown> = {}) => ({
    id, discordId: '', name: `Member ${id}`, avatarUrl: '', rsiHandle: `m${id}`, role: 'Member',
    roleId: 3, reputation: 0, isDuty: false, permissions: ['user:toggle_duty'], createdAt: '', timezone: 'UTC', ...over,
});

type Handle = {
    members: ReturnType<typeof useMembers>;
    session: ReturnType<typeof useSession>;
    core: ReturnType<typeof useDataCore>;
};
let h: Handle;

/**
 * Captured in an effect, not during render (react-hooks/globals); a LAYOUT effect, so the handle is current the moment
 * the DOM it was rendered with commits. A passive effect can land after a waitFor on that DOM resolves under load, and
 * a test then read the previous render's handle (allUsers [] beside the count it was rendered with).
 */
const Probe: React.FC = () => {
    const members = useMembers();
    const session = useSession();
    const core = useDataCore();
    React.useLayoutEffect(() => { h = { members, session, core }; }, [members, session, core]);
    return (
        <div>
            <span data-testid="init">{String(session.isInitialized)}</span>
            <span data-testid="mode">{members.dutyMode}</span>
            <span data-testid="count">{members.onDutyCount}</span>
            <span data-testid="shifts">{members.shifts.map(s => s.userId).join(',')}</span>
            <span data-testid="mine">{members.myShift?.id ?? 'none'}</span>
        </div>
    );
};

async function boot(bundle: Record<string, unknown>) {
    api.boot = bundle;
    render(
        <DataCoreProvider>
            <MembersProvider>
                <DataProvider>
                    <SessionProvider><Probe /></SessionProvider>
                </DataProvider>
            </MembersProvider>
        </DataCoreProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('init').textContent).toBe('true'));
    // Assertions below are about what happens AFTER boot.
    api.rpc = []; api.fetched = []; ui.toggling = [];
}

const baseChannel = () => (rt.channels as FakeChannel[]).filter(c => c.name === 'live').at(-1);

beforeEach(() => {
    rt.channels = [];
    api.rpc = []; api.fetched = []; api.boots = 0; api.boot = {}; api.subsets = {}; api.failing = new Set();
    ui.toggling = [];
    window.history.replaceState({}, '', '/');
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

// ---------------------------------------------------------------------------
// 1. The reading is the server's
// ---------------------------------------------------------------------------

describe('the on-duty reading lands from the server, for everyone', () => {
    it('a Client with NO roster still receives onDutyCount + dutyMode from main', async () => {
        // The roster is projected to nothing for a Client; the scalar + mode on the
        // boot bundle are the only reading they ever get, and the request-form
        // warning is built on them.
        await boot({ currentUser: user(9, { role: 'Client', permissions: [] }), users: [], onDutyCount: 2, dutyMode: 'off' });
        expect(screen.getByTestId('count').textContent).toBe('2');
        expect(screen.getByTestId('mode').textContent).toBe('off');
        expect(screen.getByTestId('shifts').textContent).toBe('');
        expect(screen.getByTestId('mine').textContent).toBe('none');
    });

    it('a missing or unknown mode reads as availability, never off', async () => {
        await boot({ currentUser: user(9), users: [], onDutyCount: 0 });
        expect(screen.getByTestId('mode').textContent).toBe('availability');
        await act(async () => { h.core.applyStateData({ dutyMode: 'crews' }); });
        expect(screen.getByTestId('mode').textContent).toBe('availability');
        // The four modes are words the server sends, and each lands as sent.
        await act(async () => { h.core.applyStateData({ dutyMode: 'elements' }); });
        expect(screen.getByTestId('mode').textContent).toBe('elements');
    });

    it('is NEVER derived from the roster flag — a roster full of isDuty rows counts what the server said', async () => {
        // The old context counted members.filter(isDuty) whenever it held a roster,
        // so a lapsed shift (flag still true until the sweep) was "on duty" to staff
        // and "off" to the Client reading the scalar — two readings of one thing.
        await boot({
            currentUser: user(5),
            users: [user(5, { isDuty: true }), user(6, { isDuty: true }), user(7, { isDuty: true })],
            onDutyCount: 1,
            dutyMode: 'availability',
        });
        expect(h.members.allUsers).toHaveLength(3);
        expect(screen.getByTestId('count').textContent).toBe('1');
    });

    it('the duty subset lands the whole board: mode, count and shifts', async () => {
        await boot({ currentUser: user(5), users: [user(5), user(6)], onDutyCount: 0, dutyMode: 'availability' });
        api.subsets.duty = { mode: 'availability', onDutyCount: 2, shifts: [shift(5), shift(6, { state: 'tasked' })] };

        await act(async () => { await h.members.refreshDuty(); });

        expect(api.fetched).toEqual(['duty']);
        expect(screen.getByTestId('count').textContent).toBe('2');
        expect(screen.getByTestId('shifts').textContent).toBe('5,6');
        expect(h.members.shiftFor(6)?.state).toBe('tasked');
        expect(h.members.shiftFor(7)).toBeNull();
    });

    it('a member\'s shift is found by its index, not by walking the board: a page of chips asks for every row it draws', async () => {
        await boot({ currentUser: user(5), users: [user(5), user(6)], onDutyCount: 0, dutyMode: 'availability' });
        let walked = 0;
        const board = Array.from({ length: 200 }, (_, i) => {
            const own = i + 1;
            return Object.defineProperty(shift(own), 'userId', { get: () => { walked += 1; return own; }, enumerable: true });
        });
        // A second row for a member: the first answers, as a scan of the board would.
        board.push(shift(6, { id: 'shift-6-late', state: 'tasked' }));
        await act(async () => { h.core.applyStateData({ duty: { mode: 'availability', onDutyCount: 200, shifts: board } }); });
        walked = 0;
        for (let id = 1; id <= 200; id++) expect(h.members.shiftFor(id)).toBe(board[id - 1]);
        expect(walked).toBe(0);
        expect(h.members.shiftFor(999)).toBeNull();
    });

    it('lands zero — 0 is the value that gates the request form, and a truthiness guard would drop it', async () => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 3, dutyMode: 'availability' });
        expect(screen.getByTestId('count').textContent).toBe('3');

        api.subsets.duty = { mode: 'off', onDutyCount: 0, shifts: [] };
        await act(async () => { await h.members.refreshDuty(); });

        expect(screen.getByTestId('count').textContent).toBe('0');
        expect(screen.getByTestId('mode').textContent).toBe('off');

        // The nested shape is caught by the board setter ALONE (the top-level
        // scalar setter cannot see inside `duty`), so this is the guard in isolation.
        await act(async () => { h.core.applyStateData({ duty: { mode: 'availability', onDutyCount: 4, shifts: [] } }); });
        expect(screen.getByTestId('count').textContent).toBe('4');
        await act(async () => { h.core.applyStateData({ duty: { mode: 'availability', onDutyCount: 0, shifts: [] } }); });
        expect(screen.getByTestId('count').textContent).toBe('0');
    });

    it('the boot bundle carries the board nested as `duty`, and it lands the same way', async () => {
        await boot({
            currentUser: user(5), users: [user(5)], onDutyCount: 1, dutyMode: 'availability',
            duty: { mode: 'availability', onDutyCount: 1, shifts: [shift(5)] },
        });
        expect(screen.getByTestId('shifts').textContent).toBe('5');
        expect(screen.getByTestId('mine').textContent).toBe('shift-5');
    });

    it('an unrelated payload passing through applyStateData leaves the board alone', async () => {
        await boot({
            currentUser: user(5), users: [user(5)], onDutyCount: 1, dutyMode: 'availability',
            duty: { mode: 'availability', onDutyCount: 1, shifts: [shift(5)] },
        });
        await act(async () => { h.core.applyStateData({ syncedDiscordRoles: [], announcements: [] }); });
        expect(screen.getByTestId('count').textContent).toBe('1');
        expect(screen.getByTestId('shifts').textContent).toBe('5');
    });
});

describe('myShift is the viewer\'s own row', () => {
    it('resolves for the current user and is null for anyone else', async () => {
        await boot({ currentUser: user(5), users: [user(5), user(6)], onDutyCount: 0, dutyMode: 'availability' });

        api.subsets.duty = { mode: 'availability', onDutyCount: 1, shifts: [shift(6)] };
        await act(async () => { await h.members.refreshDuty(); });
        expect(screen.getByTestId('mine').textContent).toBe('none');
        expect(h.members.shiftFor(6)?.id).toBe('shift-6');

        api.subsets.duty = { mode: 'availability', onDutyCount: 2, shifts: [shift(6), shift(5)] };
        await act(async () => { await h.members.refreshDuty(); });
        expect(screen.getByTestId('mine').textContent).toBe('shift-5');
    });

    it('follows the row out — a cleared shift leaves myShift null on the next board', async () => {
        await boot({
            currentUser: user(5), users: [user(5)], onDutyCount: 1, dutyMode: 'availability',
            duty: { mode: 'availability', onDutyCount: 1, shifts: [shift(5)] },
        });
        expect(screen.getByTestId('mine').textContent).toBe('shift-5');
        api.subsets.duty = { mode: 'availability', onDutyCount: 0, shifts: [] };
        await act(async () => { await h.members.refreshDuty(); });
        expect(screen.getByTestId('mine').textContent).toBe('none');
    });
});

// ---------------------------------------------------------------------------
// 2. Nothing about the heartbeat reaches the roster
// ---------------------------------------------------------------------------

describe('the duty branch patches NO roster row', () => {
    it('a board that carries a legacy usersPresence key changes neither isDuty nor adds lastActiveAt', async () => {
        // The users_presence branch this replaces wrote `{ isDuty, lastActiveAt }` onto
        // every matching roster row via `any`. If that path ever came back, a raw
        // heartbeat timestamp would ride the roster to every staff viewer.
        await boot({ currentUser: user(5), users: [user(6)], onDutyCount: 0, dutyMode: 'availability' });
        const before = h.members.allUsers[0];

        api.subsets.duty = {
            mode: 'availability', onDutyCount: 1, shifts: [shift(6)],
            usersPresence: [{ userId: 6, isDuty: true, lastActiveAt: iso(0) }],
        };
        await act(async () => { await h.members.refreshDuty(); });

        const after = h.members.allUsers[0];
        expect(after).toBe(before); // the same object — the roster was not rewritten
        expect(after.isDuty).toBe(false);
        expect('lastActiveAt' in after).toBe(false);
        expect(h.members.shiftFor(6)?.state).toBe('available'); // the board did land
    });
});

// ---------------------------------------------------------------------------
// The realtime path, end to end
// ---------------------------------------------------------------------------

describe('duty_update re-reads the board through the permission-gated subset', () => {
    it('handler → DataContext branch → the Members slice, with the payload ignored', async () => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'availability' });
        await act(async () => { await h.core.notifyDbConnected(ORG); });
        const channel = baseChannel();
        expect(channel, 'the base channel is built').toBeDefined();
        const handler = channel?.handlers.get('duty_update');
        expect(handler, 'duty_update is a base-channel handler').toBeTypeOf('function');

        api.subsets.duty = { mode: 'availability', onDutyCount: 1, shifts: [shift(5)] };
        // A forged payload full of row content must buy the forger nothing: the
        // handler fetches the board, it does not apply what it was sent.
        await act(async () => { await handler?.({ payload: { userId: 5, shifts: [shift(99)], onDutyCount: 40 } }); });

        await waitFor(() => expect(screen.getByTestId('shifts').textContent).toBe('5'));
        expect(api.fetched).toEqual(['duty']);
        expect(screen.getByTestId('count').textContent).toBe('1');
    });
});

// ---------------------------------------------------------------------------
// 3. The four methods on useAuth() (via SessionContext)
// ---------------------------------------------------------------------------

describe('the duty methods: one action each, then the board — never the boot bundle', () => {
    const CASES: Array<[string, (s: Handle['session']) => Promise<unknown>, string, unknown]> = [
        // The role is the only thing sent (no channel, no location).
        ['startDuty', s => s.startDuty({ capability: 'Medical' }), 'duty:start', { capability: 'Medical' }],
        // Omitted stays omitted: the server keeps a live row's role on a top-up and carries a
        // lapsed row's into "Start again"; an explicit null clears it.
        ['startDuty with nothing chosen', s => s.startDuty({}), 'duty:start', {}],
        ['startDuty clearing a field on purpose', s => s.startDuty({ capability: null }), 'duty:start', { capability: null }],
        // Going on for a held watch sends the slot's id alone (the slot sets the end and the role).
        ['startDuty for a watch', s => s.startDuty({ watchId: 'w-1', capability: 'Medical' }), 'duty:start', { watchId: 'w-1' }],
        ['topUpDuty', s => s.topUpDuty(), 'duty:top_up', {}],
        ['endDuty', s => s.endDuty(), 'duty:end', {}],
        ['clearDuty', s => s.clearDuty(7), 'admin:clear_duty', { targetUserId: 7 }],
        // The desk names the member and the capability; 'Just on' sends none.
        ['bringOnDuty', s => s.bringOnDuty(7, 'Medical'), 'duty:bring_on', { targetUserId: 7, capability: 'Medical' }],
        ['setCrewShip', s => s.setCrewShip(3), 'duty:set_hull', { userShipId: 3 }],
        ['setCrewShip taking it off', s => s.setCrewShip(null), 'duty:set_hull', { userShipId: null }],
        ['setCrewSeat', s => s.setCrewSeat('pilot'), 'duty:set_seat', { seat: 'pilot' }],
        ['bringOnDuty just on', s => s.bringOnDuty(7, null), 'duty:bring_on', { targetUserId: 7 }],
    ];

    it.each(CASES)('%s', async (_name, run, action, payload) => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'availability' });
        api.subsets.duty = { mode: 'availability', onDutyCount: 1, shifts: [shift(5)] };
        const bootsBefore = api.boots;

        await act(async () => { await run(h.session); });

        expect(api.rpc).toEqual([{ action, payload }]);
        expect(api.fetched).toEqual(['duty']);            // exactly the board
        expect(api.boots).toBe(bootsBefore);               // NOT refreshUser()
        expect(ui.toggling).toEqual([true, false]);        // held for the round trip
        expect(screen.getByTestId('shifts').textContent).toBe('5'); // and the result landed
    });

    it('the member never names themself — the actor id is dispatcher-forced, so the payload carries none', async () => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'availability' });
        await act(async () => { await h.session.startDuty({ capability: 'Medical' }); });
        expect(api.rpc[0]?.payload).not.toHaveProperty('userId');
        expect(api.rpc[0]?.payload).not.toHaveProperty('targetUserId');
    });

    it('releases the in-flight flag and fetches nothing when the action is refused', async () => {
        // A refused start (mode off, an unknown capability, a Client at the namespace)
        // must not leave the header's control disabled for the rest of the session,
        // and must not paint a board the server never confirmed.
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'availability' });
        api.failing.add('duty:start');

        await expect(act(async () => { await h.session.startDuty({ capability: 'Nope' }); })).rejects.toThrow(/refused/);

        expect(ui.toggling).toEqual([true, false]);
        expect(api.fetched).toEqual([]);
    });

    it('toggleDutyStatus is gone from the session surface — one read-then-flip served both halves of', async () => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'availability' });
        expect('toggleDutyStatus' in h.session).toBe(false);
        expect(h.session.startDuty).toBeTypeOf('function');
        expect(h.session.topUpDuty).toBeTypeOf('function');
        expect(h.session.endDuty).toBeTypeOf('function');
        expect(h.session.clearDuty).toBeTypeOf('function');
    });
});

// =============================================================================
// A duty act resolves at its ANSWER, with that answer and the board read already begun; the in-flight flag holds the act alone.
// A watch's claim and drop resolve at theirs.
// =============================================================================
describe('a duty act resolves at its answer; the board follows', () => {
    it('the flag is released and the method resolves while the board read is out; `board` is that read', async () => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'availability' });
        let answerBoard: (v: unknown) => void = () => undefined;
        api.subsets.duty = new Promise((r) => { answerBoard = r; });
        let taken: { answer: unknown; board: Promise<void> } | null = null;
        await act(async () => { taken = await h.session.startDuty({}); });
        expect(taken).not.toBeNull();
        expect(ui.toggling).toEqual([true, false]);
        expect(api.fetched).toEqual(['duty']);
        expect(screen.getByTestId('shifts').textContent).toBe('');
        const reads = h.members.dutyReads;
        await act(async () => { answerBoard({ mode: 'availability', onDutyCount: 1, shifts: [shift(5)] }); await taken!.board; });
        expect(screen.getByTestId('shifts').textContent).toBe('5');
        expect(h.members.dutyReads).toBe(reads + 1);
    });

    it('an act\'s answer counts the boards that had landed at it, one landed and not drawn yet among them; its own is the next', async () => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'availability' });
        const before = h.members.dutyReads;
        let older: (v: unknown) => void = () => undefined;
        api.subsets.duty = new Promise((r) => { older = r; });
        const refresh = h.members.refreshDuty;
        let first: Promise<void> = Promise.resolve();
        await act(async () => { first = refresh(); });
        let taken: { reads: number; board: Promise<void> } | null = null;
        let drawn = -1;
        await act(async () => {
            older({ mode: 'availability', onDutyCount: 0, shifts: [] });
            await first;
            api.subsets.duty = { mode: 'availability', onDutyCount: 1, shifts: [shift(5)] };
            const t = await h.session.startDuty({});
            drawn = h.members.dutyReads;
            taken = t;
        });
        // Not a tautology: the header had not drawn the older board when the answer came.
        expect(drawn).toBe(before);
        expect(taken!.reads).toBe(before + 1);
        await act(async () => { await taken!.board; });
        expect(h.members.dutyReads).toBe(before + 2);
    });

    it('a boot bundle\'s nested board is drawn and is not a reading of the subset: `dutyReads` does not move', async () => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'availability' });
        const reads = h.members.dutyReads;
        await act(async () => { h.core.applyStateData({ duty: { mode: 'availability', onDutyCount: 1, shifts: [shift(5)] } }); });
        expect(screen.getByTestId('shifts').textContent).toBe('5');
        expect(h.members.dutyReads).toBe(reads);
        expect(h.members.dutyReadsNow()).toBe(reads);
        await act(async () => { h.core.applyStateData({ mode: 'availability', onDutyCount: 0, shifts: [] }); });
        expect(h.members.dutyReads).toBe(reads + 1);
    });

    it('a board that could not be read is not a reading: `dutyReads` does not move', async () => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'availability' });
        const reads = h.members.dutyReads;
        api.subsets.duty = { mode: 'availability', onDutyCount: 0, shifts: [], unknown: true };
        await act(async () => { await (await h.session.endDuty()).board; });
        expect(h.members.dutyUnknown).toBe(true);
        expect(h.members.dutyReads).toBe(reads);
    });

    it('claim and drop resolve at their answers, with the cover and the board read behind them', async () => {
        await boot({ currentUser: user(5), users: [user(5)], onDutyCount: 0, dutyMode: 'watches' });
        api.subsets.duty = new Promise(() => undefined);
        await act(async () => { await h.members.claimWatch('w-1'); });
        await act(async () => { await h.members.dropWatch('w-1'); });
        expect(api.rpc.map((r) => r.action)).toEqual(['duty:claim_watch', 'duty:drop_watch']);
        expect(api.fetched).toContain('duty');
    });
});
