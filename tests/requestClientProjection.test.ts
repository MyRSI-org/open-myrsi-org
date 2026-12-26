import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * "The client thread shows movements, not internals; internal notes are absent, not
 * blurred, not counted".
 *
 * Before this, SERVICE_REQUEST_SELECT shipped every status_history note, the acting
 * member's name, and the responders' rsi_handle / role_id / rank_id to a Client-owner
 * viewer, and ServiceRequestDetailView rendered MissionLogTimeline for that viewer — so a
 * client read every dispatcher triage note verbatim. A component gate would have left
 * `subset=request_detail` a raw read of the same notes for anyone who called it.
 *
 * These run the REAL readers (getRequestsState / getRequestDetail) and the REAL mapper
 * against a recording Supabase stub, and prove for BOTH readers (read parity) that a
 * non-board viewer receives only `client_visible` history, identities reduced to
 * { id, name, avatarUrl }, and no caution match — while a board viewer is untouched.
 *
 * v15's caution match is gone (the request rail's caution check replaced it,
 * lib/db/requestCaution.ts, pinned in tests/requestAssessmentField.test.ts). None of these viewers
 * holds intel:view, so none is sent a caution check.
 */


// A recording PostgREST builder: every filter is chainable, `single`/`await` resolve the
// table's result. Count reads (`head: true`) come back with no count → the reader reports 0
// (the counts themselves are pinned against a row store in tests/clientHistory.test.ts).
function makeBuilder(result: { data: unknown; error: unknown }) {
    const calls: { fn: string; args: unknown[] }[] = [];
    const builder: Record<string, unknown> = {};
    for (const fn of ['select', 'eq', 'neq', 'gt', 'or', 'order', 'limit', 'in', 'is', 'not', 'gte', 'ilike']) {
        builder[fn] = (...args: unknown[]) => { calls.push({ fn, args }); return builder; };
    }
    builder.single = () => Promise.resolve(result);
    builder.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
    return { builder, calls };
}

// The org's four system roles, seed order (getSystemRoles reads is_system + id order: Client first).
const SYSTEM_ROLES = [
    { id: 1, name: 'Client', is_system: true },
    { id: 2, name: 'Member', is_system: true },
    { id: 3, name: 'Dispatcher', is_system: true },
    { id: 4, name: 'Admin', is_system: true },
];

const state: {
    requests: { data: unknown; error: unknown };
    responders: { data: unknown; error: unknown };
    roles: { data: unknown; error: unknown };
    calls: Record<string, { fn: string; args: unknown[] }[][]>;
} = { requests: { data: [], error: null }, responders: { data: [], error: null }, roles: { data: SYSTEM_ROLES, error: null }, calls: {} };

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (table: string) => {
            const result = table === 'request_responders' ? state.responders : table === 'roles' ? state.roles : state.requests;
            const { builder, calls } = makeBuilder(result);
            // Every builder's calls, in order (the list reader also issues the six head counts).
            state.calls[table] = [...(state.calls[table] ?? []), calls];
            return builder;
        },
    },
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));
// The fee's place on the desk is its own read (lib/db/requestFee.ts, pinned in tests/requestFee.test.ts); here only who is sent it.
const fee = vi.hoisted(() => ({ state: vi.fn(async (): Promise<string | null> => 'booked') }));
vi.mock('../lib/db/requestFee.js', () => ({ requestFeeStateOf: fee.state }));

// ── Fixtures ────────────────────────────────────────────────────────────────
// Decoy columns (discord_id, role_id, rank_id) ride the embeds ON PURPOSE: the projection
// must reduce an identity even if the select is ever widened, not merely mirror it.
// (`created_at` is set so toUser does not default it to the clock — the list/detail parity assertion is exact.)
const JOINED = '2026-09-01T00:00:00Z';
const CLIENT_EMBED = { id: 42, name: 'Cara Client', avatar_url: 'c.png', rsi_handle: 'cara', role_id: 1, rank_id: null, reputation: 58, created_at: JOINED };
const LEAD_EMBED = { id: 7, name: 'Lee Lead', avatar_url: 'l.png', rsi_handle: 'leelead', role_id: 2, rank_id: 5, discord_id: 'LEAD-DISCORD-SECRET', created_at: JOINED };
const SECOND_EMBED = { id: 8, name: 'Sam Second', avatar_url: 's.png', rsi_handle: 'samsecond', role_id: 3, rank_id: 2, discord_id: 'SECOND-DISCORD-SECRET', created_at: JOINED };
const DISPATCHER_EMBED = { id: 9, name: 'Dee Dispatcher', avatar_url: 'd.png', rsi_handle: 'deedispatch', role_id: 3, rank_id: 4, created_at: JOINED };

