import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Operation limiting-marker SERVER-SIDE filtering
// =============================================================================
//
// THE LEAK: limiting-marker membership on an operation was enforced ONLY in the
// React client. The server's getOperations / getOperationById already applied a
// CLEARANCE cap but NOT a marker membership check, so the raw /api/query
// response shipped marked ops to a viewer who did not hold the required markers
// — directly extractable from the network surface.
//
// THE FIX (lib/db/ops.ts): viewerCanSeeOperation now also requires that EVERY
// limiting marker attached to an op be held by the viewer, with the SAME
// operations:manage / owner bypass the clearance leg already had. getOperations
// (the list) and getOperationById (the realtime read-parity gate) BOTH route
// through that one predicate, so they stay in lockstep.
//
// These tests are BEHAVIOUR-TRUE: a tiny in-memory supabase stub returns
// OPS_SELECT-shaped rows (the `limiting_markers:[{marker:{id,...}}]` embed the
// mapper reads). We drive the REAL getOperations / getOperationById and assert
// which ops survive the server filter. If the marker leg is reverted, the marked
// op reappears in getOperations and getOperationById stops returning null for it
// → these tests go RED (the load-bearing proof).
//
// Anti-over-restriction (heeds the "no ops loading" cautionary comment): a viewer
// with NO markers must STILL receive every UNmarked op — only MARKED ops the
// viewer lacks are dropped.

