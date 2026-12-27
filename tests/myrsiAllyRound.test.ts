// When this server calls myrsi.org about its alliances, and when it does not (lib/myrsiAlly/round.ts, desk.ts, leave.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const w = vi.hoisted(() => ({
    on: true, connection: null as null | Record<string, unknown>, address: 'https://ops.example.org' as string | null, tables: true, state: {} as Record<string, unknown>, live: [] as Array<Record<string, unknown>>, marks: [] as Array<{ kind: string }>,
    module: true as boolean | null, phase: 'open', pair: {} as unknown, calls: [] as boolean[], did: [] as string[], held: null as string | null,
}));
vi.mock('../lib/myrsiLink/wire', () => ({ linkIsOn: () => w.on, ownAddress: () => w.address }));
vi.mock('../lib/myrsiLink/store', () => ({ readConnection: async () => w.connection, readPair: async () => w.pair }));
vi.mock('../lib/myrsiLink/run', () => ({ alone: async (work: () => Promise<unknown>, lease: string) => { w.held = lease; return work(); } }));
vi.mock('../lib/db/common', () => ({ moduleSwitchOf: async () => w.module }));
vi.mock('../lib/db/platform', () => ({ getPlatformSettings: async () => ({}) }));
vi.mock('../lib/maintenanceWindow', () => ({ maintenancePhase: () => w.phase }));
vi.mock('../lib/link/store', () => ({ operationsChanged: () => {} }));
vi.mock('../lib/myrsiAlly/notices', () => ({ tellEnded: async (ids: string[]) => { w.did.push(`told ${ids.length}`); } }));
vi.mock('../lib/myrsiAlly/exchange', () => ({ callMyrsi: async (_p: unknown, onlyEnds: boolean) => { w.calls.push(onlyEnds); return { said: 'ok', next: 3_600_000, moved: false }; } }));
vi.mock('../lib/myrsiAlly/intel', () => ({ listIsCut: () => false }));
vi.mock('../lib/myrsiAlly/messages', () => ({ unreadOf: async () => new Map() }));
vi.mock('../lib/myrsiAlly/pairs', () => ({ OFF_WORDS: 'off', REPLACES_WORDS: 'replaces', linksFrom: () => ({}), wordsFrom: String }));
vi.mock('../lib/myrsiAlly/memberGone', () => ({ mendMinute: async () => { w.did.push('mend'); } }));
vi.mock('../lib/myrsiAlly/wire', () => ({ look: async () => null }));
vi.mock('../lib/myrsiAlly/store', () => ({
    ORG: 'org', UPDATE_WORDS: 'update', LIVE_MAX: 100, supabase: {}, handleSupabaseError: () => {}, partnersChanged: () => {}, log: { error: () => {} }, refuse: (words: string) => new Error(words),
    hasAllyTables: async () => w.tables, readAllyState: async () => w.state, liveAllies: async () => w.live, waitingMarks: async () => w.marks, resumable: async () => ['a', 'b'],
    patchState: async (p: object) => { w.did.push(`patch ${JSON.stringify(p)}`); }, leaveAllies: async () => { w.did.push('leave'); return w.live.length; }, newKeyForAllies: async () => { w.did.push('new key'); },
}));
import { allyDesk, findOrgs, resumeAll, switchAllies } from '../lib/myrsiAlly/desk';
import { connectedAgain, endAllies } from '../lib/myrsiAlly/leave';
import { allyRound, dueNow } from '../lib/myrsiAlly/round';
import { onSoon } from '../lib/myrsiAlly/soon';

beforeEach(() => {
    Object.assign(w, {
        on: true, connection: { address: 'https://ops.example.org', stopped: false, owed: null }, address: 'https://ops.example.org', tables: true, state: { switched_on: true, takes_requests: true, paused: null, next_at: null, failures: 0, last_ok_at: null },
        live: [{ id: 'a', status: 'Active', held_why: null }], marks: [], module: true, phase: 'open', pair: {}, calls: [], did: [], held: null,
    });
});