const HIDDEN_NOTE = 'INTERNAL-ONLY: client is a known time-waster, send the trainee';
const SHOWN_NOTE = 'Crew is ten minutes out';

const ROW = {
    id: 'SR-AAA001',
    client_id: 42,
    unregistered_client_rsi_handle: null,
    service_type: 'Medical',
    location: 'Lorville',
    description: 'Ship is down, need a pickup',
    status: 'Accepted',
    urgency: 'High',
    threat_level: 'Low',
    lead_responder_id: 7,
    created_at: '2026-09-20T10:00:00Z',
    updated_at: '2026-09-20T10:10:00Z',
    uec_earned: null,
    medigel_consumed: null,
    client_rating: null,
    client_feedback: null,
    rated: false,
    party_info: null,
    secondary_client_handles: null,
    door: 'client_home',
    queued_reason: null,
    stood_down_reason: null,
    operation_id: null,
    triaged_at: '2026-09-20T10:05:00Z',
    accepted_at: '2026-09-20T10:10:00Z',
    closed_at: null,
    rating_dismissed_at: null,
    client: CLIENT_EMBED,
    request_responders: [{ user: LEAD_EMBED }, { user: SECOND_EMBED }],
    statusHistory: [
        { status: 'Submitted', updated_at: '2026-09-20T10:00:00Z', note: 'Request created', client_visible: true, updated_by: { ...CLIENT_EMBED } },
        { status: 'Triaged', updated_at: '2026-09-20T10:05:00Z', note: HIDDEN_NOTE, client_visible: false, updated_by: { ...DISPATCHER_EMBED } },
        { status: 'Triaged', updated_at: '2026-09-20T10:06:00Z', note: SHOWN_NOTE, client_visible: true, updated_by: { ...DISPATCHER_EMBED } },
        // Must read as HIDDEN.
        { status: 'Accepted', updated_at: '2026-09-20T10:10:00Z', note: null, updated_by: { ...DISPATCHER_EMBED } },
    ],
};

const OWNER = { id: 42, permissions: ['request:create', 'request:cancel', 'request:rate'] };
// A responder on the row (SECOND_EMBED) holding no board perm at all.
// A member off the board (the Member role, no board perm): a crew seat opens a request to them, never to a Client.
const RESPONDER = { id: 8, roleId: 2, permissions: ['request:create'] };
// The board's readers carry their role.
const DISPATCHER = { id: 9, roleId: 3, permissions: ['request:triage', 'request:dispatch', 'request:update'] };
const MEMBER = { id: 7, roleId: 2, permissions: ['request:accept', 'request:start', 'request:complete'] };

type Wire = Record<string, unknown> & {
    statusHistory: Array<{ note?: string | null; updatedBy?: Record<string, unknown>; clientVisible: boolean }>;
    assignedMembers: Array<Record<string, unknown>>;
    leadResponder?: Record<string, unknown>;
    cautionMatch?: unknown;
};

/** What api/query.ts actually hands the browser: JSON drops undefined keys, so assert on the round-trip. */
const wire = (v: unknown): Wire => JSON.parse(JSON.stringify(v)) as Wire;

const listOne = async (viewer: unknown, row: Record<string, unknown> = ROW, org = 'org-1'): Promise<Wire> => {
    state.requests = { data: [row], error: null };
    const db = await import('../lib/db.js');
    const { requests } = await db.getRequestsState(org, viewer as never);
    expect(requests).toHaveLength(1);
    return wire(requests[0]);
};