// -----------------------------------------------------------------------------
// Recording supabase stub — returns per-table seeded rows. Everything the hoisted
// vi.mock factory closes over lives in vi.hoisted (mirrors handlerBolaScoping.test.ts).
// -----------------------------------------------------------------------------
const h = vi.hoisted(() => {
    const state = {
        // Rows returned for `operations` selects (own-org list + by-id). Each is
        // already in the OPS_SELECT embed shape the mapper consumes.
        ops: [] as Array<Record<string, unknown>>,
        // operation_allied_orgs rows — empty by default (no joint links), so the
        // joint-op union in getOperations contributes nothing and the by-id allied
        // visibility probe in getOperationById resolves to "not allied".
        alliedLinks: [] as Array<Record<string, unknown>>,
        // --- broadcastOperationAlert egress-gate fixture (Fix 2) ---
        // Active participants the push fans out to (operation_participants rows).
        participants: [] as Array<Record<string, unknown>>,
        // users rows the alert push audience is narrowed through (an allowed org, not deleted).
        users: [] as Array<Record<string, unknown>>,
        // The alert read permission and the roles granting it (the audience's third leg).
        permissions: [{ id: 1, name: 'operations:view' }] as Array<Record<string, unknown>>,
        rolePermissions: [{ role_id: 5, permission_id: 1 }] as Array<Record<string, unknown>>,
        // operation_limiting_markers rows — drives operationIsRestricted's head-only
        // marker count for the alert-push gate.
        opMarkers: [] as Array<Record<string, unknown>>,
        // Fail-closed injection: when set, the operations clearance probe /
        // operation_limiting_markers count probe resolve with an error (supabase-js
        // resolves { data:null, error } — it does NOT throw). operationIsRestricted
        // must treat either as RESTRICTED.
        opsProbeErrors: false,
        markerProbeErrors: false,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let headCount = false;
        let selectedCols = '';
        // A top-level .limit(n) cuts the rows (an embed's referencedTable limit does not): the list's legs come back full.
        let cap: number | null = null;

        const resolveRows = (): Array<Record<string, unknown>> => {
            if (table === 'operations') {
                // Honour an `.eq('id', x)` / `.in('id', [...])` predicate so the by-id and joint-id
                // paths only see their target row(s). The board reads in two legs, `.neq('status',
                // 'Concluded')` and `.eq('status', 'Concluded')`.
                let rows = state.ops;
                for (const [col, val] of preds) {
                    if (col === 'id') rows = rows.filter(r => String(r.id) === String(val));
                    // The own leg reads one org's operations: an ally's joint operation reaches the list only by its link.
                    if (col === 'organization_id') rows = rows.filter(r => String(r.organization_id) === String(val));
                    if (col === 'status') rows = rows.filter(r => r.status === val);
                    if (col === '__neq__status') rows = rows.filter(r => r.status !== val);
                }
                return rows;
            }
            if (table === 'operation_allied_orgs') {
                let rows = state.alliedLinks;
                for (const [col, val] of preds) {
                    rows = rows.filter(r => String(r[col]) === String(val));
                }
                return rows;
            }
            if (table === 'operation_participants') {
                let rows = state.participants;
                for (const [col, val] of preds) {
                    if (col === 'operation_id') rows = rows.filter(r => String(r.operation_id) === String(val));
                }
                return rows;
            }
            // Each org's system roles (placedClientRoleId): the placed Client is role 9, a role no member here holds.
            if (table === 'roles') return [{ id: 9, name: 'Client', is_system: true }];
            if (table === 'users' || table === 'permissions' || table === 'role_permissions') {
                // broadcastOperationAlert's recipient read: `.in('id', …)` (applied in
                // then()), `.in('organization_id', …)` and `.is('deleted_at', null)`;
                // then the operations:view grant among the recipients' roles.
                let rows = table === 'users' ? state.users : table === 'permissions' ? state.permissions : state.rolePermissions;
                for (const [col, val] of preds) {
                    if (col === '__in_id__') continue;
                    if (col.startsWith('__in__')) {
                        const c = col.slice('__in__'.length);
                        rows = rows.filter(r => (val as Set<string>).has(String(r[c])));
                    } else {
                        rows = rows.filter(r => (r[col] ?? null) === val);
                    }
                }
                return rows;
            }
            if (table === 'operation_limiting_markers') {
                let rows = state.opMarkers;
                for (const [col, val] of preds) {
                    if (col === 'operation_id') rows = rows.filter(r => String(r.operation_id) === String(val));
                }
                return rows;
            }
            // operation_alerts: the insert's `.select('id').single()` returns the new
            // row id; no stored rows needed for the gate test.
            return [];
        };

        const builder: any = {
            select: (cols?: unknown, opts?: { count?: string; head?: boolean }) => {
                if (opts?.head) headCount = true;
                selectedCols = typeof cols === 'string' ? cols : '';
                return builder;
            },
            // insert().select().single() chain for operation_alerts — returns a fixed
            // alert id so the realtime broadcast has something to fan out.
            insert: () => builder,
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            neq: (col: string, val: unknown) => { preds.push([`__neq__${col}`, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            in: (col: string, vals: unknown[]) => {
                // The joint path does `.in('id', jointOpIds)`; record as an id pred
                // restricted to the supplied set so resolveRows can filter it.
                if (col === 'id' && Array.isArray(vals)) {
                    const set = new Set(vals.map(String));
                    // Replace the generic id filter with a set membership filter.
                    preds.push(['__in_id__', set]);
                } else if (Array.isArray(vals)) {
                    preds.push([`__in__${col}`, new Set(vals.map(String))]);
                }
                return builder;
            },
            order: () => builder,
            limit: (n: number, opts?: { referencedTable?: string }) => { if (!opts?.referencedTable) cap = n; return builder; },
            range: () => builder,
            single: async () => {
                if (table === 'operation_alerts') return { data: { id: 'alert-1' }, error: null };
                return { data: resolveRows()[0] ?? null, error: null };
            },
            maybeSingle: async () => {
                // Inject a transient error on the operationIsRestricted clearance probe
                // (and only that read: the alert's host lookup must still resolve).
                if (table === 'operations' && state.opsProbeErrors && selectedCols.includes('clearance_level')) {
                    return { data: null, error: { code: 'XX000', message: 'injected transient fault' } };
                }
                return { data: resolveRows()[0] ?? null, error: null };
            },
            then: (resolve: (v: { data: Array<Record<string, unknown>> | null; error: unknown; count?: number }) => unknown) => {
                // head:true count probe (operationIsRestricted marker count) — return
                // only the count, no rows. Inject an error when markerProbeErrors is set.
                if (headCount) {
                    if (table === 'operation_limiting_markers' && state.markerProbeErrors) {
                        return resolve({ data: null, error: { code: 'XX000', message: 'injected transient fault' }, count: null as unknown as number });
                    }
                    return resolve({ data: null, error: null, count: resolveRows().length });
                }
                // Apply any `__in_id__` set predicate that `in()` recorded.
                let rows = resolveRows();
                const inPred = preds.find(([c]) => c === '__in_id__');
                if (inPred) {
                    const set = inPred[1] as Set<string>;
                    rows = rows.filter(r => set.has(String(r.id)));
                }
                if (cap !== null) rows = rows.slice(0, cap);
                return resolve({ data: rows, error: null });
            },
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        channel: () => ({
            subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; },
            send: () => undefined,
        }),
        removeChannel: () => undefined,
    };

    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: () => undefined,
}));

// -----------------------------------------------------------------------------
// PUSH capture (Fix 2: alert-push egress gate). broadcastOperationAlert imports
// sendPushToUsers from '../push.js' (relative to lib/db/ops.ts). Capture every
// push payload so a test can assert the RESTRICTED branch carries NO raw message.
// -----------------------------------------------------------------------------
const hpush = vi.hoisted(() => {
    const calls: Array<{ userIds: number[]; payload: { title?: string; body?: string } }> = [];
    return { calls };
});

vi.mock('../lib/push.js', () => ({
    sendPushToUsers: async (userIds: number[], payload: { title?: string; body?: string }) => {
        hpush.calls.push({ userIds, payload });
    },
}));

// -----------------------------------------------------------------------------
// DISCORD capture (Fix 1: announcement-embed egress gate). The operation:create /
// update handlers import the poster/editor from '../../lib/discord.js'. Capture
// the OperationAnnouncementEmbedInput each receives. We DON'T hand-roll the embed:
// the test renders the REAL buildOperationAnnouncementEmbed (re-exported for this
// purpose) so the assertion is over the ACTUAL bytes that would ship to Discord —
// proving a restricted op's embed carries NO briefing/clearance/location/unit.
// -----------------------------------------------------------------------------
const hdisc = vi.hoisted(() => {
    const posted: Array<{ input: Record<string, unknown> }> = [];
    const edited: Array<{ input: Record<string, unknown> }> = [];
    return { posted, edited };
});

vi.mock('../lib/discord.js', async (importActual) => {
    const actual = await importActual<typeof import('../lib/discord')>();
    return {
        // Keep the REAL embed builder so the test renders genuine output.
        buildOperationAnnouncementEmbed: actual.buildOperationAnnouncementEmbed,
        postOperationAnnouncementEmbed: async (_channelId: string, input: Record<string, unknown>) => {
            hdisc.posted.push({ input });
            return { messageId: 'msg-1' };
        },
        editOperationAnnouncementEmbed: async (_channelId: string, _messageId: string, input: Record<string, unknown>) => {
            hdisc.edited.push({ input });
            return { ok: true };
        },
        // Unused-by-these-tests Discord fns the handler imports — stubbed so the
        // module surface is complete.
        createGuildScheduledEvent: async () => ({ eventId: 'evt-1' }),
        updateGuildScheduledEvent: async () => ({ ok: true }),
        deleteGuildScheduledEvent: async () => undefined,
        deleteDiscordChannelMessage: async () => undefined,
        listGuildChannels: async () => ({ channels: [], error: null, guildId: null }),
    };
});

// -----------------------------------------------------------------------------
// HANDLER-LEVEL gate harness (api/actions/operations.ts).
// -----------------------------------------------------------------------------
// The three GAP fixes (operation:get_alert / get_participant_ships /
// template:from_operation) and the FAIL-CLOSED user-load live in the ACTION
// handlers, which talk to the db BARREL (`import * as db from '../../lib/db.js'`),
// NOT the raw lib/db/ops module the suites above drive. So we mock the barrel and
// drive the real `operationActions` handlers. The barrel mock is a thin, fully
// controllable stand-in: each test seeds what getOperationById /
// getFullOperationDetails / getOperationAlertById / getUserById return, and we
// record whether the leaf reads (getUserShipsByUserIds /
// extractTemplatePayloadFromOperation) were reached — proving a DENIED caller
// never touches op content.
const hdb = vi.hoisted(() => {
    const state = {
        // What the visibility oracles return for this test. null = denied/hidden.
        operationByIdResult: null as unknown,          // getOperationById(opId, user)
        fullDetailsResult: null as unknown,            // getFullOperationDetails(opId, org, user)
        alertResult: null as unknown,                  // getOperationAlertById(alertId, org)
        // getUserById return. null simulates a transient DB fault / missing user —
        // the FAIL-CLOSED path must THROW rather than ungate.
        userByIdResult: null as unknown,
        // verifyOperationAccess throws when this is set (foreign, non-allied org).
        verifyThrows: false,
        // ALLIED/joint mode for getFullOperationDetails: when true, the mock
        // SCOPES like the real getFullOperationDetails — it returns the op ONLY
        // when called WITHOUT a caller-org arg (org === undefined). A JOINT op is
        // owned by the HOST org, so an accepted-ally caller passing its OWN org id
        // would org-scope to zero rows. This makes the mock catch the round-3
        // regression: if the handler passes organizationId, fullDetailsResult is
        // withheld (null) and the allied call throws (RED).
        fullDetailsScoped: false,
        // Records the org arg the handler last passed to getFullOperationDetails,
        // so a test can assert the handler passed the HOST org.
        lastFullDetailsOrgArg: 'unset' as unknown,
        // The host org verifyOperationAccess answers (the details read is in the HOST org).
        verifyHostOrg: 'org-1',
        // Call ledger — proves the leaf content reads are NOT reached on denial.
        calls: {
            getUserShipsByUserIds: 0,
            extractTemplatePayloadFromOperation: 0,
            getOperationById: 0,
            getFullOperationDetails: 0,
            getUserById: 0,
        },
        // Whether the visibility oracles were handed a non-null `user` (the gate
        // arg). If a fix is reverted to call the oracle WITHOUT the user
        // (get_participant_ships used getFullOperationDetails(opId) with no user),
        // the gate is silently skipped server-side; these flags catch that even
        // when the mock's return value is uniform.
        gatedFullDetailsWithUser: false,   // getFullOperationDetails(_, _, user)
        gatedOperationByIdWithUser: false, // getOperationById(_, user)
        // What the handler last asked the participant hull read: the org it is scoped to and the ids.
        lastShipsArgs: null as null | { org: unknown; ids: unknown },

        // --- Discord announcement egress-gate fixture (Fix 1) ---
        // The operations row buildAnnouncementEmbedInput reads (clearance_level +
        // name/description/etc). Seeded per test to make the op restricted or not.
        embedOp: null as Record<string, unknown> | null,
        // Count operation_limiting_markers returns for the op (drives the marker
        // dimension of RESTRICTED in buildAnnouncementEmbedInput).
        embedMarkerCount: 0,
        // What db.updateOperationDetails / db.createOperation return.
        createOperationResult: { id: 'op-1' } as Record<string, unknown>,
    };

    // Minimal supabase stub for buildAnnouncementEmbedInput's reads (operations,
    // units, locations, settings, security_clearances, operation_limiting_markers)
    // and the post-success operations.update. Returns seeded embedOp / marker count.
    function makeEmbedBuilder(table: string) {
        let headCount = false;
        const builder: any = {
            select: (_cols?: unknown, opts?: { count?: string; head?: boolean }) => {
                if (opts?.head) headCount = true;
                return builder;
            },
            update: () => builder,
            eq: () => builder,
            in: () => builder,
            single: async () => {
                if (table === 'operations') return { data: state.embedOp, error: null };
                return { data: null, error: null };
            },
            maybeSingle: async () => {
                if (table === 'security_clearances') return { data: { name: 'Top Secret', level: state.embedOp?.clearance_level ?? 0 }, error: null };
                // The publish step reads the op row (its announcement channel) by maybeSingle.
                if (table === 'operations') return { data: state.embedOp, error: null };
                // units / locations name lookups — return null so the embed degrades
                // (the restricted branch drops them anyway; the unrestricted branch
                // tolerates null → 'N/A').
                return { data: null, error: null };
            },
            then: (resolve: (v: { data: unknown; error: null; count?: number }) => unknown) => {
                if (table === 'operation_limiting_markers' && headCount) {
                    return resolve({ data: null, error: null, count: state.embedMarkerCount });
                }
                if (table === 'settings') {
                    return resolve({ data: [{ key: 'brandingConfig', value: { name: 'Test Org', iconUrl: '' } }], error: null });
                }
                return resolve({ data: [], error: null });
            },
        };
        return builder;
    }

    const dbMock = {
        verifyOperationAccess: async () => {
            if (state.verifyThrows) throw new Error('Operation not found or access denied.');
            return { isJoint: state.verifyHostOrg !== 'org-1', hostOrgId: state.verifyHostOrg };
        },
        // Elements are checked and written (all or nothing; a failure discards the draft), then the
        // status move (publish).
        planOperationElements: () => undefined,
        checkOperationElements: async () => [],
        assertPayloadCertificatesInOrg: async () => undefined,
        createOperationElements: async () => undefined,
        discardNewDraft: async () => true,
        grantRun: async () => undefined,
        moveOperationStatus: async () => ({ transition: 'publish', status: 'Scheduled' }),
        supabase: { from: (table: string) => makeEmbedBuilder(table) },
        getOrgTenantUrl: async () => 'https://test.example.com',
        createOperationReminders: async () => undefined,
        createOperation: async () => state.createOperationResult,
        updateOperationDetails: async () => state.createOperationResult,
        getUserById: async () => { state.calls.getUserById++; return state.userByIdResult; },
        // The re-read caller is resolved as the gate resolves it (office grants are not this file's subject).
        resolveActingUser: async <T>(u: T) => u,
        getOperationById: async (_opId: unknown, user: unknown) => {
            state.calls.getOperationById++;
            state.gatedOperationByIdWithUser = user != null;
            return state.operationByIdResult;
        },
        // The board's admission reads getOperationById's access decision lean (lib/db/ops.ts operationBoardVerdict, its parity
        // with getOperationById: tests/opBoardVerdictParity.test.ts): the same oracle, answered as that read's verdict.
        operationBoardVerdict: async (_opId: unknown, user: unknown) => {
            state.calls.getOperationById++;
            state.gatedOperationByIdWithUser = user != null;
            const op = state.operationByIdResult as { withheld?: unknown } | null;
            return !op ? 'none' : op.withheld === 'code' ? 'stub' : 'full';
        },
        getFullOperationDetails: async (_opId: unknown, org: unknown, user: unknown) => {
            state.calls.getFullOperationDetails++;
            state.gatedFullDetailsWithUser = user != null;
            state.lastFullDetailsOrgArg = org;
            // SCOPING-AWARE allied mode: emulate the real getFullOperationDetails
            // org-scoping its lookup. A JOINT op belongs to the HOST org, so an
            // accepted ally (a DIFFERENT org) passing its OWN org id scopes to zero
            // rows. The read takes the HOST org verifyOperationAccess named; if the
            // handler regresses to passing the caller's org, this returns null and
            // the allied call throws.
            if (state.fullDetailsScoped && org !== state.verifyHostOrg) return null;
            return state.fullDetailsResult;
        },
        getOperationAlertById: async () => state.alertResult,
        extractTemplatePayloadFromOperation: async () => { state.calls.extractTemplatePayloadFromOperation++; return { phases: [] }; },
        getUserShipsByUserIds: async (org: unknown, ids: unknown) => {
            state.calls.getUserShipsByUserIds++;
            state.lastShipsArgs = { org, ids };
            return [{ userId: 1, ships: [] }];
        },
    };

    return { state, dbMock };
});

vi.mock('../lib/db.js', () => hdb.dbMock);
// The op-scoped writes pass the operation write guard (proven through the dispatcher in
// tests/opM02Dispatch.test.ts); here it admits the caller as the operation's staff.
vi.mock('../lib/db/opPhase.js', () => ({
    loadOpForWrite: async (a: { operationId: string }) => ({
        operationId: a.operationId, hostOrgId: 'org-1', callerOrg: 'org-1', isJoint: false, hostMember: true, pinLocked: false,
        op: { id: a.operationId, status: (hdb.state as { writeStatus?: string }).writeStatus ?? 'Planning', settledAt: null, scheduledStart: null, description: 'x', commsPlanCount: 1, payoutMode: 'equal' },
        flags: { staff: true, deputy: false, onRoster: false },
        lock: { locksAt: null, locked: false },
    }),
    lockDateWords: () => null,
}));

// The notice audience also judges each member by the operation's own read, with the roster drop's strict judge
// (tests/opNoticeVisibility.test.ts drives the real one). Here the operation is open (no clearance, no markers, not a draft or
// PIN) and each member reads as themselves, so this file pins the audience's other legs as before.
vi.mock('../lib/db/opRosterDrop.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opRosterDrop')>()),
    MEMBER_JUDGE_SELECT: 'id, organization_id, role_id',
    readOperationVerdictSource: async (hostOrgId: string, operationId: string) => ({
        source: { id: operationId, status: 'Concluded', type: 'Other', organizationId: hostOrgId, clearanceLevel: null, limitingMarkers: [] },
        code: null,
    }),
    strictOperationReader: async (raw: Record<string, unknown>) => ({ id: raw.id, organizationId: raw.organization_id, permissions: [] }),
}));

