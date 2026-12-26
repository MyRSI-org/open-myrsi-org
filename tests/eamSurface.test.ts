// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    EamEngine, type EamEngineDeps, eamClock, eamHeadLineOf, eamLeadLineOf, eamRingKeyOf, eamShouldRing,
    eamStandDownWordsOf, eamUpdateOf, eamUpdatedAtOf, eamUpdatedWords, pickLiveEam, pickLiveEams,
} from '../contexts/EamContext';
import { EAM_LIVE_MS, EAM_STOOD_DOWN_SHOW_MS, EAM_TONE_FRESH_MS } from '../lib/eam';
import type { EamToneHandle } from '../lib/eamTone';
import type { EamLine, LiveEam } from '../types';

// =============================================================================
// What a member's screen shows for a live emergency message (contexts/EamContext.tsx over
// lib/eam.ts eamSurfaceFor). Driven through the engine the provider renders, with the boot seed
// as its only input, so a rule is pinned where the screen takes it from.
//   - a message nobody has acknowledged is the TAKEOVER (the newest first); the sender's own is a
//     band; an acknowledged one is a band;
//   - a merge (a second send inside ten minutes) never re-opens a takeover.
//   - a stand-down re-opens it for whoever had acknowledged, the sender included.
//   - the server's `live: false`, and the clock running past the live window (3 h after the last
//     line, 15 min after a stand-down), take a thread off the screen — and the clock is RE-CHECKED
//     at the boundary, so a tab left open never shows a dead message;
//   - the ring rules, the words the surfaces read, the 24-hour clock, and the shape check.
// =============================================================================

