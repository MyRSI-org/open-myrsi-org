// A fake Discord gateway for the worker's tests: nothing reaches Discord or any network. Each socket opened says HELLO on its
// own, answers an identify with READY and a resume with RESUMED, and acknowledges every heartbeat, so a supervisor's sockets go
// live under fake timers. `fetchStub` answers /gateway/bot with the budget the test sets.

import type { FetchLike, WebSocketLike } from '../../lib/discordGateway/socket';

type Listener = (ev: { data?: unknown; code?: number }) => void;

export class AutoGatewayWs implements WebSocketLike {
    readyState = 1;
    closedWith: number | null = null;
    frames: Array<{ op: number; d: unknown }> = [];
    private listeners: Record<string, Listener[]> = {};
    private seq = 0;

    constructor(public url: string, private readonly gateway: FakeGateway) {
        // Discord unreachable: the connection fails at once.
        setTimeout(() => (gateway.answerIdentify ? this.push({ op: 10, d: { heartbeat_interval: 41_250 } }) : this.hangUp(1006)), 0);
    }

    addEventListener(type: string, fn: Listener): void { (this.listeners[type] ??= []).push(fn); }

    send(data: string): void {
        const frame = JSON.parse(data) as { op: number; d: unknown };
        this.frames.push(frame);
        if (frame.op === 2 && this.gateway.answerIdentify) this.push({ op: 0, t: 'READY', s: ++this.seq, d: { session_id: `s-${this.gateway.sockets.length}`, resume_gateway_url: 'wss://gateway-us-east1-b.discord.gg' } });
        if (frame.op === 6 && this.gateway.answerIdentify) this.push({ op: 0, t: 'RESUMED', s: ++this.seq, d: {} });
        if (frame.op === 1) this.push({ op: 11 });
    }

    close(code?: number): void {
        if (this.closedWith !== null) return;
        this.closedWith = code ?? 1005;
        this.readyState = 3;
    }

    push(payload: Record<string, unknown>): void {
        if (this.readyState !== 1) return;
        for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(payload) });
    }

    hangUp(code: number): void {
        this.readyState = 3;
        this.closedWith = this.closedWith ?? code;
        for (const fn of this.listeners.close ?? []) fn({ code });
    }
}

export class FakeGateway {
    sockets: AutoGatewayWs[] = [];
    fetches: string[] = [];
    remaining = 990;
    gatewayStatus = 200;
    /** False: Discord unreachable. A new socket fails at once (1006), so none goes live; the test hangs up the open ones. */
    answerIdentify = true;

    readonly openSocket = (url: string): WebSocketLike => {
        const ws = new AutoGatewayWs(url, this);
        this.sockets.push(ws);
        return ws;
    };

    readonly fetch: FetchLike = async (url) => {
        this.fetches.push(url);
        return {
            ok: this.gatewayStatus >= 200 && this.gatewayStatus < 300,
            status: this.gatewayStatus,
            json: async () => ({ url: 'wss://gateway.discord.gg', session_start_limit: { total: 1000, remaining: this.remaining, reset_after: 3_600_000, max_concurrency: 1 } }),
        };
    };

    open(): AutoGatewayWs[] {
        return this.sockets.filter((s) => s.closedWith === null);
    }
}