import { getOperations, getOperationById, getFullOperationDetails, broadcastOperationAlert } from '../lib/db/ops';
import { operationActions } from '../api/actions/operations';
import { buildOperationAnnouncementEmbed } from '../lib/discord';
import type { User } from '../types';
import type { OperationsWindow } from '../lib/operations/listWindow';

const ORG = 'org-1';

// Build an OPS_SELECT-shaped operation row. `markerIds` become the
// `limiting_markers:[{marker:{id,...}}]` embed the mapper reads.
function opRow(opts: { id: string; ownerId: number; clearance?: number; markerIds?: number[] }): Record<string, unknown> {
    return {
        id: opts.id,
        organization_id: ORG,
        name: `Op ${opts.id}`,
        type: 'Combat',
        description: '',
        // Published: a DRAFT (Planning) is hidden from a member off its roster, so the marker
        // filter is shown on operations everyone could otherwise see.
        status: 'Scheduled',
        owner_id: opts.ownerId,
        clearance_level: opts.clearance ?? 0,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        is_joint: false,
        limiting_markers: (opts.markerIds || []).map(id => ({ marker: { id, name: `M${id}`, code: `M${id}` } })),
    };
}

// Build a viewer. Clearance high enough that the MARKER leg (not the clearance
// leg) is what controls visibility in these tests.
function viewer(opts: { id: number; perms?: string[]; markerIds?: number[]; clearance?: number }): User {
    return {
        id: opts.id,
        organizationId: ORG,
        name: 'Viewer',
        permissions: opts.perms || ['operations:view'],
        clearanceLevel: { id: 1, level: opts.clearance ?? 5, name: 'L5' },
        limitingMarkers: (opts.markerIds || []).map(id => ({ id, name: `M${id}`, code: `M${id}` })),
    } as unknown as User;
}

beforeEach(() => {
    h.state.ops = [];
    h.state.alliedLinks = [];
});

describe('getOperations — server-side limiting-marker filter', () => {
    it('DROPS a marked op when the viewer lacks the required marker', async () => {
        h.state.ops = [
            opRow({ id: 'unmarked', ownerId: 99 }),
            opRow({ id: 'marked', ownerId: 99, markerIds: [7] }),
        ];
        // Viewer holds NO markers, plenty of clearance.
        const ops = await getOperations(viewer({ id: 1 }));
        const ids = ops.map(o => o.id);
        expect(ids).toContain('unmarked');   // unmarked stays visible
        expect(ids).not.toContain('marked'); // marked op the viewer lacks is dropped
    });

    it('KEEPS a marked op when the viewer holds ALL required markers', async () => {
        h.state.ops = [opRow({ id: 'marked', ownerId: 99, markerIds: [7] })];
        const ops = await getOperations(viewer({ id: 1, markerIds: [7] }));
        expect(ops.map(o => o.id)).toContain('marked');
    });

    it('DROPS an op when the viewer holds SOME but not ALL of its markers', async () => {
        h.state.ops = [opRow({ id: 'multi', ownerId: 99, markerIds: [7, 8] })];
        // Holds 7 but not 8 — must NOT see it (every-marker rule).
        const ops = await getOperations(viewer({ id: 1, markerIds: [7] }));
        expect(ops.map(o => o.id)).not.toContain('multi');
    });

    it('anti-over-restriction: a viewer with NO markers still receives ALL unmarked ops', async () => {
        h.state.ops = [
            opRow({ id: 'u1', ownerId: 99 }),
            opRow({ id: 'u2', ownerId: 99 }),
            opRow({ id: 'u3', ownerId: 99 }),
        ];
        const ops = await getOperations(viewer({ id: 1 }));
        expect(ops.map(o => o.id).sort()).toEqual(['u1', 'u2', 'u3']);
    });

    it('operations:manage BYPASSES the marker filter', async () => {
        h.state.ops = [opRow({ id: 'marked', ownerId: 99, markerIds: [7] })];
        const ops = await getOperations(viewer({ id: 1, perms: ['operations:view', 'operations:manage'] }));
        expect(ops.map(o => o.id)).toContain('marked');
    });

    it('the OWNER sees their own marked op even without the marker', async () => {
        h.state.ops = [opRow({ id: 'mine', ownerId: 1, markerIds: [7] })];
        const ops = await getOperations(viewer({ id: 1 }));
        expect(ops.map(o => o.id)).toContain('mine');
    });
});

