import type { EamAppState, EamDeliveryRow, EamDeliveryState, EamLine, EamLogEntry, EamPushState } from '../../types';
import { EAM_DELIVERY_STATE_RANK, eamDeliveryStateOf } from '../../lib/eam';

// =============================================================================
// A fake of the OPERATE › Broadcasts reads, as Lane B's server answers them, and `eam_thread` (one thread's
// lines oldest first, the same one 404).
//   - `eam_log?before=`: threads of the last 90 days, newest first, 50 a page, keyset on
//     (sentAt, id) — the cursor is opaque to the client and must come back exactly as written;
//   - `eam_delivery?id=&after=`: one thread's four EXACT counts (over every recipient, never a page),
//     then the not-yet-acknowledged rows, not reached first, 100 a page, keyset on (state_rank,
//     userId); `net` only when the viewer may read nets; `live` is the server's answer at read time.
// It is served through a stubbed global `fetch`, so the client's real path runs: apiService's
// getStateSubset, the URL it builds, its error handling, the landing guards.
// The responses are plain objects (ok / status / json) rather than undici Responses, whose body
// reader runs on timers that a test's fake clock would freeze.
// =============================================================================

export interface FakeRecipient {
    userId: number;
    name: string;
    push: EamPushState;
    app: EamAppState;
    ackedRev: number | null;
    net?: EamDeliveryRow['net'];
}

export interface FakeThread {
    entry: EamLogEntry;
    recipients: FakeRecipient[];
    /** `eam_thread`'s lines, oldest first; absent, the first send alone. */
    lines?: EamLine[];
    /** `eam_thread`'s total, when a test cuts the read; absent, the lines' count. */
    total?: number;
}

export const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function thread(n: number, over: Partial<EamLogEntry> = {}, recipients: FakeRecipient[] = []): FakeThread {
    return {
        entry: {
            id: uuid(n),
            sentAt: new Date(Date.UTC(2026, 9, 2, 20, 0) - n * 3_600_000).toISOString(),
            sender: { id: 7, name: 'Kael Drexler' },
            headline: `Message ${n}.`,
            lines: 1,
            recipients: recipients.length,
            overCap: 0,
            acknowledged: recipients.filter((r) => r.ackedRev !== null).length,
            stoodDown: null,
            live: false,
            discord: 'posted',
            ...over,
        },
        recipients,
    };
}

export const person = (userId: number, state: EamDeliveryState | 'acknowledged', over: Partial<FakeRecipient> = {}): FakeRecipient => {
    const base: FakeRecipient = { userId, name: `Member ${userId}`, push: 'no_device', app: 'none', ackedRev: null };
    if (state === 'acknowledged') base.ackedRev = 1;
    if (state === 'seen') base.app = 'seen';
    if (state === 'delivered') base.push = 'accepted';
    return { ...base, ...over };
};

interface Reply { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string>; headers: Headers }
const reply = (body: unknown, status = 200): Reply => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ 'content-type': 'application/json' }),
});

export class FakeEamServer {
    threads: FakeThread[] = [];
    netsReadable = false;
    logPageSize = 50;
    deliveryPageSize = 100;
    /** Every URL asked for, in order. */
    calls: string[] = [];
    /**
     * Answer the next N `eam_delivery` reads with this: a status; an unreadable body; another
     * message's page; or this message's page with a row that is not a row (`bad-row`).
     */
    deliveryFailures: Array<number | 'unreadable' | 'other' | 'bad-row'> = [];
    logFailures: Array<number | 'unreadable'> = [];
    /** Answer the next N `eam_thread` reads with this status. */
    threadFailures: number[] = [];
    /** The log's first day while it is inside its 90 days (the server's `since`), or null. */
    logSince: string | null = null;

    find(id: string): FakeThread | undefined {
        return this.threads.find((t) => t.entry.id === id);
    }