const detailOne = async (viewer: unknown, row: Record<string, unknown> = ROW, org = 'org-1'): Promise<Wire> => {
    state.requests = { data: row, error: null };
    const db = await import('../lib/db.js');
    const out = await db.getRequestDetail(org, String(row.id), viewer as never);
    expect(out).not.toBeNull();
    return wire(out);
};

/** One page past the window (the ALL tab), through the same chain. */
const pageOne = async (viewer: unknown, row: Record<string, unknown> = ROW, org = 'org-1'): Promise<Wire> => {
    state.requests = { data: [row], error: null };
    const db = await import('../lib/db.js');
    const { requests } = await db.getRequestsPage(org, viewer as never, { before: '2026-09-21T00:00:00Z', beforeId: 'SR-ZZZ999' });
    expect(requests).toHaveLength(1);
    return wire(requests[0]);
};

beforeEach(() => {
    state.roles = { data: SYSTEM_ROLES, error: null };
    state.calls = {};
    state.requests = { data: [ROW], error: null };
    state.responders = { data: [], error: null };
});

describe('projection for a non-board viewer', () => {
    const NON_BOARD: Array<[string, { id: number; permissions: string[] }]> = [
        ['the client who owns the request', OWNER],
        ['a responder holding no board perm', RESPONDER],
    ];

    describe.each(NON_BOARD)('%s', (_label, viewer) => {
        it('list: keeps only client_visible history — the internal note is ABSENT from the wire', async () => {
            const out = await listOne(viewer);
            expect(out.statusHistory.map(e => e.note)).toEqual(['Request created', SHOWN_NOTE]);
            expect(out.statusHistory.every(e => e.clientVisible === true)).toBe(true);
            // The history rides once; the old duplicate key is gone from the wire.
            expect(out).not.toHaveProperty('hydratedStatusHistory');
            expect(JSON.stringify(out)).not.toContain(HIDDEN_NOTE);
            expect(JSON.stringify(out)).toContain(SHOWN_NOTE);
        });

        it('list: a row with no client_visible column (behind 003) is hidden, never shown by accident', async () => {
            // The Accepted row carries no client_visible at all. Transitions are visible only
            // once the migration says so — a missing column reads as "not written to be shown".
            const out = await listOne(viewer);
            expect(out.statusHistory.some(e => (e as { status?: string }).status === 'Accepted')).toBe(false);
        });

        it('list: who did each movement is an identity — exactly { id, name, avatarUrl }', async () => {
            const out = await listOne(viewer);
            for (const entry of out.statusHistory) {
                expect(Object.keys(entry.updatedBy || {}).sort()).toEqual(['avatarUrl', 'id', 'name']);
            }
            expect(out.statusHistory[1].updatedBy).toEqual({ id: 9, name: 'Dee Dispatcher', avatarUrl: 'd.png' });
        });

        it('list: responders and the lead reduce to identity — no handle, no rank, no role, no discord id', async () => {
            const out = await listOne(viewer);
            expect(out.assignedMembers.map(m => Object.keys(m).sort())).toEqual([
                ['avatarUrl', 'id', 'name'],
                ['avatarUrl', 'id', 'name'],
            ]);
            expect(out.leadResponder).toEqual({ id: 7, name: 'Lee Lead', avatarUrl: 'l.png' });
            const json = JSON.stringify(out);
            for (const leak of ['leelead', 'samsecond', 'deedispatch', 'LEAD-DISCORD-SECRET', 'SECOND-DISCORD-SECRET', 'rankId', 'roleId']) {
                // Scoped to the member objects; the client's embed has its own case.
                if (leak === 'rankId' || leak === 'roleId') {
                    for (const m of [...out.assignedMembers, out.leadResponder, ...out.statusHistory.map(e => e.updatedBy)]) {
                        expect(m).not.toHaveProperty(leak);
                    }
                } else {
                    expect(json).not.toContain(leak);
                }
            }
            // The ids still travel: "who is coming" is answerable, the roster is not.
            expect(out.assignedMemberIds).toEqual([7, 8]);
        });

        it('detail: the SAME projection as the list (read parity) and no caution match, no client history', async () => {
            const listed = await listOne(viewer);
            const byId = await detailOne(viewer);
            expect(byId).toEqual(listed);
            expect(byId).not.toHaveProperty('cautionMatch');
            expect(byId).not.toHaveProperty('clientHistory');
            // The window's flag and the caution check are not a non-board viewer's (none here holds intel:view).
            for (const key of ['clientHasHistory', 'assessment', 'riskVerdict']) {
                expect(byId).not.toHaveProperty(key);
                expect(listed).not.toHaveProperty(key);
            }
        });
    });

    it('never asks the caution question for the owner even when the handle is there', async () => {
        const out = await detailOne(OWNER);
        expect(out).not.toHaveProperty('cautionMatch');
    });

    // "Absent for the owner" is about WHO they are: a board viewer reading their OWN request
    // (a member who filed it, a dispatcher with a ship down) is never served a count of
    // things about themselves — the reader withholds it, not only the component.
    it('never asks the caution question for an owner who holds board perms, and serves them none', async () => {
        const BOARD_OWNER = { id: 42, roleId: 3, permissions: ['request:triage', 'request:dispatch', 'request:update', 'warrant:view', 'intel:view'] };
        const out = await detailOne(BOARD_OWNER);
        expect(out).not.toHaveProperty('cautionMatch');
        // The client history rides the same guard: a count of their own dealings is not theirs to read here.
        expect(out).not.toHaveProperty('clientHistory');
        // …while the rest of the row is a board viewer's (every history row, the handles).
        expect(out.statusHistory).toHaveLength(4);
    });

    it.each(NON_BOARD)('%s: the attached operation is the org\'s linkage and never rides to the client', async (_label, viewer) => {
        state.requests = { data: [{ ...ROW, operation_id: 'op-uuid-1' }], error: null };
        const db = await import('../lib/db.js');
        const { requests } = await db.getRequestsState('org-1', viewer as never);
        expect(wire(requests[0])).not.toHaveProperty('operationId');
        expect(JSON.stringify(requests[0])).not.toContain('op-uuid-1');
    });
});