// The calendar's Your month (lib/operations/listWindow.ts): the list says how far it reaches, so a count over it is never a
// confident number past a leg that came back full. It is told only to a host-org operations:manage holder, whom the
// projection withholds none of the org's own operations, and only while the list shows no joint operation (ops.ts windowFor).
describe('getOperations — how far the list reaches', () => {
    const closed = (i: number) => ({ ...opRow({ id: `c${i}`, ownerId: 99 }), status: 'Concluded', active_end_time: `2026-0${(i % 9) + 1}-10T20:00:00Z` });
    const manager = () => viewer({ id: 1, perms: ['operations:view', 'operations:manage'] });

    it('short legs vouch for everything: both edges are all', async () => {
        h.state.ops = [opRow({ id: 'u1', ownerId: 99 }), closed(1)];
        const out: { window?: OperationsWindow | null } = {};
        await getOperations(manager(), out);
        expect(out.window).toEqual({ openBefore: 'all', closedFrom: 'all' });
    });

    it('a full closed leg vouches only from its last end; a full open leg only before its last start', async () => {
        const open = Array.from({ length: 200 }, (_, i) => ({ ...opRow({ id: `o${i}`, ownerId: 99 }), scheduled_start: `2026-10-${String((i % 28) + 1).padStart(2, '0')}T20:00:00Z` }));
        h.state.ops = [...open, ...Array.from({ length: 100 }, (_, i) => closed(i))];
        const out: { window?: OperationsWindow | null } = {};
        await getOperations(manager(), out);
        expect(out.window).toEqual({ openBefore: open[199].scheduled_start, closedFrom: closed(99).active_end_time });
    });

    it('a full closed leg whose last row has no end vouches for no closed operation', async () => {
        h.state.ops = [...Array.from({ length: 99 }, (_, i) => closed(i)), { ...closed(99), active_end_time: null }];
        const out: { window?: OperationsWindow | null } = {};
        await getOperations(manager(), out);
        expect(out.window?.closedFrom).toBeNull();
    });

    it('a member without operations:manage is told nothing, even of a short list', async () => {
        h.state.ops = [opRow({ id: 'u1', ownerId: 99 }), closed(1)];
        const out: { window?: OperationsWindow | null } = {};
        const ops = await getOperations(viewer({ id: 1 }), out);
        expect(ops.map((o) => o.id).sort()).toEqual(['c1', 'u1']);
        expect(out.window).toBeNull();
    });

    it('the joint legs never vouch: a manager shown a joint operation is told nothing', async () => {
        // An ally's PIN operation the manager is off the roster of: on their list as its code-only card.
        h.state.ops = [opRow({ id: 'u1', ownerId: 99 }), { ...opRow({ id: 'j1', ownerId: 77 }), organization_id: 'org-ally', is_special: true }];
        h.state.alliedLinks = [{ id: 1, operation_id: 'j1', organization_id: ORG, accepted: true, invited_at: '2026-01-01T00:00:00Z' }];
        const out: { window?: OperationsWindow | null } = {};
        const ops = await getOperations(manager(), out);
        expect(ops.map((o) => o.id)).toContain('j1');
        expect(out.window).toBeNull();
    });
});

// A truncation signal never depends on a row the viewer may not see. The legs are cut before the projection withholds
// anything, so the window is the one place a withheld operation could show through: its existence, how many, and its own
// start or end. The same read with and without each kind of withheld operation, in the leg it sits in, at the edge where it
// would fill that leg, must be byte-identical (the list AND the window).
describe('getOperations — the window never describes an operation the viewer may not read', () => {
    const startAt = (i: number) => new Date(Date.UTC(2026, 11, 1) + i * 3_600_000).toISOString();
    const endAt = (i: number) => new Date(Date.UTC(2026, 10, 20) - i * 86_400_000).toISOString();
    const marker7 = [{ marker: { id: 7, name: 'M7', code: 'M7' } }];
    const openRow = (id: string, i: number, extra: Record<string, unknown> = {}) => ({ ...opRow({ id, ownerId: 99 }), scheduled_start: startAt(i), ...extra });
    const closedRow = (id: string, i: number, extra: Record<string, unknown> = {}) => ({ ...opRow({ id, ownerId: 99 }), status: 'Concluded', active_end_time: endAt(i), ...extra });
    // Withheld from a viewer with clearance 5 and no markers; each sorts last in its leg, so it alone would fill it.
    const withheld: Array<[string, Record<string, unknown>]> = [
        ['an open operation behind a marker', openRow('w-open-marked', 500, { limiting_markers: marker7 })],
        ['an open operation over their clearance', openRow('w-open-clear', 500, { clearance_level: 9 })],
        ['a draft off their roster', openRow('w-draft', 500, { status: 'Planning' })],
        ['a closed operation behind a marker', closedRow('w-closed-marked', 500, { limiting_markers: marker7 })],
        ['a closed operation over their clearance', closedRow('w-closed-clear', 500, { clearance_level: 9 })],
    ];
    const readable = () => [
        ...Array.from({ length: 199 }, (_, i) => openRow(`o${i}`, i)),
        ...Array.from({ length: 99 }, (_, i) => closedRow(`c${i}`, i)),
    ];
    async function read(who: User): Promise<string> {
        const out: { window?: OperationsWindow | null } = {};
        const ops = await getOperations(who, out);
        return JSON.stringify({ ops, window: out.window });
    }

    for (const [label, row] of withheld) {
        it(`a member: ${label} changes nothing`, async () => {
            const member = viewer({ id: 1 });
            h.state.ops = readable();
            const without = await read(member);
            h.state.ops = [...readable(), row];
            expect(await read(member)).toBe(without);
        });

        it(`a manager: ${label}, hosted by an ally on a joint link, changes nothing`, async () => {
            const manager = viewer({ id: 1, perms: ['operations:view', 'operations:manage'] });
            // Enough of them to fill the joint leg they sit in, so a window built on that leg would name the last one's time.
            const isOpen = row.status !== 'Concluded';
            const many = Array.from({ length: isOpen ? 200 : 100 }, (_, i) => ({
                ...row,
                id: `${String(row.id)}-${i}`,
                organization_id: 'org-ally',
                owner_id: 77,
                ...(isOpen ? { scheduled_start: startAt(300 + i) } : { active_end_time: endAt(300 + i) }),
            }));
            h.state.ops = readable();
            const without = await read(manager);
            h.state.ops = [...readable(), ...many];
            h.state.alliedLinks = many.map((r, i) => ({ id: i + 1, operation_id: r.id, organization_id: ORG, accepted: true, invited_at: '2026-01-01T00:00:00Z' }));
            expect(await read(manager)).toBe(without);
        });
    }
});

describe('getOperationById — read-parity marker gate (realtime hydration)', () => {
    it('returns NULL for a marked op the viewer lacks the marker for', async () => {
        h.state.ops = [opRow({ id: 'marked', ownerId: 99, markerIds: [7] })];
        const op = await getOperationById('marked', viewer({ id: 1 }));
        expect(op).toBeNull();
    });

    it('returns the op when the viewer holds the required marker', async () => {
        h.state.ops = [opRow({ id: 'marked', ownerId: 99, markerIds: [7] })];
        const op = await getOperationById('marked', viewer({ id: 1, markerIds: [7] }));
        expect(op).not.toBeNull();
        expect(op?.id).toBe('marked');
    });

    it('returns an UNmarked op to a viewer with no markers (anti-over-restriction)', async () => {
        h.state.ops = [opRow({ id: 'unmarked', ownerId: 99 })];
        const op = await getOperationById('unmarked', viewer({ id: 1 }));
        expect(op?.id).toBe('unmarked');
    });

    it('operations:manage BYPASSES the marker gate by-id', async () => {
        h.state.ops = [opRow({ id: 'marked', ownerId: 99, markerIds: [7] })];
        const op = await getOperationById('marked', viewer({ id: 1, perms: ['operations:view', 'operations:manage'] }));
        expect(op?.id).toBe('marked');
    });

    it('the OWNER sees their own marked op by-id even without the marker', async () => {
        h.state.ops = [opRow({ id: 'mine', ownerId: 1, markerIds: [7] })];
        const op = await getOperationById('mine', viewer({ id: 1 }));
        expect(op?.id).toBe('mine');
    });
});

