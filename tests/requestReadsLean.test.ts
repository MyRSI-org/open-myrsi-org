import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The request reads, measured (statements, round trips and bytes)
// =============================================================================
// The REAL request readers (lib/db.ts) over the in-memory PostgREST (tests/helpers/fakePostgrest.ts, the response ceiling)
// whose every statement waits at a gate (tests/helpers/statementWaves.ts): all that is in flight is answered together, a wave
// at a time, so a wave is one round trip. Each statement's answer is measured as the server would send it: only the columns
// the select names, embeds included (`answerBytes`).
//
// Measured here, before (e879f09) and after:
//   - the window of 200 rows (8 history rows each): 3,151,184 B of JSON, every row's history twice (statusHistory and
//     hydratedStatusHistory) -> 1,922,784 B (-39%), the history once;
//   - a Client's by-id read of a request that is not theirs (a by-id patch): one row of 3,883 B with its history, responders
//     and client built and sent, to answer null -> no row (0 B), the same null;
//   - search's request kind, 26 hits: 3 statements in 3 round trips (the rows, the linked operations, the run grants) and
//     101,160 B of rows -> 1 statement in 1 round trip and 11,837 B (-88%);
//   - the detail of a completed, operation-linked request for a board officer holding intel:view and finance:view: 24
//     statements in 11 round trips -> 18 in 5 (the caution facts read once, not twice; the rest beside the link check; the
//     last two are the fee read's own chain, lib/db/requestFee.ts);
//   - the window: 21 statements in 6 round trips -> 21 in 4 (the caution check and the history flag beside the link check, the
//     link check's grants beside the caution listing).

type Row = Record<string, unknown>;
interface Sent { table: string; select: string; filters: string[]; bytes: number }
const h = vi.hoisted(() => ({
    fake: null as null | { tables: Record<string, Row[]>; supabase: { from(t: string): unknown }; calls: Array<{ table: string; returned: number }> },
    sent: [] as Array<{ table: string; select: string; filters: string[]; bytes: number }>,
    on: false,
}));

/** The columns a select names, embeds projected inside as PostgREST answers them (`alias:table!fk(cols)`, `table(cols)`). */
function project(value: unknown, cols: string): unknown {
    if (Array.isArray(value)) return value.map((v) => project(v, cols));
    if (!value || typeof value !== 'object') return value;
    const r = value as Row;
    const out: Row = {};
    let depth = 0;
    let cur = '';
    const tokens: string[] = [];
    for (const ch of cols) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { tokens.push(cur.trim()); cur = ''; continue; }
        cur += ch;
    }
    if (cur.trim()) tokens.push(cur.trim());
    for (const t of tokens) {
        const open = t.indexOf('(');
        if (open >= 0) {
            const head = t.slice(0, open);
            const alias = head.includes(':') ? head.split(':')[0].trim() : head.split('!')[0].trim();
            const source = alias in r ? alias : head.split(':').pop()!.split('!')[0].trim();
            if (source in r) out[alias] = project(r[source], t.slice(open + 1, t.lastIndexOf(')')));
            continue;
        }
        const [name, source] = t.includes(':') ? t.split(':').map((x) => x.trim()) : [t, t];
        if (source in r) out[name] = r[source];
    }
    return out;
}

vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    // Every statement, its select and filters, and the bytes of its answer as the server would send it.
    const traced = (t: string): unknown => {
        const b = (h.fake as NonNullable<typeof h.fake>).supabase.from(t) as Row;
        const s = { table: t, select: '', filters: [] as string[], bytes: 0 };
        const wrap = (x: Row): unknown => new Proxy(x, {
            get(target, prop) {
                const v = target[prop as string];
                if (prop === 'then') {
                    return (f: (x: unknown) => unknown, r?: (e: unknown) => unknown) => (v as (a: (x: unknown) => unknown, b?: (e: unknown) => unknown) => Promise<unknown>).call(target, (res: unknown) => {
                        const data = (res as { data?: unknown } | null)?.data;
                        s.bytes = data == null ? 0 : JSON.stringify(project(data, s.select || '')).length;
                        if (h.on) h.sent.push(s);
                        return f(res);
                    }, r);
                }
                if (typeof v !== 'function') return v;
                return (...args: unknown[]) => {
                    if (prop === 'select') s.select = String(args[0] ?? '');
                    else s.filters.push(`${String(prop)}(${args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(',')})`);
                    const res = (v as (...x: unknown[]) => unknown).apply(target, args);
                    return res && typeof res === 'object' ? wrap(res as Row) : res;
                };
            },
        });
        return wrap(b);
    };
    return {
        supabase: { from: heldFrom(traced), rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

import { makeFakePostgrest } from './helpers/fakePostgrest';
import { inWaves } from './helpers/statementWaves';
import { getRequestDetail, getRequestsState, readRequestRowsById, searchRequestRows } from '../lib/db';
import { requestAdapter } from '../lib/db/search/kinds/request';

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const OP = 'd0000000-0000-4000-8000-000000000001';
const OFFICER = {
    id: 5, roleId: 3, organizationId: ORG, clearanceLevel: { level: 3 }, limitingMarkers: [],
    permissions: ['request:dispatch', 'request:triage', 'intel:view', 'operations:view', 'finance:view', 'request:view:feedback'],
};
/** A member on the system Client ROLE ID (1). */
const CLIENT = { id: 900, roleId: 1, organizationId: ORG, permissions: ['request:create', 'request:cancel', 'request:rate'] };

const hist = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({
    status: 'Accepted', updated_at: `2026-12-01T10:0${i % 10}:00Z`, note: 'Crew is fuelling and on their way, two minutes out from the pad at Port Olisar.',
    client_visible: i % 2 === 0, updated_by: { id: 100 + i, name: `Responder ${i}`, avatar_url: 'https://cdn.discordapp.com/avatars/123456789012345678/abcdefabcdefabcdefabcdefabcdef12.png' },
}));
const reqRow = (i: number): Row => ({
    id: `SR-${String(i).padStart(6, 'A')}`, organization_id: ORG, client_id: 900 + (i % 50), unregistered_client_rsi_handle: null,
    service_type: 'Medical Rescue', location: 'Stanton > Crusader > Yela > Benson Mining Outpost',
    description: 'Downed in a cave, ship disabled, one injured. Please bring medpens.', status: i % 3 === 0 ? 'Success' : 'Accepted',
    urgency: 'High', threat_level: 'Low', lead_responder_id: 101,
    created_at: `2026-12-01T${String(10 + (i % 10)).padStart(2, '0')}:00:00.${String(i).padStart(3, '0')}Z`, updated_at: '2026-12-01T12:00:00Z',
    uec_earned: 5000, medigel_consumed: 1, client_rating: 5, client_feedback: 'great', rated: true, party_info: null, secondary_client_handles: [],
    door: 'client_home', queued_reason: null, stood_down_reason: null, operation_id: i % 4 === 0 ? OP : null, triaged_at: null,
    accepted_at: '2026-12-01T10:01:00Z', closed_at: null, rating_dismissed_at: null, partner_org_id: null,
    client: { id: 900 + (i % 50), name: `Client ${i}`, avatar_url: 'https://cdn.discordapp.com/avatars/1/a.png', rsi_handle: `Handle_${i}`, reputation: 10, role_id: 1, created_at: '2026-01-01T00:00:00Z' },
    request_responders: [101, 102, 103].map((u) => ({ element_id: null, crew_callsign: null, user_id: u, user: { id: u, name: `R${u}`, avatar_url: null, rsi_handle: `R${u}` } })),
    statusHistory: hist(8),
});

function seed(n: number): void {
    const f = makeFakePostgrest() as unknown as NonNullable<typeof h.fake>;
    f.tables.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
    f.tables.organizations = [{ id: ORG, features: { intelligence: { enabled: true }, finances: { enabled: true }, alliances: { enabled: true }, operations: { enabled: true } } }];
    f.tables.service_requests = Array.from({ length: n }, (_, i) => reqRow(i));
    f.tables.operations = [{ id: OP, organization_id: ORG, status: 'Active', owner_id: 5, is_special: false, clearance_level: 0, limiting_markers: [] }];
    for (const t of ['operation_participants', 'operation_grants', 'intel_subjects', 'intel_reports', 'warrants', 'intel_source_tiers', 'request_responders', 'treasury_ledger_entries', 'org_alliances', 'alliance_terms', 'settings', 'intel_standings']) f.tables[t] ??= [];
    h.fake = f;
}

/** The statements and round trips of one read, its caches warm (the Client role, the switches), and what each answered. */
async function measure<T>(run: () => Promise<T>): Promise<{ answer: T; waves: string[][]; sent: Sent[] }> {
    await run();
    h.sent = [];
    h.on = true;
    try {
        const { answer, waves } = await inWaves(run);
        return { answer, waves, sent: [...h.sent] };
    } finally {
        h.on = false;
    }
}

beforeEach(() => seed(200));

describe('A request row carries its history once', () => {
    it('the window of 200 rows sends no hydratedStatusHistory: the same rows at 1.92 MB, not 3.14', async () => {
        const json = JSON.stringify(await getRequestsState(ORG, OFFICER as never));
        expect(json).not.toContain('hydratedStatusHistory');
        expect(json.length).toBe(1_922_784);
        const { requests } = await getRequestsState(ORG, OFFICER as never);
        expect(requests).toHaveLength(200);
        expect(requests.every((r) => r.statusHistory.length === 8)).toBe(true);
    });
});

describe('A Client reads only their own request, in SQL', () => {
    it('another\'s request: the by-id statement asks for the Client\'s own id, so no row is built or sent; the answer is null as before', async () => {
        const { answer, sent } = await measure(() => getRequestDetail(ORG, 'SR-AAAAA1', CLIENT as never));
        expect(answer).toBeNull();
        const byId = sent.filter((s) => s.table === 'service_requests');
        expect(byId).toHaveLength(1);
        expect(byId[0].filters).toContain('eq(client_id,900)');
        expect(byId[0].bytes).toBe(0);
    });

    it('their own request: the same statement, their row', async () => {
        const { answer, sent } = await measure(() => getRequestDetail(ORG, 'SR-AAAAA0', CLIENT as never));
        expect(answer?.id).toBe('SR-AAAAA0');
        expect(sent.filter((s) => s.table === 'service_requests')).toHaveLength(1);
    });

    it('a board officer\'s by-id read carries no client filter', async () => {
        const { answer, sent } = await measure(() => getRequestDetail(ORG, 'SR-AAAAA1', OFFICER as never));
        expect(answer?.id).toBe('SR-AAAAA1');
        expect(sent.find((s) => s.table === 'service_requests')?.filters.some((f) => f.startsWith('eq(client_id'))).toBe(false);
    });
});

describe('Search reads what a hit shows', () => {
    it('one statement for the rows (no history, no people, no operation link to check), 26 hits in a fraction of the bytes', async () => {
        const { answer, waves, sent } = await measure(() => searchRequestRows(ORG, OFFICER as never, ['medical'], 26));
        expect(answer.requests).toHaveLength(26);
        expect(waves).toEqual([['service_requests']]);
        const rows = sent.filter((s) => s.table === 'service_requests');
        expect(rows).toHaveLength(1);
        expect(rows[0].select).not.toMatch(/status_history|request_responders\(\s*element|avatar_url|client_feedback/);
        expect(rows[0].bytes).toBe(11_837);
    });

    it('the hit and the recents\' row are drawn from the lean rows exactly as before', async () => {
        const viewer = { ...OFFICER, organizationId: ORG } as never;
        const { rows } = await requestAdapter.read({ organizationId: ORG, viewer, words: ['medical'], since: null, before: null, involves: null, cap: 25, nowMs: Date.parse('2026-12-01T12:00:00Z') } as never);
        expect(rows[0]).toMatchObject({ kind: 'request', title: 'Medical Rescue', link: expect.stringContaining('?view=request-detail&request='), status: expect.any(String) });
        expect((rows[0] as { sub: string }).sub).toMatch(/Benson Mining Outpost · Handle_\d+/);
        const again = await readRequestRowsById(ORG, viewer, ['SR-AAAAA4']);
        expect(again).toHaveLength(1);
        expect(again[0]).toMatchObject({ id: 'SR-AAAAA4', serviceType: 'Medical Rescue', client: { rsiHandle: 'Handle_4' } });
    });
});

describe('The lean search row is the window\'s row, field for field, for every kind of reader', () => {
    const RESPONDER = { id: 102, roleId: 2, organizationId: ORG, permissions: ['request:create'] };
    const pick = (r: Record<string, unknown>) => ({
        id: r.id, clientId: r.clientId, unregisteredClientRsiHandle: r.unregisteredClientRsiHandle, serviceType: r.serviceType,
        location: r.location, description: r.description, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt,
        assignedMemberIds: r.assignedMemberIds, client: { rsiHandle: (r.client as { rsiHandle?: string } | undefined)?.rsiHandle },
    });

    it.each([['a board officer', OFFICER], ['a responder off the board', RESPONDER], ['a Client', CLIENT]])('%s', async (_l, viewer) => {
        (h.fake as unknown as { logic: boolean }).logic = true;
        (h.fake as NonNullable<typeof h.fake>).tables.request_responders = [{ request_id: 'SR-AAAAA7', user_id: 102, created_at: '2026-12-01T10:00:00Z' }];
        const window = new Map((await getRequestsState(ORG, viewer as never)).requests.map((r) => [r.id, pick(r as never)]));
        const { requests } = await searchRequestRows(ORG, viewer as never, [], 100);
        expect(requests.length).toBeGreaterThan(0);
        expect(requests.map((r) => r.id).sort()).toEqual([...window.keys()].slice(0, 100).sort());
        for (const r of requests) expect(pick(r as never)).toEqual(window.get(r.id));
        const again = await readRequestRowsById(ORG, viewer as never, requests.map((r) => r.id));
        for (const r of again) expect(pick(r as never)).toEqual(window.get(r.id));
    });
});

describe('The detail and the window read together', () => {
    it('the detail of a completed, operation-linked request for a board officer: its reads after the row start together', async () => {
        const { answer, waves, sent } = await measure(() => getRequestDetail(ORG, 'SR-AAAAA0', OFFICER as never));
        expect(answer?.id).toBe('SR-AAAAA0');
        expect(waves[0]).toEqual(['service_requests']);
        // The link check, the client's history, the caution check, the partner line and the fee in the second round trip.
        for (const t of ['operations', 'intel_source_tiers', 'intel_subjects', 'org_alliances', 'organizations']) expect(waves[1]).toContain(t);
        expect(waves[1].filter((t) => t === 'service_requests')).toHaveLength(4);
        // The caution facts once: one blocked-sources read and one subject lookup, not one each for the verdict and the word.
        expect(sent.filter((s) => s.table === 'intel_source_tiers')).toHaveLength(1);
        expect(sent.filter((s) => s.table === 'intel_subjects')).toHaveLength(1);
        expect(waves).toHaveLength(5);
        expect(sent).toHaveLength(18);
    });

    it('the window: the caution check and the history flag beside the operation link check', async () => {
        const { waves, sent } = await measure(() => getRequestsState(ORG, OFFICER as never));
        const opsAt = waves.findIndex((w) => w.includes('operations'));
        expect(waves[opsAt]).toEqual(expect.arrayContaining(['intel_source_tiers', 'intel_subjects']));
        expect(waves[opsAt + 1]).toEqual(expect.arrayContaining(['operation_grants', 'intel_reports']));
        expect(waves).toHaveLength(4);
        expect(sent).toHaveLength(21);
    });
});