describe('the client embed', () => {
    it('carries created_at so CLIENT SINCE is the real month, never the clock\'s (toUser defaults a missing created_at to now)', async () => {
        const out = await listOne(DISPATCHER);
        expect((out.client as { createdAt?: string }).createdAt).toBe(JOINED);
        // And the SELECT actually asks for it: a fixture can carry what production never fetches.
        const selectArgs = state.calls.service_requests.flat().filter(c => c.fn === 'select').map(c => String(c.args[0] ?? ''));
        const selectArg = selectArgs.find(a => a.includes('client:users')) ?? '';
        const clientEmbed = /client:users!service_requests_client_id_fkey\(([^)]*)\)/.exec(selectArg)?.[1] ?? '';
        expect(clientEmbed.split(',').map(s => s.trim())).toContain('created_at');
        // Nothing on a request surface reads the client's rank; the embed is minimal.
        // `role_id` IS read now, only to decide whether the score rides
        // (projectClientReputation), and it never leaves the server (below).
        expect(clientEmbed.split(',').map(s => s.trim())).toContain('role_id');
        expect(clientEmbed).not.toContain('rank_id');
    });
});

// =============================================================================
// Fold 3 — the band's score rides only for a filer on the Client ROLE ID
// =============================================================================
// A member who files a request carried their stored (stale) score to every board reader, and the
// band drew POOR/NEUTRAL beside a teammate's handle. The score now rides a request only when the
// filer is on the org's system Client role; the embed's role id, read to decide it, never leaves.
describe('the client\'s score on a request', () => {
    const MEMBER_FILED = { ...ROW, id: 'SR-AAA010', client: { ...CLIENT_EMBED, role_id: 2 } };
    const readers: Array<[string, (v: unknown, r?: Record<string, unknown>, org?: string) => Promise<Wire>]> = [
        ['list', listOne], ['page', pageOne], ['detail', detailOne],
    ];

    describe.each(readers)('%s', (_label, read) => {
        it('a Client filer keeps the score (58) for a board viewer; no roleId on the wire', async () => {
            const out = await read(DISPATCHER);
            expect(out.client).toMatchObject({ id: 42, rsiHandle: 'cara', reputation: 58 });
            expect(out.client).not.toHaveProperty('roleId');
        });

        it('a MEMBER filer (role_id 2) carries neither reputation nor roleId', async () => {
            const out = await read(DISPATCHER, MEMBER_FILED);
            expect(out.client).toMatchObject({ id: 42, rsiHandle: 'cara' });
            expect(out.client).not.toHaveProperty('reputation');
            expect(out.client).not.toHaveProperty('roleId');
        });

        it('a roles read that fails carries nobody\'s score (fail closed)', async () => {
            state.roles = { data: null, error: { code: '57014', message: 'timeout' } };
            if (_label === 'detail') {
                // The Client role unplaced reads no board: another member's request is the missing one.
                state.requests = { data: ROW, error: null };
                const db = await import('../lib/db.js');
                expect(await db.getRequestDetail(`org-roles-fail-${_label}`, String(ROW.id), DISPATCHER as never)).toBeNull();
                return;
            }
            const out = await read(DISPATCHER, ROW, `org-roles-fail-${_label}`);
            expect(out.client).toMatchObject({ id: 42 });
            expect(out.client).not.toHaveProperty('reputation');
            expect(out.client).not.toHaveProperty('roleId');
        });

        it('the owner (a Client) reads the same client object as the board: their own score, no roleId', async () => {
            const out = await read(OWNER);
            expect(out.client).toMatchObject({ id: 42, reputation: 58 });
            expect(out.client).not.toHaveProperty('roleId');
        });
    });

    it('list = page = detail for the client object (read parity)', async () => {
        for (const row of [ROW, MEMBER_FILED]) {
            const listed = await listOne(DISPATCHER, row);
            const paged = await pageOne(DISPATCHER, row);
            const byId = await detailOne(DISPATCHER, row);
            expect(paged.client).toEqual(listed.client);
            expect(byId.client).toEqual(listed.client);
        }
    });

    it('hasReputation (the band\'s and the conduct control\'s one test): a finite number only', async () => {
        const { hasReputation } = await import('../lib/reputation.js');
        expect([0, 58, 100].every((n) => hasReputation(n))).toBe(true);
        for (const none of [undefined, null, '58', Number.NaN, Number.POSITIVE_INFINITY, {}]) expect(hasReputation(none)).toBe(false);
    });

    it('projectClientReputation: an unknown Client role id keeps nobody\'s score; a request with no client is untouched', async () => {
        const { projectClientReputation } = await import('../lib/db.js');
        const { toServiceRequest } = await import('../lib/db/mappers.js');
        const mapped = toServiceRequest(ROW as unknown as Parameters<typeof toServiceRequest>[0]);
        expect(wire(projectClientReputation(mapped, 1)).client).toHaveProperty('reputation', 58);
        expect(wire(projectClientReputation(mapped, null)).client).not.toHaveProperty('reputation');
        expect(wire(projectClientReputation(mapped, 7)).client).not.toHaveProperty('reputation');
        const walkIn = toServiceRequest({ ...ROW, client_id: null, client: null } as unknown as Parameters<typeof toServiceRequest>[0]);
        expect(projectClientReputation(walkIn, 1)).toBe(walkIn);
    });
});