// =============================================================================
// getFullOperationDetails — clearance/marker read-parity gate (operation:get_details)
// =============================================================================
//
// THE LEAK (HIGH): getFullOperationDetails returns the FULL op bundle (ROE,
// commander notes, comms plan, board, participant roster, etc.). It applied NO
// clearance/marker gate, so a member with operations:view but lacking a required
// marker/clearance could pull — via operation:get_details — a marked op that
// getOperations / getOperationById correctly hide. verifyOperationAccess only
// enforces the ORG boundary, not the per-op clearance/marker membership.
//
// THE FIX (lib/db/ops.ts): getFullOperationDetails grew an OPTIONAL trailing
// `user` arg. When a user is supplied it runs the SAME viewerCanSeeOperation
// predicate the list/by-id paths use and returns null on failure. When OMITTED
// (server-internal reads) it does NOT gate. The second arg is the HOST org,
// required (fail closed), and every handler passes the viewer.
//
// LOAD-BEARING: revert the `if (user && !viewerCanSeeOperation(...)) return null`
// line in getFullOperationDetails and "a viewer lacking the marker gets null"
// flips to the full bundle (RED). The dispatcher-probe test (no user arg) stays
// GREEN either way, proving the fix did NOT break that path.
describe('getFullOperationDetails — clearance/marker gate (operation:get_details)', () => {
    it('returns NULL for a marked op when the viewer lacks the required marker', async () => {
        h.state.ops = [opRow({ id: 'marked', ownerId: 99, markerIds: [7] })];
        const op = await getFullOperationDetails('marked', ORG, viewer({ id: 1 }));
        expect(op).toBeNull();
    });

    it('returns NULL for an over-clearance op the viewer is not cleared for', async () => {
        h.state.ops = [opRow({ id: 'hi', ownerId: 99, clearance: 9 })];
        const op = await getFullOperationDetails('hi', ORG, viewer({ id: 1, clearance: 2 }));
        expect(op).toBeNull();
    });

    it('returns the FULL bundle when the viewer holds the required marker', async () => {
        h.state.ops = [opRow({ id: 'marked', ownerId: 99, markerIds: [7] })];
        const op = await getFullOperationDetails('marked', ORG, viewer({ id: 1, markerIds: [7] }));
        expect(op).not.toBeNull();
        expect(op?.id).toBe('marked');
    });

    it('returns an UNmarked op to a viewer with no markers (anti-over-restriction)', async () => {
        h.state.ops = [opRow({ id: 'unmarked', ownerId: 99 })];
        const op = await getFullOperationDetails('unmarked', ORG, viewer({ id: 1 }));
        expect(op?.id).toBe('unmarked');
    });

    it('operations:manage viewer gets the full bundle for a marked op (BYPASS)', async () => {
        h.state.ops = [opRow({ id: 'marked', ownerId: 99, markerIds: [7] })];
        const op = await getFullOperationDetails('marked', ORG, viewer({ id: 1, perms: ['operations:view', 'operations:manage'] }));
        expect(op?.id).toBe('marked');
    });

    it('the OWNER gets the full bundle for their own marked op even without the marker', async () => {
        h.state.ops = [opRow({ id: 'mine', ownerId: 1, markerIds: [7] })];
        const op = await getFullOperationDetails('mine', ORG, viewer({ id: 1 }));
        expect(op?.id).toBe('mine');
    });

    it('dispatcher-probe path UNBROKEN: NO user arg still returns the bundle for a marked op', async () => {
        // api/services.ts ~line 911 calls getFullOperationDetails(opId, orgId) with
        // NO user, purely to read ownerId for its owner-bypass probe. That ungated
        // call must NOT be gated by the new marker logic.
        h.state.ops = [opRow({ id: 'marked', ownerId: 99, markerIds: [7] })];
        const op = await getFullOperationDetails('marked', ORG);
        expect(op).not.toBeNull();
        expect(op?.id).toBe('marked');
        expect((op as { ownerId?: number } | null)?.ownerId).toBe(99); // the field a server-internal read uses
    });
});

// =============================================================================
// HANDLER read-parity gates — operation:get_alert / get_participant_ships /
// template:from_operation
// =============================================================================
//
// THE GAP (HIGH): three op-content readers bypassed the clearance/marker gate that
// getOperations / getOperationById / getFullOperationDetails now enforce. Each ran
// at most verifyOperationAccess (the ORG boundary) but NOT viewerCanSeeOperation, so
// a member of the host/allied org with operations:view but lacking a marked op's
// marker/clearance could pull:
//   • get_alert            → the op-alert message body for a marked op
//   • get_participant_ships→ the participant fleet roster of a hidden op
//   • template:from_operation → every phase/task/schedule label of a marked op,
//                             cloned into a template
//
// THE FIX (api/actions/operations.ts): each handler now loads the authed user and
// routes through the existing visibility oracle (getOperationById, or
// getFullOperationDetails with a user) and DENIES (null/throw) when it returns
// null — the SAME viewerCanSeeOperation predicate (operations:manage / owner
// bypass built in) the list/by-id paths use. A manage/owner viewer (oracle returns
// the op) succeeds. FAIL-CLOSED: when getUserById returns null on a transient fault
// the handler THROWS rather than silently ungating.
//
// LOAD-BEARING (proven per gap below by the "manage/owner SUCCEEDS vs member DENIED"
// pair driven entirely off the oracle return): if the gate line is reverted so the
// handler ignores the oracle (proceeds regardless), the member-DENIED case flips —
// get_participant_ships reaches getUserShipsByUserIds (ledger > 0) and
// template:from_operation reaches extractTemplatePayloadFromOperation (ledger > 0),
// and get_alert returns the alert body instead of null. The call ledger makes the
// "no op content touched on denial" invariant observable.

const ALERT = { message: 'Strike at 0300', senderName: 'Command', operationId: 'op-1', timestamp: '2026-01-01T00:00:00Z' };
const FULL_OP = { id: 'op-1', ownerId: 99, participants: [{ userId: 1 }, { userId: 2 }] };
// The host org is the caller's (an operation always carries its host org).
const VISIBLE_OP = { id: 'op-1', ownerId: 99, organizationId: ORG };
// A non-null user stand-in — the handler just forwards it to the oracle, which the
// mock controls; its internal shape is irrelevant to the gate decision under test.
const GATE_USER = { id: 1, organizationId: ORG };

beforeEach(() => {
    hdb.state.operationByIdResult = null;
    hdb.state.fullDetailsResult = null;
    hdb.state.alertResult = null;
    hdb.state.userByIdResult = GATE_USER;
    hdb.state.verifyThrows = false;
    hdb.state.fullDetailsScoped = false;
    hdb.state.lastFullDetailsOrgArg = 'unset';
    hdb.state.verifyHostOrg = 'org-1';
    hdb.state.calls = {
        getUserShipsByUserIds: 0,
        extractTemplatePayloadFromOperation: 0,
        getOperationById: 0,
        getFullOperationDetails: 0,
        getUserById: 0,
    };
    hdb.state.gatedFullDetailsWithUser = false;
    hdb.state.gatedOperationByIdWithUser = false;
});

