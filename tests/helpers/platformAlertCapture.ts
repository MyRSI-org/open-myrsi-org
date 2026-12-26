// The suite's catcher for the platform's Discord alerts. tests/setup.ts installs it, for every test file, as the mock of
// lib/platformAlertBus.ts: a writer runs for real and the alert it emits is recorded here, never handed to a sink, so no suite
// reaches Discord (and server.ts's boot registration, run by a suite that loads the real server, sets nothing). A suite about
// the bus or the sink itself unmocks it.
//
// The state lives on globalThis, so a suite that resets its module registry still reads the record it writes to. Emptied
// before every test by tests/setup.ts.
import type { PlatformAlert } from '../../lib/platformAlertBus';

const STATE_KEY = Symbol.for('myrsi.tests.platformAlertCapture');

function captured(): PlatformAlert[] {
    const g = globalThis as unknown as Record<symbol, PlatformAlert[] | undefined>;
    let list = g[STATE_KEY];
    if (!list) {
        list = [];
        g[STATE_KEY] = list;
    }
    return list;
}

/** Every alert emitted in this test so far, in order. */
export function capturedPlatformAlerts(): readonly PlatformAlert[] {
    return captured();
}

export function resetPlatformAlertCapture(): void {
    captured().length = 0;
}

/** The mock of lib/platformAlertBus.ts over the real module: the real kinds, an emit that records, a sink that is never set. */
export function platformAlertBusMock(actual: Record<string, unknown>): Record<string, unknown> {
    return {
        ...actual,
        emitPlatformAlert: (alert: PlatformAlert): void => { captured().push(alert); },
        setPlatformAlertSink: (): void => undefined,
    };
}