// The readers hand the caution check to an intel:view holder on the window and the detail, never to the requester.
// This stub cannot serve Intelligence (no switch read, no subject), so the honest answer is not checked: a check that
// could not run is said, never dropped and never a word (its rules: tests/requestAssessmentField.test.ts).
describe('the caution check rides the window and the detail (wiring)', () => {
    const OFFICER = { id: 9, roleId: 3, permissions: ['request:triage', 'request:dispatch', 'request:update', 'intel:view'] };

    it('an intel:view viewer\'s window row and detail carry `assessment`, and the detail `riskVerdict`, as not checked here', async () => {
        const listed = await listOne(OFFICER);
        expect(listed.assessment).toBe('not_checked');
        const byId = await detailOne(OFFICER);
        expect(byId.assessment).toBe('not_checked');
        expect(byId.riskVerdict).toEqual({ state: 'not_checked' });
    });

    it('the requester holding intel:view is sent neither, on the window or the detail', async () => {
        const OWNER_INTEL = { ...OWNER, roleId: 2, permissions: [...OWNER.permissions, 'intel:view'] };
        for (const out of [await listOne(OWNER_INTEL), await detailOne(OWNER_INTEL)]) {
            expect(out).not.toHaveProperty('assessment');
            expect(out).not.toHaveProperty('riskVerdict');
        }
    });

    it('a viewer on the Client role holding intel:view is sent neither', async () => {
        const CLIENT_INTEL = { id: 9, roleId: 1, permissions: ['request:triage', 'request:dispatch', 'intel:view'] };
        // Another member's request is not theirs to read at all: the detail is the missing one.
        state.requests = { data: ROW, error: null };
        const db = await import('../lib/db.js');
        expect(await db.getRequestDetail('org-1', String(ROW.id), CLIENT_INTEL as never)).toBeNull();
        for (const out of [await listOne(CLIENT_INTEL)]) {
            expect(out).not.toHaveProperty('assessment');
            expect(out).not.toHaveProperty('riskVerdict');
            expect(out).not.toHaveProperty('clientHasHistory');
        }
    });
});