describe('operation:get_alert — parent-op visibility gate', () => {
    const handler = operationActions['operation:get_alert'];

    it('DENIES (null) when the caller cannot see the parent op (marker/clearance)', async () => {
        hdb.state.alertResult = ALERT;          // alert row exists, org gate passed
        hdb.state.operationByIdResult = null;   // but viewer cannot see the parent op
        const out = await handler({ alertId: 'a-1', userId: 1, organizationId: ORG });
        expect(out).toBeNull();
        // load-bearing observable: the gate consulted the visibility oracle.
        expect(hdb.state.calls.getOperationById).toBe(1);
    });

    it('RETURNS the alert when the caller CAN see the parent op (manage/owner or marker held)', async () => {
        hdb.state.alertResult = ALERT;
        hdb.state.operationByIdResult = VISIBLE_OP; // oracle: op is visible
        const out = await handler({ alertId: 'a-1', userId: 1, organizationId: ORG });
        expect(out).toEqual(ALERT);
        // LOAD-BEARING: the gate routed through the visibility oracle WITH the user.
        expect(hdb.state.gatedOperationByIdWithUser).toBe(true);
    });

    it('DENIES (null) when the alert row is gone / org gate failed — no op probe', async () => {
        hdb.state.alertResult = null; // getOperationAlertById already denied/empty
        const out = await handler({ alertId: 'a-1', userId: 1, organizationId: ORG });
        expect(out).toBeNull();
        expect(hdb.state.calls.getOperationById).toBe(0); // short-circuits before the op probe
    });

    it('FAIL-CLOSED: userId present but getUserById→null THROWS (never ungates)', async () => {
        hdb.state.alertResult = ALERT;
        hdb.state.userByIdResult = null; // transient fault
        await expect(handler({ alertId: 'a-1', userId: 1, organizationId: ORG })).rejects.toThrow();
        expect(hdb.state.calls.getOperationById).toBe(0); // denied before the visibility probe
    });
});

describe('operation:get_details — FAIL-CLOSED user load (no silent ungate)', () => {
    const handler = operationActions['operation:get_details'];

    it('THROWS when userId is present but getUserById→null (never releases an ungated bundle)', async () => {
        // Now the handler throws first.
        hdb.state.fullDetailsResult = FULL_OP; // bundle WOULD be released if reached
        hdb.state.userByIdResult = null;       // transient fault / missing user
        await expect(handler({ operationId: 'op-1', userId: 1, organizationId: ORG }))
            .rejects.toThrow();
        // LOAD-BEARING: the bundle read is never reached on the failed user-load.
        expect(hdb.state.calls.getFullOperationDetails).toBe(0);
    });

    it('releases the bundle, gated WITH the user, when getUserById resolves', async () => {
        hdb.state.fullDetailsResult = FULL_OP;
        hdb.state.userByIdResult = GATE_USER;
        const out = await handler({ operationId: 'op-1', userId: 1, organizationId: ORG });
        expect(out).toEqual(FULL_OP);
        expect(hdb.state.gatedFullDetailsWithUser).toBe(true);
    });
});

describe('operation:get_participant_ships — clearance/marker gate', () => {
    const handler = operationActions['operation:get_participant_ships'];

    it('DENIES (no ship data) when the op is hidden from the viewer', async () => {
        hdb.state.fullDetailsResult = null; // getFullOperationDetails gated it out
        await expect(handler({ operationId: 'op-1', userIds: [1, 2], userId: 1, organizationId: ORG }))
            .rejects.toThrow();
        // LOAD-BEARING: the leaf ship read is NEVER reached on denial.
        expect(hdb.state.calls.getUserShipsByUserIds).toBe(0);
    });

    it('SUCCEEDS for a manage/owner viewer (op visible) and returns ship data', async () => {
        hdb.state.fullDetailsResult = FULL_OP; // oracle releases the bundle
        const out = await handler({ operationId: 'op-1', userIds: [1, 2], userId: 1, organizationId: ORG });
        expect(out).toEqual([{ userId: 1, ships: [] }]);
        expect(hdb.state.calls.getUserShipsByUserIds).toBe(1);
        // user was loaded + passed to the gated read.
        expect(hdb.state.calls.getFullOperationDetails).toBe(1);
        // LOAD-BEARING: the gate threaded the user into getFullOperationDetails. If a
        // revert calls getFullOperationDetails(opId) with NO user (ungated), this flips.
        expect(hdb.state.gatedFullDetailsWithUser).toBe(true);
    });

    // The Operations sweep: a userIds that is not a list was a TypeError's 500; it is a malformed ask, 400 in words,
    // refused before the operation is read.
    it.each([['7'], [{ 0: 7 }], [7]])('refuses userIds %j in words before any read', async (userIds) => {
        hdb.state.fullDetailsResult = FULL_OP;
        await expect(handler({ operationId: 'op-1', userIds: userIds as never, userId: 1, organizationId: ORG }))
            .rejects.toMatchObject({ name: 'BadRequest', message: 'Send the members as a list.' });
        expect(hdb.state.calls.getFullOperationDetails).toBe(0);
        expect(hdb.state.calls.getUserShipsByUserIds).toBe(0);
    });

    // The round-3 fix passed the CALLER's organizationId to getFullOperationDetails,
    // which org-scopes its lookup. For a JOINT op owned by the HOST org, an
    // accepted-ally caller (a DIFFERENT org) scoped to zero rows → threw → the allied
    // participant-fleet lookup (this handler's purpose) silently broke. The handler
    // passes the HOST org that verifyOperationAccess named (it accepts an accepted
    // ally); the clearance/marker gate runs with the threaded user.
    //
    // SCOPING-AWARE mock (fullDetailsScoped): releases the op ONLY for the host org.
    // LOAD-BEARING: pass the caller's org in the handler and this test goes RED —
    // the scoped mock returns null → "Operation not found" throws.
    it("ALLIED/joint op: accepted-ally caller (different org) SUCCEEDS — the read is in the HOST org, not the caller's", async () => {
        hdb.state.verifyHostOrg = 'org-host';  // the op is the host's; the caller is ORG, an accepted ally
        hdb.state.fullDetailsScoped = true;
        hdb.state.fullDetailsResult = FULL_OP; // host-owned joint op, viewer is cleared
        const out = await handler({ operationId: 'op-1', userIds: [1, 2], userId: 1, organizationId: ORG });
        expect(out).toEqual([{ userId: 1, ships: [] }]);
        expect(hdb.state.calls.getUserShipsByUserIds).toBe(1);
        // LOAD-BEARING: the handler passed the HOST org, never the caller's.
        expect(hdb.state.lastFullDetailsOrgArg).toBe('org-host');
        // The clearance/marker gate still ran WITH the user.
        expect(hdb.state.gatedFullDetailsWithUser).toBe(true);
        // ...and the hull read is the caller's own org's, never the host's.
        expect(hdb.state.lastShipsArgs?.org).toBe(ORG);
    });

    // An accepted ally guessing sequential raw ids got the host's member and a second ally's guest back with their user
    // id, name and handle. The roster an ally reads names another org's person by guest key only, and the hull read is
    // scoped to the caller's org (getUserShipsByUserIds' rule, tests/fleetServer.test.ts), so a raw id of another org that
    // slips through still names no hull. Undo the org argument (pass the host's) and this goes red.
    it('ALLIED/joint op: an ally guessing raw ids reads only its own org\'s hulls (the read is scoped to the caller\'s org)', async () => {
        hdb.state.verifyHostOrg = 'org-host';
        hdb.state.fullDetailsScoped = true;
        // The roster as the ally reads it: its own member 31 raw, the host's and the second ally's people by guest key.
        hdb.state.fullDetailsResult = { id: 'op-1', ownerId: -5, participants: [{ userId: -11 }, { userId: -21 }, { userId: 31 }] };
        const guesses = Array.from({ length: 40 }, (_, i) => i + 1);
        await handler({ operationId: 'op-1', userIds: [...guesses, -11, -21], userId: 31, organizationId: ORG });
        expect(hdb.state.lastShipsArgs?.org).toBe(ORG);
        // No raw id of another org is on the roster the ally reads, so none of the guesses but its own member's passes.
        expect((hdb.state.lastShipsArgs?.ids as number[]).filter((id) => id > 0)).toEqual([31]);
    });

    it('FAIL-CLOSED: userId present but getUserById→null THROWS, no ship read', async () => {
        hdb.state.fullDetailsResult = FULL_OP;
        hdb.state.userByIdResult = null;
        await expect(handler({ operationId: 'op-1', userIds: [1, 2], userId: 1, organizationId: ORG }))
            .rejects.toThrow();
        expect(hdb.state.calls.getUserShipsByUserIds).toBe(0);
        expect(hdb.state.calls.getFullOperationDetails).toBe(0); // denied before the gated read
    });
});

