// A stand-in for the response the live hub writes to (lib/live/hub.ts LiveSink): records every chunk, can report a full
// buffer, drain and be closed by the client. Shared by the live relay's suites.
import type { LiveSink, LiveStreamSpec } from '../../lib/live/hub';
import { parseFrame, type LiveFrame, type LiveSignalFrame, type LiveControlFrame } from '../../lib/liveWire';

export class FakeSink implements LiveSink {
    chunks: string[] = [];
    begun = false;
    ended = false;
    writableLength = 0;
    /** While true, write() reports a full buffer. */
    full = false;
    private readonly drainCbs: Array<() => void> = [];
    private readonly closeCbs: Array<() => void> = [];

    begin(): void { this.begun = true; }
    write(chunk: string): boolean { this.chunks.push(chunk); return !this.full; }
    end(): void { this.ended = true; }
    onDrain(cb: () => void): void { this.drainCbs.push(cb); }
    onClose(cb: () => void): void { this.closeCbs.push(cb); }

    /** The socket drained. */
    drain(): void { this.full = false; this.writableLength = 0; for (const cb of this.drainCbs) cb(); }
    /** The client went away. */
    clientClose(): void { for (const cb of this.closeCbs) cb(); }

    frames(): LiveFrame[] {
        return this.chunks
            .filter(c => c.startsWith('data: '))
            .map(c => parseFrame(c.slice('data: '.length).trim()))
            .filter((f): f is LiveFrame => f !== null);
    }
    signals(): LiveSignalFrame[] { return this.frames().filter((f): f is LiveSignalFrame => 'event' in f); }
    controls(): LiveControlFrame[] { return this.frames().filter((f): f is LiveControlFrame => 'control' in f); }
    events(): string[] { return this.signals().map(s => s.event); }
    heartbeats(): number { return this.chunks.filter(c => c.startsWith(': hb')).length; }
}

export const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

export function spec(over: Partial<LiveStreamSpec> = {}): LiveStreamSpec {
    return {
        orgId: ORG_A,
        memberId: 1,
        sessionIssuedAtMs: 1_000,
        expiresAtMs: Date.now() + 3_600_000,
        address: '198.51.100.1',
        staff: false,
        passesWindow: false,
        ...over,
    };
}