describe('a board viewer is untouched', () => {
    it.each([
        ['a Dispatcher', DISPATCHER],
        ['an ordinary Member (accept/start/complete are board perms)', MEMBER],
    ])('%s reads every history row, hidden notes included, with the acting member and responder handles', async (_l, viewer) => {
        const out = await listOne(viewer);
        expect(out.statusHistory).toHaveLength(4);
        expect(out.statusHistory.map(e => e.clientVisible)).toEqual([true, false, true, false]);
        expect(JSON.stringify(out)).toContain(HIDDEN_NOTE);
        expect(out.assignedMembers.map(m => m.rsiHandle)).toEqual(['leelead', 'samsecond']);
        expect(out.leadResponder?.rsiHandle).toBe('leelead');
    });

    it('detail: carries the client history and the window\'s flag beside it, and never v15\'s caution match', async () => {
        const out = await detailOne(DISPATCHER);
        expect(out).not.toHaveProperty('cautionMatch');
        // The client history, for the same viewer (its numbers are the row store's business — tests/clientHistory.test.ts).
        expect(Object.keys(out.clientHistory as Record<string, unknown>).sort()).toEqual(['completed', 'hasHistory', 'ratedYou', 'requests']);
        expect(out.clientHasHistory).toBe((out.clientHistory as { hasHistory: boolean }).hasHistory);
        // A board viewer without intel:view is sent no caution check at all.
        expect(out).not.toHaveProperty('riskVerdict');
        expect(out).not.toHaveProperty('assessment');
    });

    it('list: never carries a caution match; a board viewer\'s row carries the history flag, a whole window deciding it', async () => {
        const out = await listOne(DISPATCHER);
        expect(out).not.toHaveProperty('cautionMatch');
        // One row, not terminal, in a window that was not cut: no other close exists, exactly.
        expect(out.clientHasHistory).toBe(false);
        expect(out).not.toHaveProperty('assessment');
    });
});