describe('operation:template:from_operation — org + clearance/marker gate', () => {
    const handler = operationActions['operation:template:from_operation'];

    it('DENIES (throws) when the caller cannot see the op — no template extracted', async () => {
        hdb.state.operationByIdResult = null; // hidden from this viewer
        await expect(handler({ operationId: 'op-1', userId: 1, organizationId: ORG }))
            .rejects.toThrow();
        // LOAD-BEARING: no phase/task/schedule text is read on denial.
        expect(hdb.state.calls.extractTemplatePayloadFromOperation).toBe(0);
    });

    it('DENIES (throws) on a foreign, non-allied op (org boundary) — before any visibility probe', async () => {
        hdb.state.verifyThrows = true;
        await expect(handler({ operationId: 'op-1', userId: 1, organizationId: ORG }))
            .rejects.toThrow();
        expect(hdb.state.calls.getOperationById).toBe(0);
        expect(hdb.state.calls.extractTemplatePayloadFromOperation).toBe(0);
    });

    it('SUCCEEDS for a manage/owner viewer (op visible) and extracts the payload', async () => {
        hdb.state.operationByIdResult = VISIBLE_OP;
        const out = await handler({ operationId: 'op-1', userId: 1, organizationId: ORG });
        expect(out).toEqual({ phases: [] });
        expect(hdb.state.calls.extractTemplatePayloadFromOperation).toBe(1);
        // LOAD-BEARING: the visibility gate ran (with the user) BEFORE extraction.
        expect(hdb.state.gatedOperationByIdWithUser).toBe(true);
    });

    it('FAIL-CLOSED: userId present but getUserById→null THROWS, no extraction', async () => {
        hdb.state.operationByIdResult = VISIBLE_OP;
        hdb.state.userByIdResult = null;
        await expect(handler({ operationId: 'op-1', userId: 1, organizationId: ORG }))
            .rejects.toThrow();
        expect(hdb.state.calls.extractTemplatePayloadFromOperation).toBe(0);
    });
});

// =============================================================================
// operation:board_admit — clearance/marker read-parity gate
// =============================================================================
// The board's stream (GET /api/live/board/<op>) carries full tactical-element
// content (broadcastBoardAdd/Update ship element/changes) to the viewers this
// action admits, so it is a parallel READ path to the board. It mirrors
// get_alert/template:from_operation: verifyOperationAccess (org/ally), then
// loadGateUserOrThrow + getOperationById(op, user) (viewerCanSeeOperation).
describe('operation:board_admit — clearance/marker read-parity gate', () => {
    const handler = operationActions['operation:board_admit'];

    it('DENIES (throws) when the caller cannot see the op — never admitted', async () => {
        hdb.state.operationByIdResult = null; // hidden from this viewer (marker/clearance)
        await expect(handler({ operationId: 'op-1', userId: 1, organizationId: ORG }))
            .rejects.toThrow();
    });

    it('DENIES (throws) on a foreign, non-allied op (org boundary) — before any visibility probe', async () => {
        hdb.state.verifyThrows = true;
        await expect(handler({ operationId: 'op-1', userId: 1, organizationId: ORG }))
            .rejects.toThrow();
        expect(hdb.state.calls.getOperationById).toBe(0);
    });

    it('ADMITS a viewer who CAN see the op (gated WITH the user), naming no channel', async () => {
        hdb.state.operationByIdResult = VISIBLE_OP;
        const out = await handler({ operationId: 'op-1', userId: 1, organizationId: ORG });
        expect(out).toEqual({ admitted: true });
        // LOAD-BEARING: the visibility oracle ran WITH the user. Revert to the
        // org-only handler (no getOperationById gate) and this flips.
        expect(hdb.state.gatedOperationByIdWithUser).toBe(true);
    });

    it('FAIL-CLOSED: userId present but getUserById→null THROWS, never admitted', async () => {
        hdb.state.operationByIdResult = VISIBLE_OP;
        hdb.state.userByIdResult = null;
        await expect(handler({ operationId: 'op-1', userId: 1, organizationId: ORG }))
            .rejects.toThrow();
    });

    it('operation:get_board_channel is gone: no handler', () => {
        expect(Object.hasOwn(operationActions, 'operation:get_board_channel')).toBe(false);
    });
});

// =============================================================================
// OPERATION EGRESS LEAKS — restricted→generic
// =============================================================================
//
// Two PUSH/EGRESS paths shipped restricted-op content to recipients WITHOUT a
// per-recipient clearance/marker filter, bypassing the in-app viewerCanSeeOperation
// gate. RESTRICTED := clearance_level > 0 OR any limiting marker (the same
// dimensions viewerCanSeeOperation gates on). Both are fixed with the SAME
// restricted→generic pattern intel:create_bulletin uses: when restricted, emit a
// GENERIC notification with NO sensitive body, so cleared recipients open the
// dashboard and fetch via the gated path.
//
//   Fix 1 — Discord announcement embed (api/actions/operations.ts
//           buildAnnouncementEmbedInput → lib/discord.ts
//           buildOperationAnnouncementEmbed): the embed posts to a GENERAL channel
//           with no clearance filtering, yet carried the full briefing + clearance
//           label + location + unit. Restricted → generic embed (op name + a single
//           "open the dashboard" line, nothing else).
//   Fix 2 — operation:broadcast_alert push (lib/db/ops.ts broadcastOperationAlert):
//           the realtime payload is correctly id-only and re-gated on fetch-back,
//           but the web-PUSH fanned the RAW alert body to every participant with no
//           clearance filter. Restricted → generic push body, no raw message.

