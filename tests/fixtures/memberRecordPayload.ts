import type { PersonnelRecord } from '../../types';

/**
 * Lane C — a `personnel_record` payload as the server sends it (types.ts PersonnelRecord), for
 * the record UI's tests. Every section present and readable unless a test overrides it; the
 * optional keys (clearance, conduct, operations) are ABSENT unless asked for, which is what the
 * server does for a viewer who may not read them.
 */
export function recordFor(id: number, name: string, over: Partial<PersonnelRecord> & { isSelf?: boolean } = {}): PersonnelRecord {
    const { isSelf = false, ...rest } = over;
    return {
        subject: {
            id, name, avatarUrl: null, callsign: null,
            rank: { name: 'Lieutenant', iconUrl: null }, unit: { id: 3, name: '2nd Flight' }, position: null,
            tenureSince: '2024-03-14T00:00:00Z',
            rsiHandle: name.toLowerCase().replace(/\s+/g, ''), positions: [{ id: 7, name: 'Rescue Pilot' }],
            memberSince: '2024-03-14T00:00:00Z', probationEnd: null, isSelf,
        },
        profile: null,
        counts: { requests: { state: 'ok', data: 4 }, certifications: 1, commendations: 1 },
        events: { state: 'ok', data: [] },
        eventsMeta: { cap: 200, returned: 0, saturated: false, oldestIncludedAt: null },
        historySince: '2026-09-26T00:00:00Z',
        positions: { state: 'ok', data: [] },
        requests: { state: 'ok', data: null },
        certifications: [{ id: 1, name: 'Combat medic', awardedAt: '2025-06-01T00:00:00Z', awardedBy: { id: 40, name: 'Cdr Vale' } }],
        commendations: [{ id: 2, name: 'Recovery under fire', citation: 'Brought four people home.', awardedAt: '2025-08-04T00:00:00Z', awardedBy: { id: 40, name: 'Cdr Vale' } }],
        specialisations: [],
        ...rest,
    };
}

/** What the page stub answers: a status (200 unless given) and a JSON body. */
export interface PageAnswer { status?: number; body: unknown }

/**
 * Fold 3 — the `personnel_history_page` answer for one request, from its query (`id`, `section`,
 * `before`, `before_id`, decoded), now or later (a promise holds the page in flight). Undefined answers the
 * record's 404.
 */
export type PageServer = (query: URLSearchParams) => PageAnswer | undefined | Promise<PageAnswer | undefined>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const NOT_FOUND = { message: 'Member not found' };

/**
 * A fetch stub serving `personnel_record` for the ids in `records`, 404 for any other id; and, when
 * `pages` is given, the `personnel_history_page` subset through it (404 without it, as the server
 * answers for a member it will not show).
 */
export function recordFetch(records: Record<number, PersonnelRecord>, calls: string[] = [], pages?: PageServer) {
    return async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        calls.push(url);
        const query = new URL(url, 'http://record.test').searchParams;
        if (query.get('subset') === 'personnel_history_page') {
            const answer = await pages?.(query);
            return answer ? json(answer.body, answer.status ?? 200) : json(NOT_FOUND, 404);
        }
        const m = /subset=personnel_record&id=(\d+)/.exec(url);
        const id = m ? Number(m[1]) : NaN;
        const rec = records[id];
        if (!rec) return json(NOT_FOUND, 404);
        return json(rec);
    };
}