    readonly fetch = async (input: RequestInfo | URL): Promise<Reply> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        this.calls.push(url);
        const q = new URL(url, 'http://eam.test').searchParams;
        const subset = q.get('subset');
        if (q.get('target') !== 'state') return reply({ message: 'Bad target' }, 400);
        if (subset === 'eam_log') return this.log(q);
        if (subset === 'eam_delivery') return this.delivery(q);
        if (subset === 'eam_thread') return this.threadOf(q);
        return reply({ message: `Unknown subset ${subset}` }, 400);
    };

    private log(q: URLSearchParams): Reply {
        const failure = this.logFailures.shift();
        if (failure === 'unreadable') return reply({ entries: 'nope' });
        if (typeof failure === 'number') return reply({ message: 'Internal error' }, failure);
        const ordered = [...this.threads].sort((a, b) => (a.entry.sentAt === b.entry.sentAt ? b.entry.id.localeCompare(a.entry.id) : b.entry.sentAt.localeCompare(a.entry.sentAt)));
        const before = q.get('before');
        let from = 0;
        if (before !== null) {
            const [at, id] = before.split('|');
            from = ordered.findIndex((t) => t.entry.sentAt < at || (t.entry.sentAt === at && t.entry.id < id));
            if (from === -1) from = ordered.length;
        }
        const page = ordered.slice(from, from + this.logPageSize);
        const last = page[page.length - 1];
        const more = from + page.length < ordered.length;
        return reply({ entries: page.map((t) => t.entry), next: more && last ? `${last.entry.sentAt}|${last.entry.id}` : null, since: this.logSince });
    }

    private delivery(q: URLSearchParams): Reply {
        const failure = this.deliveryFailures.shift();
        if (failure === 'unreadable') return reply({ counts: {}, rows: 'nope' });
        if (typeof failure === 'number') return reply({ message: 'Internal error' }, failure);
        // A well-formed page, about a message other than the one asked for.
        const t = failure === 'other'
            ? this.threads.find((x) => x.entry.id !== q.get('id'))
            : this.find(q.get('id') ?? '');
        if (!t) return reply({ message: 'Not found' }, 404);
        const stateOf = (r: FakeRecipient) => eamDeliveryStateOf({ push: r.push, app: r.app, ackedRev: r.ackedRev });
        const counts: Record<EamDeliveryState, number> = { acknowledged: 0, seen: 0, delivered: 0, not_reached: 0 };
        for (const r of t.recipients) counts[stateOf(r)] += 1;
        const out = t.recipients
            .filter((r) => r.ackedRev === null)
            .map((r) => ({ r, rank: EAM_DELIVERY_STATE_RANK[stateOf(r)] }))
            .sort((a, b) => a.rank - b.rank || a.r.userId - b.r.userId);
        const after = q.get('after');
        let from = 0;
        if (after !== null) {
            const [rank, userId] = after.split(':').map(Number);
            from = out.findIndex((x) => x.rank > rank || (x.rank === rank && x.r.userId > userId));
            if (from === -1) from = out.length;
        }
        const page = out.slice(from, from + this.deliveryPageSize);
        const last = page[page.length - 1];
        const more = from + page.length < out.length;
        const rows = page.map(({ r }) => {
            const row: Record<string, unknown> = { userId: r.userId, name: r.name, state: stateOf(r), push: r.push, app: r.app };
            if (this.netsReadable && t.entry.live) row.net = r.net ?? { state: 'off' };
            return row;
        });
        if (failure === 'bad-row') rows.push({ userId: 'someone', name: 'Not a row', state: 'acknowledged', push: 'maybe', app: 'none' });
        return reply({
            eam: { ...t.entry, acknowledged: counts.acknowledged },
            counts,
            rows,
            next: more && last ? `${last.rank}:${last.r.userId}` : null,
            netsReadable: this.netsReadable && t.entry.live,
            asOf: new Date(Date.now()).toISOString(),
        });
    }

    private threadOf(q: URLSearchParams): Reply {
        const failure = this.threadFailures.shift();
        if (typeof failure === 'number') return reply({ message: 'Internal error' }, failure);
        const t = this.find(q.get('id') ?? '');
        if (!t) return reply({ message: 'That message is no longer available.' }, 404);
        const lines: EamLine[] = t.lines ?? [{ id: `${t.entry.id}-1`, kind: 'send', rev: 1, body: t.entry.headline, templateKey: null, sender: t.entry.sender, at: t.entry.sentAt }];
        return reply({ eamId: t.entry.id, lines, total: t.total ?? lines.length });
    }

    /** How many `eam_thread` reads were made. */
    threadReads(): number {
        return this.calls.filter((c) => c.includes('subset=eam_thread')).length;
    }

    /** How many `eam_delivery` reads were made. */
    deliveryReads(): number {
        return this.calls.filter((c) => c.includes('subset=eam_delivery')).length;
    }

    logReads(): number {
        return this.calls.filter((c) => c.includes('subset=eam_log')).length;
    }
}