const A = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const T0 = Date.parse('2026-10-02T20:14:02.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
let seq = 0;
const lineId = () => `aaaaaaaa-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

function line(over: Partial<EamLine> = {}): EamLine {
    return {
        id: lineId(), kind: 'send', rev: 1, body: 'Break off and RTB. All wings to Port Olisar.', templateKey: 'rtb',
        sender: { id: 2, name: 'Kael Drexler' }, at: iso(T0), ...over,
    };
}

function thread(over: Partial<LiveEam> = {}, lines?: EamLine[]): LiveEam {
    const ls = lines ?? [line()];
    return {
        id: A, rev: 1, sentAt: iso(T0), updatedAt: iso(T0), live: true, lines: ls, stoodDown: null,
        you: { ackedRev: null, sender: false }, acks: { count: 3, of: 41 }, ...over,
    };
}

const fakeTone = (): EamToneHandle => ({ state: () => 'playing', source: () => 'synth', stop: () => undefined, onChange: () => () => undefined });

function engineWith(list: LiveEam[]): EamEngine {
    const deps: EamEngineDeps = {
        readList: vi.fn(async () => ({ liveEams: list })),
        readOne: vi.fn(async () => ({})),
        rpc: vi.fn(async () => ({})),
        startTone: vi.fn(fakeTone),
        now: () => Date.now(),
    };
    const engine = new EamEngine(deps);
    engine.seed({ liveEams: list });
    engine.attach(7);
    return engine;
}

beforeEach(() => {
    vi.useFakeTimers({ now: T0 + 5_000 });
    // No tab channel here (tests/eamContext.test.tsx drives the tabs).
    vi.stubGlobal('BroadcastChannel', undefined);
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('takeover, band or nothing', () => {
    it('a message nobody has acknowledged is the takeover; the sender\'s own is a band', () => {
        const e = engineWith([thread()]);
        expect(e.getSnapshot().takeover?.id).toBe(A);
        expect(e.getSnapshot().live.map((x) => x.id)).toEqual([A]);
        e.detach();

        const own = engineWith([thread({ you: { ackedRev: 1, sender: true } })]);
        expect(own.getSnapshot().takeover).toBeNull();
        expect(own.getSnapshot().live.map((x) => x.id)).toEqual([A]);
        own.detach();
    });

    it('acknowledged is a band, and a merge (an update line) never re-opens the takeover', () => {
        const merged = thread(
            { rev: 2, updatedAt: iso(T0 + 120_000), you: { ackedRev: 1, sender: false } },
            [line({ kind: 'update', rev: 2, body: 'Regroup on me at Port Olisar.', templateKey: 'regroup', at: iso(T0 + 120_000) }), line()],
        );
        const e = engineWith([merged]);
        expect(e.getSnapshot().takeover).toBeNull();
        expect(e.getSnapshot().live).toHaveLength(1);
        e.detach();
    });

    it('a stand-down re-opens the takeover for a member who had acknowledged — and for the sender when someone else stood it down', () => {
        const stood = (you: LiveEam['you']) => thread(
            { rev: 2, updatedAt: iso(T0 + 300_000), stoodDown: { at: iso(T0 + 300_000), by: { id: 9, name: 'Tess Aldren' }, rev: 2 }, you },
            [line({ kind: 'stand_down', rev: 2, body: 'Stand down.', templateKey: 'stand_down', sender: { id: 9, name: 'Tess Aldren' }, at: iso(T0 + 300_000) }), line()],
        );
        for (const you of [{ ackedRev: 1, sender: false }, { ackedRev: 1, sender: true }, { ackedRev: null, sender: false }]) {
            const e = engineWith([stood(you)]);
            expect(e.getSnapshot().takeover?.id, JSON.stringify(you)).toBe(A);
            e.detach();
        }
        // The one who stood it down acknowledged the stand-down itself: a band.
        const actor = engineWith([stood({ ackedRev: 2, sender: false })]);
        expect(actor.getSnapshot().takeover).toBeNull();
        actor.detach();
    });

    it('newest first, and the takeover is the newest message that asks for one', () => {
        const older = thread({ id: B, sentAt: iso(T0 - 1_200_000), updatedAt: iso(T0 - 1_200_000) }, [line({ at: iso(T0 - 1_200_000) })]);
        const newer = thread();
        const e = engineWith([older, newer]);
        expect(e.getSnapshot().live.map((x) => x.id)).toEqual([A, B]);
        expect(e.getSnapshot().takeover?.id).toBe(A);
        e.detach();
    });

    it("the server's `live: false` is nothing on the screen", () => {
        const e = engineWith([thread({ live: false })]);
        expect(e.getSnapshot().live).toEqual([]);
        expect(e.getSnapshot().takeover).toBeNull();
        e.detach();
    });

    it('the clock takes a thread off the screen at the end of its live window — re-checked at the boundary, not on the next read', async () => {
        const e = engineWith([thread({ you: { ackedRev: 1, sender: false } })]);
        expect(e.getSnapshot().live).toHaveLength(1);
        // 3 h after the last line, measured from now.
        await vi.advanceTimersByTimeAsync(EAM_LIVE_MS - 5_000 - 1_000);
        expect(e.getSnapshot().live).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(e.getSnapshot().live).toEqual([]);
        e.detach();
    });

    it('a stood-down thread stays fifteen minutes after the stand-down, then goes', async () => {
        const e = engineWith([thread(
            { rev: 2, updatedAt: iso(T0), stoodDown: { at: iso(T0), by: { id: 9, name: 'Tess Aldren' }, rev: 2 }, you: { ackedRev: 2, sender: false } },
        )]);
        expect(e.getSnapshot().live).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(EAM_STOOD_DOWN_SHOW_MS - 5_000 + 100);
        expect(e.getSnapshot().live).toEqual([]);
        e.detach();
    });

    it('a detached engine (a Client never attaches) shows nothing, whatever was seeded', () => {
        const deps: EamEngineDeps = {
            readList: vi.fn(), readOne: vi.fn(), rpc: vi.fn(), startTone: vi.fn(fakeTone), now: () => Date.now(),
        };
        const e = new EamEngine(deps);
        e.seed({ liveEams: [thread()] });
        expect(e.getSnapshot().active).toBe(false);
        expect(e.getSnapshot().live).toEqual([]);
        expect(e.getSnapshot().takeover).toBeNull();
        expect(deps.rpc).not.toHaveBeenCalled();
        expect(deps.readList).not.toHaveBeenCalled();
        expect(deps.startTone).not.toHaveBeenCalled();
    });
});

describe('when the takeover rings', () => {
    it('a new message the member has not acknowledged, first seen within ten minutes', () => {
        expect(eamShouldRing(thread(), T0 + 1_000)).toBe(true);
        expect(eamShouldRing(thread(), T0 + EAM_TONE_FRESH_MS)).toBe(true);
        expect(eamShouldRing(thread(), T0 + EAM_TONE_FRESH_MS + 1)).toBe(false);
    });

    it('never their own, never one they acknowledged', () => {
        expect(eamShouldRing(thread({ you: { ackedRev: null, sender: true } }), T0)).toBe(false);
        expect(eamShouldRing(thread({ you: { ackedRev: 1, sender: false } }), T0)).toBe(false);
    });

    it('a stand-down rings for whoever had acknowledged an earlier revision, and not for someone still on the original', () => {
        const stood = (ackedRev: number | null) => thread({ rev: 3, stoodDown: { at: iso(T0 + 60_000), by: { id: 9, name: 'Tess' }, rev: 3 }, you: { ackedRev, sender: false } });
        expect(eamShouldRing(stood(1), T0 + 61_000)).toBe(true);
        expect(eamShouldRing(stood(2), T0 + 61_000)).toBe(true);
        expect(eamShouldRing(stood(3), T0 + 61_000)).toBe(false);
        expect(eamShouldRing(stood(null), T0 + 61_000)).toBe(false);
        // Fresh is measured from the stand-down, not the original send.
        expect(eamShouldRing(stood(1), T0 + 60_000 + EAM_TONE_FRESH_MS + 1)).toBe(false);
    });

    it('the ring is keyed by the line that rang: a merge keeps it (no second ring), a stand-down is a new one', () => {
        const sent = thread();
        const merged = thread({ rev: 2 });
        const stood = thread({ rev: 3, stoodDown: { at: iso(T0), by: { id: 9, name: 'Tess' }, rev: 3 } });
        expect(eamRingKeyOf(merged)).toBe(eamRingKeyOf(sent));
        expect(eamRingKeyOf(stood)).not.toBe(eamRingKeyOf(sent));
        expect(eamRingKeyOf(stood)).toBe(`${A}:3`);
    });
});

describe('the words the surfaces read', () => {
    const send = line({ id: lineId(), at: iso(T0) });
    const update = line({ kind: 'update', rev: 2, body: 'Regroup on me at the Idris.', at: iso(T0 + 120_000) });
    const standDown = (body: string) => line({ kind: 'stand_down', rev: 3, body, templateKey: 'stand_down', at: iso(T0 + 300_000) });

    it('the head is the first send (the thread\'s identity); the lead is the newest words that are not the stand-down', () => {
        const t = thread({ rev: 3, stoodDown: { at: iso(T0 + 300_000), by: { id: 9, name: 'Tess' }, rev: 3 } }, [standDown('Stand down.'), update, send]);
        expect(eamHeadLineOf(t)).toBe(send);
        expect(eamLeadLineOf(t)).toBe(update);
    });

    it('"Updated" only for an update that is the lead, and never on a stood-down thread', () => {
        expect(eamUpdatedAtOf(thread({ rev: 2 }, [update, send]))).toBe(update.at);
        expect(eamUpdatedAtOf(thread({}, [send]))).toBeNull();
        expect(eamUpdatedAtOf(thread({ rev: 3, stoodDown: { at: iso(T0), by: { id: 9, name: 'Tess' }, rev: 3 } }, [standDown('Stand down.'), update, send]))).toBeNull();
    });

    it('the Updated line names an update\'s writer when it is not the first sender — stood down or not', () => {
        const ada = { id: 5, name: 'Ada Quinn' };
        const hers = line({ kind: 'update', rev: 2, body: 'Abort the operation.', sender: ada, at: iso(T0 + 120_000) });
        const stood = { rev: 3, stoodDown: { at: iso(T0 + 300_000), by: { id: 9, name: 'Tess' }, rev: 3 } };
        // The first sender's own update: when, no name; gone once stood down (the stand-down line says the rest).
        expect(eamUpdateOf(thread({ rev: 2 }, [update, send]))).toEqual({ at: update.at, by: null });
        expect(eamUpdateOf(thread(stood, [standDown('Stand down.'), update, send]))).toBeNull();
        // Another holder's: named, and still named on a stood-down thread whose words are hers.
        expect(eamUpdateOf(thread({ rev: 2 }, [hers, send]))).toEqual({ at: hers.at, by: ada });
        expect(eamUpdateOf(thread(stood, [standDown('Stand down.'), hers, send]))).toEqual({ at: hers.at, by: ada });
        expect(eamUpdateOf(thread({}, [send]))).toBeNull();
        expect(eamUpdatedWords({ at: hers.at, by: ada }, 'UTC')).toBe('Updated by Ada Quinn at 20:16');
        expect(eamUpdatedWords({ at: hers.at, by: null }, 'UTC')).toBe('Updated 20:16');
    });

    it('the stand-down\'s own words only when it said more than the template', () => {
        const sd = (body: string) => thread({ rev: 2, stoodDown: { at: iso(T0), by: { id: 9, name: 'Tess' }, rev: 2 } }, [standDown(body), send]);
        expect(eamStandDownWordsOf(sd('Stand down.'))).toBeNull();
        expect(eamStandDownWordsOf(sd('Stand down. False alarm, they are friendlies.'))).toBe('False alarm, they are friendlies.');
        expect(eamStandDownWordsOf(sd('All clear, return to the op.'))).toBe('All clear, return to the op.');
        expect(eamStandDownWordsOf(thread())).toBeNull();
    });

    it('times are said on the 24-hour clock, in the viewer\'s zone, with seconds where the draws them', () => {
        expect(eamClock(iso(T0), 'UTC')).toBe('20:14');
        expect(eamClock(iso(T0), 'UTC', true)).toBe('20:14:02');
        expect(eamClock(iso(T0), 'America/New_York')).toBe('16:14');
        expect(eamClock(iso(T0), 'Not/A_Zone')).toMatch(/^\d{2}:\d{2}$/);
        expect(eamClock('garbage', 'UTC')).toBe('·');
        expect(eamClock(null, 'UTC')).toBe('·');
    });
});

describe('the shape check on what the server answers', () => {
    it('a well-formed thread passes, with its id lower-cased', () => {
        const raw = { ...thread(), id: A.toUpperCase() };
        expect(pickLiveEam(raw)?.id).toBe(A);
    });

    it('a thread without its essentials is refused rather than half-drawn', () => {
        const base = thread() as unknown as Record<string, unknown>;
        for (const broken of [
            { ...base, id: 'not-a-uuid' },
            { ...base, rev: 0 },
            { ...base, sentAt: 'yesterday' },
            { ...base, live: 'yes' },
            { ...base, you: { ackedRev: 0, sender: false } },
            { ...base, you: { sender: 'no' } },
            { ...base, lines: [] },
            { ...base, stoodDown: { at: iso(T0), rev: 'two' } },
        ]) {
            expect(pickLiveEam(broken), JSON.stringify(broken).slice(0, 80)).toBeNull();
        }
    });

    it('a malformed line is dropped, a missing name reads as the spine\'s "A former member", a bad count is "could not count"', () => {
        const t = pickLiveEam({
            ...thread(),
            lines: [{ id: lineId(), kind: 'nonsense', rev: 1, body: 'x', at: iso(T0) }, { ...line(), sender: { id: null } }],
            acks: { count: -1, of: 4 },
        });
        expect(t?.lines).toHaveLength(1);
        expect(t?.lines[0].sender).toEqual({ id: null, name: 'A former member' });
        expect(t?.acks).toBeNull();
    });

    it('the list answer is the list or a FAILURE — never "nothing live" for something that is not a list', () => {
        expect(pickLiveEams({ liveEams: [thread(), { junk: true }] })?.map((x) => x.id)).toEqual([A]);
        expect(pickLiveEams({ liveEams: [] })).toEqual([]);
        for (const bad of [null, undefined, 'x', {}, { liveEams: 'none' }]) expect(pickLiveEams(bad)).toBeNull();
    });
});

// A joint operation's thread read as its allied guest keeps that mark through the shape check, and only `true` is one.
describe("an allied guest's thread", () => {
    it('keeps `guest: true`; anything else is no mark', () => {
        expect(pickLiveEam({ ...thread(), guest: true })?.guest).toBe(true);
        for (const notOne of ['yes', 1, false, null]) expect('guest' in (pickLiveEam({ ...thread(), guest: notOne }) ?? {})).toBe(false);
        expect('guest' in (pickLiveEam(thread()) ?? {})).toBe(false);
    });
});
