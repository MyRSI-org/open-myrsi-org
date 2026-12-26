// The suite's one signal catcher. tests/setup.ts installs it, for every test file, as the mock of
// lib/db/realtimePublish.ts, the only transport for an org signal (to the live relay's hub): broadcastToOrg runs for real
// (the topic, the staff/base split, the intel shaping, the fail-closed org check) and the signal it would publish lands
// here instead of the hub.
//
// Each signal is kept in the shape the suites read, { channel, event, payload } (the transport's own behaviour is
// tests/realtimePrivateChannels.test.ts, which unmocks this). The sink holds what the transport would refuse too (a fixture org id such as 'org-1' makes 'db-changes-org-1'):
// the uuid check lives in the transport alone.
//
// A suite that keeps its own record of what was sent routes the signals into it with routeRealtimeSignals(fn), in the
// shape its assertions already read. One route per file: the last call wins, so a fixture built per test replaces the
// one before it. capturedRealtimeSignals() is the sink itself, emptied before every test by tests/setup.ts.
//
// The state lives on globalThis, not in this module, so a suite that resets its module registry (vi.resetModules) and
// imports the server again still lands its signals in the record it reads.

export interface CapturedRealtimeSignal {
    channel: string;
    event: string;
    payload: Record<string, unknown>;
}

type Route = (signal: CapturedRealtimeSignal) => void;

interface CaptureState {
    signals: CapturedRealtimeSignal[];
    route: Route | null;
}

const STATE_KEY = Symbol.for('myrsi.tests.realtimeCapture');

function captureState(): CaptureState {
    const g = globalThis as unknown as Record<symbol, CaptureState | undefined>;
    let state = g[STATE_KEY];
    if (!state) {
        state = { signals: [], route: null };
        g[STATE_KEY] = state;
    }
    return state;
}

/** The mock of lib/db/realtimePublish.ts publishOrgSignal: records the signal, routes it, never reaches the network. */
export function captureOrgSignal(topic: string, event: string, payload: Record<string, unknown> = {}): Promise<void> {
    const state = captureState();
    const signal: CapturedRealtimeSignal = { channel: topic, event, payload };
    state.signals.push(signal);
    state.route?.(signal);
    return Promise.resolve();
}

/** A captured signal in the shape the suites' records have always held: { channel, event, payload }. */
export function asSent(signal: CapturedRealtimeSignal): { channel: string; event: string; payload: Record<string, unknown> } {
    return { channel: signal.channel, event: signal.event, payload: signal.payload };
}

/** Every org signal published in this test so far, in order. */
export function capturedRealtimeSignals(): readonly CapturedRealtimeSignal[] {
    return captureState().signals;
}

/** Route each captured signal to a suite's own record as well (one route per file; the last call wins). */
export function routeRealtimeSignals(route: Route | null): void {
    captureState().route = route;
}

/** Empty the sink (tests/setup.ts, before every test). The route stays: a suite registers it once. */
export function resetRealtimeCapture(): void {
    captureState().signals.length = 0;
}
