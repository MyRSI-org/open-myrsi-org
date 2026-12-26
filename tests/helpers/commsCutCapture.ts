// The suite's cut-signal catcher. tests/setup.ts installs it, for every test file, as the mock of
// lib/db/commsCutSignal.ts: a writer runs for real, and the signal it would send lands here instead of behind it. Without
// this every test of a writer would start an un-awaited LiveKit pass that outlives the test and spends its queued mocks.
// tests/commsCutSites.test.ts reads it; a suite asserting the door itself unmocks it (tests/commsCutOff.test.ts). The
// state lives on globalThis, as tests/helpers/realtimeCapture.ts's does, so a suite that resets its module registry still
// lands its signals in the record it reads.

export type CapturedCutSignal =
    | { kind: 'cut'; org: string; ids: number[]; reason: string }
    | { kind: 'room'; org: string; room: string; reason: string }
    | { kind: 'org'; org: string; reason: string }
    | { kind: 'session'; org: string; ids: number[] }
    | { kind: 'every'; at: string | null };

const STATE_KEY = Symbol.for('myrsi.tests.commsCutCapture');

function captureState(): { signals: CapturedCutSignal[] } {
    const g = globalThis as unknown as Record<symbol, { signals: CapturedCutSignal[] } | undefined>;
    let state = g[STATE_KEY];
    if (!state) {
        state = { signals: [] };
        g[STATE_KEY] = state;
    }
    return state;
}

/** The mock of lib/db/commsCutSignal.ts: its three functions, recording. As the real ones: no org or nobody named is no signal. */
export const commsCutSignalMock = {
    signalCutOff: (org: string | null | undefined, ids: number | readonly number[], reason: string): void => {
        // As the real door: a whole-number string is that member (a raw-id writer's write matched them), anything else nobody.
        const asId = (v: unknown): number => (typeof v === 'string' && /^[1-9]\d{0,15}$/.test(v) ? Number(v) : typeof v === 'number' ? v : NaN);
        const list = (Array.isArray(ids) ? [...ids] : [ids]).map(asId).filter((id) => Number.isSafeInteger(id) && id > 0);
        if (org && list.length > 0) captureState().signals.push({ kind: 'cut', org, ids: [...new Set(list)], reason });
    },
    signalRoomCheck: (org: string | null | undefined, room: string, reason: string): void => {
        if (org && room) captureState().signals.push({ kind: 'room', org, room, reason });
    },
    signalOrgCheck: (org: string | null | undefined, reason: string): void => {
        if (org) captureState().signals.push({ kind: 'org', org, reason });
    },
    signalSessionEnded: (org: string | null | undefined, ids: number | readonly number[]): void => {
        const list = (Array.isArray(ids) ? [...ids] : [ids]).filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0);
        if (org && list.length > 0) captureState().signals.push({ kind: 'session', org, ids: [...new Set(list)] });
    },
    signalEverySessionEnded: (endedAt?: string): void => {
        captureState().signals.push({ kind: 'every', at: endedAt ?? null });
    },
    endEverySessionVoice: async (): Promise<{ carrierOrgs: string[]; leaseOrgs: string[]; removed: number; spared: number; complete: boolean }> =>
        ({ carrierOrgs: [], leaseOrgs: [], removed: 0, spared: 0, complete: true }),
};

/** Every cut signal sent in this test so far, in order. */
export function capturedCutSignals(): readonly CapturedCutSignal[] {
    return captureState().signals;
}

/** Emptied before every test by tests/setup.ts. */
export function resetCutCapture(): void {
    captureState().signals = [];
}