describe('toServiceRequest — the 003 columns', () => {
    it('maps door / queuedReason / stoodDownReason / operationId and the four stamps, null-safe', async () => {
        const { toServiceRequest } = await import('../lib/db/mappers.js');
        const mapped = toServiceRequest({
            ...ROW,
            door: 'logged_by_member', queued_reason: 'no_units', stood_down_reason: 'Crew stood down: weather',
            operation_id: 'op-uuid-1', triaged_at: '2026-09-20T10:05:00Z', accepted_at: '2026-09-20T10:10:00Z',
            closed_at: '2026-09-20T11:00:00Z', rating_dismissed_at: '2026-09-20T12:00:00Z',
        } as unknown as Parameters<typeof toServiceRequest>[0]);
        expect(mapped).toMatchObject({
            door: 'logged_by_member', queuedReason: 'no_units', stoodDownReason: 'Crew stood down: weather',
            operationId: 'op-uuid-1', triagedAt: '2026-09-20T10:05:00Z', acceptedAt: '2026-09-20T10:10:00Z',
            closedAt: '2026-09-20T11:00:00Z', ratingDismissedAt: '2026-09-20T12:00:00Z',
        });
        // A row from a clone behind the migration carries none of them: every one is null, never undefined
        // (JSON would drop an undefined key and the client could not tell "not set" from "not sent").
        const { door: _d, queued_reason: _q, stood_down_reason: _s, operation_id: _o, triaged_at: _t, accepted_at: _a, closed_at: _c, rating_dismissed_at: _r, ...legacy } = ROW;
        void [_d, _q, _s, _o, _t, _a, _c, _r];
        const lagged = wire(toServiceRequest(legacy as unknown as Parameters<typeof toServiceRequest>[0]));
        for (const key of ['door', 'queuedReason', 'stoodDownReason', 'operationId', 'triagedAt', 'acceptedAt', 'closedAt', 'ratingDismissedAt']) {
            expect(lagged).toHaveProperty(key, null);
        }
    });
});

describe('projectRequestForViewer', () => {
    it('returns the very same object for a board viewer and a reduced copy for anyone else', async () => {
        const { projectRequestForViewer } = await import('../lib/db.js');
        const { toServiceRequest } = await import('../lib/db/mappers.js');
        const mapped = toServiceRequest(ROW as unknown as Parameters<typeof toServiceRequest>[0]);
        mapped.clientHistory = { requests: 14, completed: 11, ratedYou: 4.6, hasHistory: true };
        mapped.clientHasHistory = true;
        expect(projectRequestForViewer(mapped, DISPATCHER, 1)).toBe(mapped);
        // The Client role id decides first: a dispatcher's set on the Client role, or an unplaced Client, is reduced.
        expect(projectRequestForViewer(mapped, { ...DISPATCHER, roleId: 1 }, 1)).not.toBe(mapped);
        expect(projectRequestForViewer(mapped, DISPATCHER)).not.toBe(mapped);
        const reduced = projectRequestForViewer(mapped, OWNER);
        expect(reduced).not.toBe(mapped);
        expect(reduced.clientHistory).toBeUndefined();
        expect(reduced.clientHasHistory).toBeUndefined();
        expect(JSON.parse(JSON.stringify(reduced))).not.toHaveProperty('clientHistory');
        expect(reduced.statusHistory).toHaveLength(2);
        // The source object is not mutated — the board viewer's copy on the same request stays whole.
        expect(mapped.statusHistory).toHaveLength(4);
        expect(mapped.clientHasHistory).toBe(true);
        expect(mapped.clientHistory).toBeDefined();
    });

    it('fails closed: a viewer with no permissions array is a non-board viewer', async () => {
        const { projectRequestForViewer } = await import('../lib/db.js');
        const { toServiceRequest } = await import('../lib/db/mappers.js');
        const mapped = toServiceRequest(ROW as unknown as Parameters<typeof toServiceRequest>[0]);
        expect(projectRequestForViewer(mapped, { id: 42 }).statusHistory).toHaveLength(2);
        expect(projectRequestForViewer(mapped, { id: 42, permissions: null }).statusHistory).toHaveLength(2);
        expect(projectRequestForViewer(mapped, null).statusHistory).toHaveLength(2);
    });
});