describe('a call is due', () => {
    it('once a minute at most asks, under a lease of its own', async () => {
        await allyRound(false);
        expect([w.calls, w.held]).toEqual([[false], 'myrsi-link:ally']);
    });
    it('not before the moment that was agreed, unless somebody pressed something', async () => {
        w.state.next_at = new Date(Date.now() + 60_000).toISOString();
        expect(await dueNow(false)).toBeNull();
        expect(await dueNow(true)).not.toBeNull();
    });
    it.each([
        ['MYRSI_LINK is off', () => { w.on = false; }], ['this server is not connected', () => { w.connection = null; }], ['its connection stopped', () => { w.connection!.stopped = true; }], ['it is leaving', () => { w.connection!.owed = 'leave'; }],
        ['it stands at another address: a copy', () => { w.address = 'https://copy.example.org'; }], ['it has no address', () => { w.address = null; }], ['its database lacks the update', () => { w.tables = false; }],
        ['nobody can tell whether the module is on', () => { w.module = null; }], ['the key cannot be read', () => { w.pair = 'unreadable'; }], ['the key is another', () => { w.pair = 'gone'; }],
    ])('never while %s, whoever presses what', async (_what, change) => {
        change();
        expect([await dueNow(false), await dueNow(true)]).toEqual([null, null]);
        await allyRound(true);
        expect(w.calls).toEqual([]);
    });
    it.each([['the module is off', () => { w.module = false; }], ['the site is closed', () => { w.phase = 'closed'; }]])('while %s only for an end that waits', async (_what, change) => {
        change();
        w.marks = [{ kind: 'share' }, { kind: 'ask' }];
        expect(await dueNow(true)).toBeNull();
        w.marks = [{ kind: 'share' }, { kind: 'end' }];
        expect(await dueNow(false)).toMatchObject({ onlyEnds: true });
    });
    it('not with alliances switched off and nothing of them left', async () => {
        Object.assign(w, { live: [], state: { ...w.state, switched_on: false } });
        expect(await dueNow(false)).toBeNull();
        w.marks = [{ kind: 'end' }];
        expect(await dueNow(false)).not.toBeNull();
    });
});

describe('the switches', () => {
    it('go off only with nothing live, and say how much is', async () => {
        await expect(switchAllies('allies', false)).rejects.toThrow('End the alliance on myrsi.org first.');
        w.live = [{ id: 'a' }, { id: 'b' }];
        await expect(switchAllies('allies', false)).rejects.toThrow('End the 2 alliances on myrsi.org first.');
        expect(await switchAllies('requests', false)).toBe(true);
        w.live = [];
        expect(await switchAllies('allies', false)).toBe(true);
        expect(w.did).toEqual(['patch {"takes_requests":false}', 'patch {"switched_on":false}']);
    });
    it('do nothing without the update, or while myrsi.org asks which server this is', async () => {
        w.state.paused = 'replaces';
        await expect(switchAllies('requests', false)).rejects.toThrow('replaces');
        w.tables = false;
        await expect(switchAllies('requests', false)).rejects.toThrow('update');
        expect(w.did).toEqual([]);
    });
    it('the page is told what stands in the way', async () => {
        expect((await allyDesk()).state).toBe('on');
        w.state.switched_on = false; expect((await allyDesk()).state).toBe('off');
        w.connection = null; expect((await allyDesk()).state).toBe('link');
        w.tables = false; expect((await allyDesk()).state).toBe('link');
        w.connection = { address: w.address, stopped: false, owed: null }; expect((await allyDesk()).state).toBe('update');
    });
    it('nobody searches from a server that is not connected, is a copy or has them switched off', async () => {
        w.state.switched_on = false; await expect(findOrgs('x', null)).rejects.toThrow('off');
        w.address = 'https://copy.example.org'; await expect(findOrgs('x', null)).rejects.toThrow('not connected');
        w.tables = false; await expect(findOrgs('x', null)).rejects.toThrow('update');
    });
    it('resume all resumes each', async () => { const seen: string[] = []; expect(await resumeAll(async (id) => { seen.push(id); })).toBe(2); expect(seen).toEqual(['a', 'b']); });
});

describe('the connection', () => {
    it('ends: every alliance ends with it, and whoever is owed something is told', async () => { await endAllies(); expect(w.did).toEqual(['leave', 'told 1']); });
    it('comes back with another key: all are held; with the same one they go on', async () => {
        await connectedAgain(true); await connectedAgain(false);
        expect(w.did).toEqual(['new key', 'patch {"paused":null,"next_at":null,"failures":0}']);
    });
    it('calls about alliances only for a server that takes part, or still has something there', async () => {
        const soon: number[] = [];
        onSoon((ms) => { soon.push(ms); });
        w.live = []; w.state.switched_on = false;
        await connectedAgain(false); await connectedAgain(true);
        expect(soon).toEqual([]);
        w.marks = [{ kind: 'end' }]; await connectedAgain(false);
        w.marks = []; w.state.switched_on = true; await connectedAgain(true);
        w.state.switched_on = false; w.live = [{ id: 'a', status: 'Active', held_why: null }]; await connectedAgain(false);
        expect(soon).toEqual([0, 0, 0]);
        onSoon(null);
    });
    it('without the update there is nothing to end', async () => { w.tables = false; await endAllies(); await connectedAgain(true); expect(w.did).toEqual([]); });
});