describe('Fix 1 — operation announcement embed: restricted → generic', () => {
    const createHandler = operationActions['operation:create'];
    const updateHandler = operationActions['operation:update'];

    beforeEach(() => {
        hdisc.posted.length = 0;
        hdisc.edited.length = 0;
        hdb.state.embedOp = null;
        hdb.state.embedMarkerCount = 0;
        hdb.state.createOperationResult = { id: 'op-1' };
    });

    // The op row buildAnnouncementEmbedInput reads. Sensitive fields are always
    // populated so the only thing keeping them OUT of the embed is the restricted
    // branch in buildOperationAnnouncementEmbed.
    const SENSITIVE_OP = (clearance: number): Record<string, unknown> => ({
        id: 'op-1',
        name: 'Operation Nightfall',
        description: 'SECRET BRIEFING: strike the depot at 0300, ROE attached.',
        type: 'Combat',
        scheduled_start: null,
        scheduled_end: null,
        clearance_level: clearance,
        unit_id: 1,
        location_id: 1,
        location_text: 'Hidden Staging Point Delta',
        // The channel create saved on the draft; no message yet (the publish posts it).
        discord_announcement_channel_id: 'chan-1',
        discord_announcement_message_id: null,
    });

    // Renders the REAL embed from the input the handler handed the poster — the
    // assertion is over the exact bytes that would ship to the general channel.
    const renderPosted = () => {
        expect(hdisc.posted.length).toBe(1);
        return buildOperationAnnouncementEmbed(hdisc.posted[0].input as any);
    };
    const embedText = (embed: any) =>
        JSON.stringify({ title: embed.title, description: embed.description, fields: embed.fields });

    // Create makes a DRAFT, and a draft posts nothing; the announcement goes out when the
    // operation is published (here, created with `publish`).
    it('create: a DRAFT posts no announcement at all', async () => {
        hdb.state.embedOp = SENSITIVE_OP(0);
        await createHandler({
            name: 'Operation Nightfall',
            organizationId: ORG,
            userId: 1,
            postDiscordAnnouncement: true,
            discordAnnouncementChannelId: 'chan-1',
        });
        expect(hdisc.posted).toHaveLength(0);
    });

    it('create: a CLEARANCE-restricted op posts a GENERIC embed — no briefing/clearance/location/unit', async () => {
        hdb.state.embedOp = SENSITIVE_OP(5); // clearance > 0 → restricted
        await createHandler({
            name: 'Operation Nightfall',
            organizationId: ORG,
            userId: 1,
            publish: true,
            postDiscordAnnouncement: true,
            discordAnnouncementChannelId: 'chan-1',
        });
        const embed = renderPosted();
        expect(hdisc.posted[0].input.restricted).toBe(true);
        // The generic line is present; the sensitive content is NOT.
        expect(embed.description).toBe('A restricted operation was posted. Open the dashboard to view.');
        const blob = embedText(embed);
        expect(blob).not.toContain('SECRET BRIEFING');          // no briefing/description
        expect(blob).not.toContain('Hidden Staging Point Delta'); // no location
        expect(blob).not.toContain('Clearance');                // no clearance LABEL field
        expect(blob).not.toContain('Top Secret');               // no clearance name
        expect(blob).not.toContain('Unit');                     // no unit field
    });

    it('create: a MARKER-restricted op (clearance 0, markered) ALSO posts a GENERIC embed', async () => {
        hdb.state.embedOp = SENSITIVE_OP(0); // level 0 ...
        hdb.state.embedMarkerCount = 1;      // ... but carries a limiting marker → restricted
        await createHandler({
            name: 'Operation Nightfall',
            organizationId: ORG,
            userId: 1,
            publish: true,
            postDiscordAnnouncement: true,
            discordAnnouncementChannelId: 'chan-1',
        });
        const embed = renderPosted();
        expect(hdisc.posted[0].input.restricted).toBe(true);
        expect(embedText(embed)).not.toContain('SECRET BRIEFING');
    });

    it('create: an UNRESTRICTED op (level 0, no markers) posts the FULL embed', async () => {
        hdb.state.embedOp = SENSITIVE_OP(0); // level 0
        hdb.state.embedMarkerCount = 0;      // no markers → NOT restricted
        await createHandler({
            name: 'Operation Nightfall',
            organizationId: ORG,
            userId: 1,
            publish: true,
            postDiscordAnnouncement: true,
            discordAnnouncementChannelId: 'chan-1',
        });
        const embed = renderPosted();
        expect(hdisc.posted[0].input.restricted).toBe(false);
        // Full embed carries the real briefing + location.
        const blob = embedText(embed);
        expect(blob).toContain('SECRET BRIEFING');
        expect(blob).toContain('Hidden Staging Point Delta');
    });

    // The channel goes into the address the org's bot posts to, so a repost takes a Discord id or nothing.
    it('repost: a channel that is not a Discord id is refused in words, and nothing is posted or deleted', async () => {
        hdb.state.embedOp = { ...SENSITIVE_OP(0), discord_announcement_channel_id: '444444444444444444', discord_announcement_message_id: null, organization_id: ORG };
        const repost = operationActions['operation:repost_announcement'] as unknown as (p: Record<string, unknown>) => Promise<unknown>;
        (hdb.state as { writeStatus?: string }).writeStatus = 'Scheduled';
        for (const channelId of ['..', '../../guilds/1', '444444444444444444/messages', { a: 1 }]) {
            await expect(repost({ operationId: 'op-1', channelId, userId: 1, organizationId: ORG }), JSON.stringify(channelId)).rejects.toThrow('Invalid Discord ID for the announcement channel');
        }
        expect(hdisc.posted).toHaveLength(0);
        await repost({ operationId: 'op-1', channelId: ' 555555555555555555 ', userId: 1, organizationId: ORG });
        expect(hdisc.posted).toHaveLength(1);
        delete (hdb.state as { writeStatus?: string }).writeStatus;
    });

    it('update: editing a restricted op with a linked announcement edits a GENERIC embed', async () => {
        // The op already has a linked Discord announcement message; the update path
        // reads discord_announcement_* off the row, then edits the embed in place.
        hdb.state.embedOp = {
            ...SENSITIVE_OP(7),
            discord_announcement_channel_id: 'chan-1',
            discord_announcement_message_id: 'msg-1',
            organization_id: ORG,
        };
        await updateHandler({
            operationId: 'op-1',
            updates: { description: 'SECRET BRIEFING: strike the depot at 0300, ROE attached.' },
            userId: 1,
            organizationId: ORG,
        });
        expect(hdisc.edited.length).toBe(1);
        expect(hdisc.edited[0].input.restricted).toBe(true);
        const embed = buildOperationAnnouncementEmbed(hdisc.edited[0].input as any);
        const blob = embedText(embed);
        expect(blob).not.toContain('SECRET BRIEFING');
        expect(blob).not.toContain('Hidden Staging Point Delta');
        expect(blob).not.toContain('Top Secret');
    });
});

describe('Fix 2 — broadcastOperationAlert push: restricted → generic body', () => {
    // Drive the REAL lib/db/ops.ts broadcastOperationAlert (NOT the handler — the
    // handler routes through the mocked barrel; the gate lives in the real fn). It
    // uses the h.supabaseStub (via supabaseServer mock) for the op/marker/participant
    // reads and the mocked ../lib/push.js to capture the push payload.
    const RAW = 'Strike the depot at grid 4471 — ROE: weapons free';

    beforeEach(() => {
        hpush.calls.length = 0;
        h.state.ops = [];
        h.state.participants = [{ operation_id: 'op-1', user_id: 1 }, { operation_id: 'op-1', user_id: 2 }];
        // The push goes only to participants who are live members of the host org.
        h.state.users = [{ id: 1, organization_id: ORG, role_id: 5, deleted_at: null }, { id: 2, organization_id: ORG, role_id: 5, deleted_at: null }];
        h.state.opMarkers = [];
        h.state.opsProbeErrors = false;
        h.state.markerProbeErrors = false;
    });

    it('RESTRICTED (clearance > 0): the push body is GENERIC — no raw message', async () => {
        h.state.ops = [{ id: 'op-1', organization_id: ORG, clearance_level: 5 }];
        await broadcastOperationAlert('op-1', RAW, ORG, 'Commander');
        expect(hpush.calls.length).toBe(1);
        const { payload } = hpush.calls[0];
        expect(payload.body).toBe('An alert was posted. Open the dashboard to view.');
        expect(payload.body).not.toContain('Strike the depot');
        expect(payload.title).toBe('Operation alert');
    });

    it('RESTRICTED (marker, clearance 0): the push body is GENERIC — no raw message', async () => {
        h.state.ops = [{ id: 'op-1', organization_id: ORG, clearance_level: 0 }];
        h.state.opMarkers = [{ operation_id: 'op-1', marker_id: 7 }]; // limiting marker → restricted
        await broadcastOperationAlert('op-1', RAW, ORG, 'Commander');
        expect(hpush.calls.length).toBe(1);
        expect(hpush.calls[0].payload.body).toBe('An alert was posted. Open the dashboard to view.');
        expect(hpush.calls[0].payload.body).not.toContain('Strike the depot');
    });

    it('UNRESTRICTED (level 0, no markers): the push body is the REAL message', async () => {
        h.state.ops = [{ id: 'op-1', organization_id: ORG, clearance_level: 0 }];
        h.state.opMarkers = [];
        await broadcastOperationAlert('op-1', RAW, ORG, 'Commander');
        expect(hpush.calls.length).toBe(1);
        expect(hpush.calls[0].payload.body).toBe(RAW);
        expect(hpush.calls[0].payload.title).toBe('Operations Alert');
    });

    // FAIL-CLOSED: supabase-js resolves { data:null, error } instead of throwing, so an
    // UNREAD error on either probe would collapse a restricted op to "unrestricted" and
    // leak the raw alert body. operationIsRestricted now captures `error` on both probes
    // and treats either as RESTRICTED. Load-bearing: drop the `if (opErr) return true` /
    // `if (markerErr) return true` and these go RED (the raw RAW body reappears).
    it('FAIL-CLOSED: a transient error on the CLEARANCE probe → GENERIC body (no raw leak)', async () => {
        h.state.ops = [{ id: 'op-1', organization_id: ORG, clearance_level: 5 }]; // would be restricted anyway, but the probe errors first
        h.state.opsProbeErrors = true;
        await broadcastOperationAlert('op-1', RAW, ORG, 'Commander');
        expect(hpush.calls.length).toBe(1);
        expect(hpush.calls[0].payload.body).toBe('An alert was posted. Open the dashboard to view.');
        expect(hpush.calls[0].payload.body).not.toContain('Strike the depot');
    });

    it('FAIL-CLOSED: a level-0 op whose MARKER probe errors → GENERIC body (no raw leak)', async () => {
        // clearance_level 0 passes the clearance short-circuit, so restrictedness hinges
        // entirely on the marker probe — which errors. Must fail closed, not open.
        h.state.ops = [{ id: 'op-1', organization_id: ORG, clearance_level: 0 }];
        h.state.markerProbeErrors = true;
        await broadcastOperationAlert('op-1', RAW, ORG, 'Commander');
        expect(hpush.calls.length).toBe(1);
        expect(hpush.calls[0].payload.body).toBe('An alert was posted. Open the dashboard to view.');
        expect(hpush.calls[0].payload.body).not.toContain('Strike the depot');
    });
});