// The element a crew was tasked under, and its callsign, ride a request only to a board viewer who is not on the org's
// Client ROLE ID, through the real list and by-id readers (read parity). A Client holding every board permission reads
// none; neither does an owner (a non-board viewer); the Client role not placed sends nobody's.
describe('The responder element and callsign', () => {
    const CREW_ID = 'c0c0c0c0-0000-4000-8000-0000000000aa';
    const TASKED = { ...ROW, id: 'SR-AAA020', request_responders: [
        { element_id: CREW_ID, crew_callsign: 'Rescue 1', user: LEAD_EMBED },
        { element_id: CREW_ID, crew_callsign: 'Rescue 1', user: SECOND_EMBED },
    ] };
    const BOARD_CLIENT = { id: 9, roleId: 1, permissions: DISPATCHER.permissions };
    const BOARD_MEMBER = { ...DISPATCHER, roleId: 3 };
    afterEach(() => { state.roles = { data: SYSTEM_ROLES, error: null }; });

    it('the list and the detail carry them for a board member, by user', async () => {
        for (const read of [listOne, detailOne]) {
            const out = await read(BOARD_MEMBER, TASKED);
            expect(out.responderElements).toEqual([
                { userId: 7, elementId: CREW_ID, callsign: 'Rescue 1' },
                { userId: 8, elementId: CREW_ID, callsign: 'Rescue 1' },
            ]);
        }
    });

    it('a Client by the Client ROLE ID holding the board permissions reads neither, list or detail', async () => {
        state.requests = { data: TASKED, error: null };
        const db = await import('../lib/db.js');
        expect(await db.getRequestDetail('org-1', String(TASKED.id), BOARD_CLIENT as never)).toBeNull();
        for (const read of [listOne]) {
            const out = await read(BOARD_CLIENT, TASKED);
            expect(out).not.toHaveProperty('responderElements');
            expect(JSON.stringify(out)).not.toContain('Rescue 1');
            expect(JSON.stringify(out)).not.toContain(CREW_ID);
        }
    });

    it('the owner (a non-board viewer) reads neither', async () => {
        const out = await detailOne({ ...OWNER, roleId: 1 }, TASKED);
        expect(out).not.toHaveProperty('responderElements');
        expect(JSON.stringify(out)).not.toContain('Rescue 1');
    });

    it('fails closed: the Client role not placed sends nobody the element', async () => {
        const { cache } = await import('../lib/cache');
        cache.clear();
        state.roles = { data: null, error: { code: 'XX000', message: 'down' } };
        const out = await listOne(BOARD_MEMBER, TASKED);
        expect(out).not.toHaveProperty('responderElements');
        cache.clear();
    });
});

describe('A completed job fee on the desk reaches a finance:view holder of the org only, never its client', () => {
    const DONE = { ...ROW, status: 'Success', uec_earned: 12000, closed_at: '2026-09-20T11:00:00Z' };
    const TREASURER = { ...DISPATCHER, permissions: [...DISPATCHER.permissions, 'finance:view'] };
    beforeEach(async () => { fee.state.mockReset(); fee.state.mockImplementation(async () => 'booked'); (await import('../lib/cache')).cache.clear(); });
    it('a board reader holding finance:view is sent it; without finance:view, or on an open request, nothing', async () => {
        expect((await detailOne(TREASURER, DONE)).feeOnDesk).toBe('booked');
        expect((await detailOne(DISPATCHER, DONE)).feeOnDesk).toBeUndefined();
        expect((await detailOne(TREASURER, { ...DONE, status: 'Accepted' })).feeOnDesk).toBeUndefined();
        expect((await detailOne(TREASURER, { ...DONE, uec_earned: 0 })).feeOnDesk).toBeUndefined();
    });
    it('the client who owns it, and a reader on the Client role, are never sent it, whatever they hold', async () => {
        expect((await detailOne({ ...OWNER, permissions: [...OWNER.permissions, 'finance:view'] }, DONE)).feeOnDesk).toBeUndefined();
        state.requests = { data: DONE, error: null };
        const db = await import('../lib/db.js');
        const out = await db.getRequestDetail('org-1', String(DONE.id), { ...TREASURER, roleId: 1 } as never);
        expect(out === null || wire(out).feeOnDesk === undefined).toBe(true);
        expect(fee.state).not.toHaveBeenCalled();
    });
    it('a fee read that failed says it could not tell, never not booked', async () => {
        fee.state.mockImplementation(async () => { throw new Error('timeout'); });
        expect((await detailOne(TREASURER, DONE)).feeOnDesk).toBe('unknown');
    });
});
