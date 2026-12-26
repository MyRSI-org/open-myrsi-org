// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// Deleting old records (lib/db/purge.ts).
//
// The purge is the console's one irreversible bulk act. What this file holds it to, against the row-store fake
// (tests/fixtures/consoleDb.ts) so the REAL filters run:
//   - BOUNDS: a target from the five and an age window from the fixed list — never 0, never negative, never a
//     string; at most PURGE_MAX_ROWS a purge;
//   - CLOSED ONLY: a request is a candidate only once it is closed; an open one is never counted and never deleted,
//     however old — and the delete re-applies the rule, so one re-opened after the count stays;
//   - THE PHRASE carries the number the server counts AT THE CONFIRM: a stale phrase is refused 409 STALE_PREVIEW
//     with the new count and phrase, and rows that arrive between the count and the read are refused the same way;
//   - THE RECORD: one audit line with ids and counts only, the other holders told (fyi, permission audience, the
//     actor left out), one id-less signal per target — and a delete that stops half way says how many went;
//   - THE RESETS: the same typed live count, re-counted, audited.
// =============================================================================

import type { ConsoleDb, Row } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({
    db: null as unknown as ConsoleDb,
    audits: [] as Array<Record<string, unknown>>,
    notices: [] as Array<Record<string, unknown>>,
    resolved: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? (name: string) => ({ httpSend: async (event: string, payload: unknown) => { h.db.broadcasts.push({ channel: name, event, payload }); return { success: true }; } })
            : k === 'removeChannel' ? () => undefined : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async (input: Record<string, unknown>) => { h.resolved.push(input); return 1; }),
}));
import { makeConsoleDb } from './fixtures/consoleDb';
import {
    previewPurge, runPurge, purgeArgs, announcePurge, purgeAuditWords,
    PURGE_OVER_LIMIT, PURGE_STALE_WORDS, PURGE_UNREADABLE,
} from '../lib/db/purge';
import { PURGE_TARGETS, PURGE_TARGET_IDS, PURGE_WINDOWS_DAYS, PURGE_MAX_ROWS, purgePhrase, purgeTarget } from '../lib/console/purgeTargets';
import { TERMINAL_REQUEST_STATUSES, ACTIVE_REQUEST_STATUSES } from '../lib/requestStates';
import { RenderableDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const NOW = Date.UTC(2026, 9, 3, 12, 0, 0);
const OLD = new Date(NOW - 400 * 86_400_000).toISOString();
const RECENT = new Date(NOW - 10 * 86_400_000).toISOString();
const ACTOR = 7;
/** Who may reset a module: the purge permission AND admin:config:roles. */

const req = (id: number, org: string, status: string, created_at: string): Row => ({ id, organization_id: org, status, created_at, service_type: 'Rescue' });

function seed(extra: Record<string, Row[]> = {}) {
    h.db = makeConsoleDb({
        service_requests: [
            // closed, old, this org: the only candidates
            ...TERMINAL_REQUEST_STATUSES.map((s, i) => req(100 + i, ORG, s, OLD)),
            // open and old: never a candidate
            ...ACTIVE_REQUEST_STATUSES.map((s, i) => req(200 + i, ORG, s, OLD)),
            // closed but recent
            req(300, ORG, TERMINAL_REQUEST_STATUSES[0], RECENT),
            // closed and old, another org
            req(400, OTHER, TERMINAL_REQUEST_STATUSES[0], OLD),
        ],
        status_history: [{ id: 1, request_id: 100, organization_id: ORG }, { id: 2, request_id: 101, organization_id: ORG }],
        request_responders: [],
        ...extra,
    });
}

const CLOSED_OLD = TERMINAL_REQUEST_STATUSES.length;

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.db.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.audits = [];
    h.notices = [];
    h.resolved = [];
    seed();
});

const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };

describe('bounds — a target from the five and a window from the list, nothing else', () => {
    it('refuses an unknown target and every window off the list, in words', () => {
        expect(() => purgeArgs('users', 90)).toThrow('Choose what to delete.');
        expect(() => purgeArgs(undefined, 90)).toThrow('Choose what to delete.');
        for (const days of [0, -1, -30, 1, 29, 45, 731, 90.5, '90', null, undefined, Number.NaN, Infinity]) {
            expect(() => purgeArgs('requests', days), String(days)).toThrow('Choose how old: 30, 90, 180, 365 or 730 days.');
        }
        for (const t of PURGE_TARGET_IDS) for (const d of PURGE_WINDOWS_DAYS) expect(purgeArgs(t, d)).toEqual({ target: t, olderThanDays: d });
    });

    it('the window list has a 30-day floor, and the targets are the five the page draws', () => {
        expect(Math.min(...PURGE_WINDOWS_DAYS)).toBe(30);
        expect(PURGE_TARGETS.map((t) => t.id)).toEqual(['operations', 'requests', 'warrants', 'intel', 'applications']);
    });

    it('a preview or a confirm with a window off the list reads nothing and deletes nothing', async () => {
        expect(await caught(previewPurge(ORG, 'requests', 0, NOW))).toBeInstanceOf(Error);
        expect(await caught(runPurge(ORG, ACTOR, 'requests', -5, 'PURGE 0 REQUESTS', NOW))).toBeInstanceOf(Error);
        expect(h.db.calls).toEqual([]);
    });

    it('fails closed without an org', async () => {
        await expect(previewPurge('', 'requests', 90, NOW)).rejects.toThrow('organizationId is required');
        await expect(runPurge('', ACTOR, 'requests', 90, 'PURGE 1 REQUESTS', NOW)).rejects.toThrow('organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

describe('closed only — an open request is never a candidate', () => {
    it('the preview counts the closed, old requests of this org — not the open ones, the recent one or another org\'s', async () => {
        const p = await previewPurge(ORG, 'requests', 90, NOW);
        expect(p.count).toBe(CLOSED_OLD);
        expect(p.phrase).toBe(`PURGE ${CLOSED_OLD} REQUESTS`);
        expect(p.overLimit).toBe(false);
        expect(p.cascade).toEqual([
            { table: 'status_history', words: 'status updates and notes', count: 2 },
            { table: 'request_responders', words: 'responder records', count: 0 },
        ]);
        expect(p.survives).toEqual([...purgeTarget('requests').survives]);
        expect(h.db.writes()).toEqual([]);
    });

    it('the confirm deletes exactly those; every open request survives, however old', async () => {
        const r = await runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW);
        expect(r).toEqual({ target: 'requests', olderThanDays: 90, confirmed: CLOSED_OLD, deleted: CLOSED_OLD });
        const left = h.db.rows('service_requests').map((x) => x.id).sort((a, b) => Number(a) - Number(b));
        expect(left).toEqual([...ACTIVE_REQUEST_STATUSES.map((_, i) => 200 + i), 300, 400]);
    });

    it('a request re-opened between the count and the delete is left alone (the delete re-applies the rule)', async () => {
        h.db.beforeWrite = (call) => {
            if (call.table === 'service_requests' && call.verb === 'delete') {
                const r = h.db.rows('service_requests').find((x) => x.id === 100);
                if (r) r.status = ACTIVE_REQUEST_STATUSES[0];
            }
        };
        const r = await runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW);
        expect(r.confirmed).toBe(CLOSED_OLD);
        expect(r.deleted).toBe(CLOSED_OLD - 1);
        expect(h.db.rows('service_requests').some((x) => x.id === 100)).toBe(true);
    });

    it('every delete statement carries the org, the cut-off and the closed-status rule', async () => {
        await runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW);
        const deletes = h.db.writes('service_requests').filter((c) => c.verb === 'delete');
        expect(deletes.length).toBeGreaterThan(0);
        for (const d of deletes) {
            expect(d.preds).toEqual(expect.arrayContaining([
                { op: 'eq', col: 'organization_id', val: ORG },
                { op: 'in', col: 'status', val: [...TERMINAL_REQUEST_STATUSES] },
                expect.objectContaining({ op: 'lt', col: 'created_at' }),
                expect.objectContaining({ op: 'in', col: 'id' }),
            ]));
        }
    });
});

describe('A request that earned aUEC is kept, so a fee line never names a purged request', () => {
    it('a completed old request with aUEC earned and its fee on the desk survives the preview and the run; one that earned 0 still goes', async () => {
        const [success] = TERMINAL_REQUEST_STATUSES;
        seed({ treasury_ledger_entries: [{ id: 9001, organization_id: ORG, source: 'request', source_id: 'request:100', status: 'receivable', amount: 12_000 }] });
        const rows = h.db.rows('service_requests');
        const earned = rows.find((r) => r.id === 100) as Row;
        expect(earned.status).toBe(success);
        earned.uec_earned = 12_000;
        (rows.find((r) => r.id === 101) as Row).uec_earned = 0;
        const p = await previewPurge(ORG, 'requests', 90, NOW);
        expect(p.count).toBe(CLOSED_OLD - 1);
        const r = await runPurge(ORG, ACTOR, 'requests', 90, p.phrase, NOW);
        expect(r.deleted).toBe(CLOSED_OLD - 1);
        const left = h.db.rows('service_requests').map((x) => x.id);
        expect(left).toContain(100);
        expect(left).not.toContain(101);
        expect(h.db.rows('treasury_ledger_entries')).toHaveLength(1);
        expect(purgeTarget('requests').rule).toContain('one that earned aUEC, is never deleted');
    });
});

describe('the phrase holds the number counted at the confirm', () => {
    it('a phrase with another number, another noun, another case or none is refused 409 STALE_PREVIEW; nothing is deleted', async () => {
        for (const phrase of [`PURGE ${CLOSED_OLD + 1} REQUESTS`, `PURGE ${CLOSED_OLD} OPS`, `purge ${CLOSED_OLD} requests`, '', undefined, CLOSED_OLD]) {
            const e = await caught(runPurge(ORG, ACTOR, 'requests', 90, phrase, NOW));
            expect(e, String(phrase)).toBeInstanceOf(RenderableDenial);
            expect((e as RenderableDenial).message).toBe(PURGE_STALE_WORDS);
            expect(e).toMatchObject({ clientCode: 'STALE_PREVIEW', httpStatus: 409, clientData: { count: CLOSED_OLD, phrase: `PURGE ${CLOSED_OLD} REQUESTS` } });
        }
        expect(h.db.writes()).toEqual([]);
        expect(h.audits.filter((a) => a.event === 'admin.data.purged')).toEqual([]);
        expect(h.notices).toEqual([]);
    });

    it('surrounding spaces are forgiven, nothing else', async () => {
        const r = await runPurge(ORG, ACTOR, 'requests', 90, `  PURGE ${CLOSED_OLD} REQUESTS \n`, NOW);
        expect(r.deleted).toBe(CLOSED_OLD);
    });

    it('a row that became eligible after the preview makes the old phrase stale: refused with the new count', async () => {
        const p = await previewPurge(ORG, 'requests', 90, NOW);
        h.db.rows('service_requests').push(req(500, ORG, TERMINAL_REQUEST_STATUSES[0], OLD));
        const e = await caught(runPurge(ORG, ACTOR, 'requests', 90, p.phrase, NOW));
        expect(e).toMatchObject({ clientCode: 'STALE_PREVIEW', httpStatus: 409, clientData: { count: CLOSED_OLD + 1, phrase: `PURGE ${CLOSED_OLD + 1} REQUESTS` } });
        expect(h.db.rows('service_requests')).toHaveLength(TERMINAL_REQUEST_STATUSES.length + ACTIVE_REQUEST_STATUSES.length + 3);
    });

    it('rows that arrive between the confirm count and the id read are refused the same way (never a bigger delete than confirmed)', async () => {
        let heads = 0;
        h.db.beforeRead = (call) => {
            if (call.table === 'service_requests' && call.head && ++heads === 2) h.db.rows('service_requests').push(req(501, ORG, TERMINAL_REQUEST_STATUSES[1], OLD));
        };
        const e = await caught(runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW));
        expect(e).toMatchObject({ clientCode: 'STALE_PREVIEW', httpStatus: 409, clientData: { count: CLOSED_OLD + 1 } });
        expect(h.db.writes()).toEqual([]);
    });

    it('a count that cannot be read refuses in words; nothing is deleted', async () => {
        h.db.fail = (call) => (call.table === 'service_requests' && call.head ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        await expect(runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW)).rejects.toThrow(PURGE_UNREADABLE);
        await expect(previewPurge(ORG, 'requests', 90, NOW)).rejects.toThrow(PURGE_UNREADABLE);
        expect(h.db.writes()).toEqual([]);
    });
});

describe('at most PURGE_MAX_ROWS a purge', () => {
    it('a count over the limit is said in the preview and refused at the confirm, before any id is read', async () => {
        const many: Row[] = [];
        for (let i = 0; i <= PURGE_MAX_ROWS; i++) many.push(req(10_000 + i, ORG, TERMINAL_REQUEST_STATUSES[0], OLD));
        h.db.rows('service_requests').push(...many);
        const p = await previewPurge(ORG, 'requests', 90, NOW);
        expect(p.count).toBe(PURGE_MAX_ROWS + 1 + CLOSED_OLD);
        expect(p.overLimit).toBe(true);
        const before = h.db.calls.length;
        await expect(runPurge(ORG, ACTOR, 'requests', 90, p.phrase, NOW)).rejects.toThrow(PURGE_OVER_LIMIT);
        const confirmCalls = h.db.calls.slice(before);
        expect(confirmCalls.every((c) => c.verb === 'select' && c.head)).toBe(true);
        expect(h.db.writes()).toEqual([]);
    });

    it('over the limit is said before the phrase is judged: a stale phrase never gets a new phrase to type for a purge that cannot run', async () => {
        const many: Row[] = [];
        for (let i = 0; i <= PURGE_MAX_ROWS; i++) many.push(req(10_000 + i, ORG, TERMINAL_REQUEST_STATUSES[0], OLD));
        h.db.rows('service_requests').push(...many);
        await expect(runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW)).rejects.toThrow(PURGE_OVER_LIMIT);
        expect(h.db.writes()).toEqual([]);
    });
});

describe('the record: one audit line, the other holders told, one signal', () => {
    it('files exactly the org, the actor id, the target, the window and the two counts — no row, no id list, no content', async () => {
        await runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW);
        const purged = h.audits.filter((a) => a.event === 'admin.data.purged');
        expect(purged).toEqual([{
            event: 'admin.data.purged', outcome: 'allowed', organizationId: ORG, actorUserId: ACTOR,
            target: 'requests', olderThanDays: 90, confirmed: CLOSED_OLD, deleted: CLOSED_OLD,
        }]);
    });

    it("files one signed line in the org's audit log with the count, and no row, id list or reason", async () => {
        await runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW);
        expect(h.db.rows('org_audit_log').map((r) => ({ ...r, id: undefined, created_at: undefined }))).toEqual([{
            id: undefined, created_at: undefined, organization_id: ORG, actor_kind: 'member', actor_user_id: ACTOR,
            action: 'platform.data.purged', target_kind: null, target_id: null,
            detail: `purged ${CLOSED_OLD.toLocaleString('en-GB')} service requests older than 90 days`,
        }]);
    });

    it('a line that cannot be filed never undoes or refuses the purge', async () => {
        h.db.fail = (call) => (call.table === 'org_audit_log' ? { code: '57014', message: 'timeout' } : null);
        const r = await runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW);
        expect(r).toMatchObject({ confirmed: CLOSED_OLD, deleted: CLOSED_OLD });
        expect(h.db.rows('org_audit_log')).toEqual([]);
    });

    it('records a reader of the log may not all see say no count, finished or not (the log is not judged by level, caveat or case access)', () => {
        expect(purgeAuditWords('intel', 365, 40, 40)).toBe('purged intel reports older than 365 days that they could read');
        expect(purgeAuditWords('warrants', 365, 40, 40)).toBe('purged closed advisories older than 365 days that they could read');
        // An operation above a reader's clearance or caveats, and a rejected application their case access withholds.
        for (const [deleted, confirmed] of [[3, 3], [0, 0], [12, 20], [0, 5]]) {
            expect(purgeAuditWords('operations', 365, deleted, confirmed)).toBe('purged concluded ops older than 365 days');
            expect(purgeAuditWords('applications', 180, deleted, confirmed)).toBe('purged rejected applications older than 180 days');
            expect(purgeAuditWords('intel', 365, deleted, confirmed)).toBe('purged intel reports older than 365 days that they could read');
        }
        // A service request is counted, as the canvas draws the line.
        expect(purgeAuditWords('requests', 90, 1847, 1847)).toBe('purged 1,847 service requests older than 90 days');
        expect(purgeAuditWords('requests', 90, 12, 20)).toBe('purged 12 of 20 service requests older than 90 days; the rest are still there');
    });

    it('tells the other admin:data:purge holders what went (fyi, generic words, never pushed, the actor left out)', async () => {
        await runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW);
        // What went, by target and window — never "to see what", which pointed at a page with no record.
        expect(h.notices).toEqual([expect.objectContaining({
            organizationId: ORG, to: { permission: 'admin:data:purge' }, kind: 'fyi', category: 'org_business',
            title: 'Old records were deleted', body: 'Service requests older than 90 days.', link: 'admin', push: false, excludeUserIds: [ACTOR],
        })]);
    });

    it('sends one id-less request_update on the org base channel', async () => {
        await runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW);
        expect(h.db.broadcasts).toEqual([{ channel: `db-changes-${ORG}`, event: 'request_update', payload: {} }]);
    });

    it('nothing deleted: no notice and no signal, but the line is still filed', async () => {
        const r = await runPurge(ORG, ACTOR, 'requests', 30, 'PURGE 0 REQUESTS', Date.parse(OLD) + 86_400_000);
        expect(r).toMatchObject({ confirmed: 0, deleted: 0 });
        expect(h.notices).toEqual([]);
        expect(h.db.broadcasts).toEqual([]);
        expect(h.audits.filter((a) => a.event === 'admin.data.purged')).toHaveLength(1);
    });

    it('a delete that stops half way says how many went, and the line says partial', async () => {
        const many: Row[] = [];
        for (let i = 0; i < 150; i++) many.push(req(20_000 + i, ORG, TERMINAL_REQUEST_STATUSES[0], OLD));
        h.db.rows('service_requests').push(...many);
        const total = CLOSED_OLD + 150;
        let deletes = 0;
        h.db.fail = (call) => (call.table === 'service_requests' && call.verb === 'delete' && ++deletes === 2 ? { code: '57014', message: 'timeout' } : null);
        await expect(runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${total} REQUESTS`, NOW))
            .rejects.toThrow(`100 of ${total} were deleted; the rest could not be. Nothing else changed. Try again.`);
        expect(h.audits.filter((a) => a.event === 'admin.data.purged')).toEqual([expect.objectContaining({ outcome: 'partial', confirmed: total, deleted: 100 })]);
    });

    it('each target signals on its own literal event, the one its target row names', () => {
        for (const t of PURGE_TARGET_IDS) {
            h.db.broadcasts = [];
            announcePurge(ORG, t);
            expect(h.db.broadcasts.map((b) => b.event), t).toEqual([purgeTarget(t).event]);
        }
    });
});

describe("each target's rule", () => {
    const base = { organization_id: ORG, created_at: OLD };
    it('operations: concluded, and settled or moneyless — an unsettled op with money stays', async () => {
        seed({
            operations: [
                { id: 'a0000000-0000-4000-8000-000000000001', ...base, status: 'Concluded', settle_ready_at: null, settled_at: null, total_uec: 500, total_costs: 0, name: 'a' },
                { id: 'a0000000-0000-4000-8000-000000000002', ...base, status: 'Concluded', settle_ready_at: OLD, settled_at: OLD, total_uec: 500, total_costs: 0, name: 'b' },
                { id: 'a0000000-0000-4000-8000-000000000003', ...base, status: 'Concluded', settle_ready_at: OLD, settled_at: null, total_uec: null, total_costs: 0, name: 'c' },
                { id: 'a0000000-0000-4000-8000-000000000004', ...base, status: 'Concluded', settle_ready_at: OLD, settled_at: null, total_uec: 500, total_costs: 0, name: 'kept: money, unsettled' },
                { id: 'a0000000-0000-4000-8000-000000000005', ...base, status: 'Active', settle_ready_at: null, settled_at: null, total_uec: null, total_costs: 0, name: 'kept: live' },
            ],
            operation_participants: [],
            operation_aar_entries: [],
        });
        const p = await previewPurge(ORG, 'operations', 90, NOW);
        expect(p.count).toBe(3);
        await runPurge(ORG, ACTOR, 'operations', 90, p.phrase, NOW);
        expect(h.db.rows('operations').map((o) => o.name).sort()).toEqual(['kept: live', 'kept: money, unsettled']);
        // The audit line carries no count: a reader of the log below an operation's clearance would learn it existed.
        expect(h.db.rows('org_audit_log').map((r) => r.detail)).toEqual(['purged concluded ops older than 90 days']);
    });

    it('warrants: claimed or cancelled, by when they last changed', async () => {
        seed({
            warrants: [
                { id: 'w1', organization_id: ORG, status: 'Claimed', classification_level: 0, updated_at: OLD, created_at: OLD },
                { id: 'w2', organization_id: ORG, status: 'Cancelled', classification_level: 0, updated_at: OLD, created_at: OLD },
                { id: 'w3', organization_id: ORG, status: 'Active', classification_level: 0, updated_at: OLD, created_at: OLD },
                { id: 'w4', organization_id: ORG, status: 'Claimed', classification_level: 0, updated_at: RECENT, created_at: OLD },
            ],
            warrant_notes: [],
        });
        const p = await previewPurge(ORG, 'warrants', 90, NOW);
        expect(p.count).toBe(2);
        await runPurge(ORG, ACTOR, 'warrants', 90, p.phrase, NOW);
        expect(h.db.rows('warrants').map((w) => w.id).sort()).toEqual(['w3', 'w4']);
    });

    // purgeApplicationsOnly: the case table holds every People Ops case now; v15's reach is kept EXACTLY — an
    // application declined or withdrawn — and a conduct, vetting, transfer or ban-appeal case (evidence) is never taken,
    // whatever its outcome or its v15 status.
    it('applications: an application declined or withdrawn only; never another kind of case', async () => {
        seed({
            hr_applications: [
                { id: 'p1', organization_id: ORG, kind: 'application', outcome: 'declined', status: 'Rejected', created_at: OLD, updated_at: OLD, decided_at: OLD },
                { id: 'p2', organization_id: ORG, kind: 'application', outcome: 'withdrawn', status: null, created_at: OLD, updated_at: OLD, decided_at: OLD },
                { id: 'p3', organization_id: ORG, kind: 'application', outcome: null, status: 'Applied', created_at: OLD, updated_at: OLD, decided_at: null },
                { id: 'p4', organization_id: ORG, kind: 'application', outcome: 'accepted', status: 'Hired', created_at: OLD, updated_at: OLD, decided_at: OLD },
                { id: 'p5', organization_id: ORG, kind: 'conduct', outcome: 'withdrawn', status: 'Withdrawn', created_at: OLD, updated_at: OLD, decided_at: OLD },
                { id: 'p6', organization_id: ORG, kind: 'vetting', outcome: 'refused', status: 'Rejected', created_at: OLD, updated_at: OLD, decided_at: OLD },
                { id: 'p7', organization_id: ORG, kind: 'transfer', outcome: 'declined', status: null, created_at: OLD, updated_at: OLD, decided_at: OLD },
                { id: 'p8', organization_id: ORG, kind: 'ban_appeal', outcome: 'withdrawn', status: null, created_at: OLD, updated_at: OLD, decided_at: OLD },
                // Declined since the cut-off: not old, however long ago it was filed.
                { id: 'p9', organization_id: ORG, kind: 'application', outcome: 'declined', status: null, created_at: OLD, updated_at: OLD, decided_at: RECENT },
            ],
            hr_application_logs: [],
            hr_interviews: [],
            hr_case_access: [],
        });
        const p = await previewPurge(ORG, 'applications', 90, NOW);
        expect(p.count).toBe(2);
        await runPurge(ORG, ACTOR, 'applications', 90, p.phrase, NOW);
        expect(h.db.rows('hr_applications').map((a) => a.id).sort()).toEqual(['p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9']);
    });

    it('intel: reports filed before the cut-off, this org only; a report still waiting for review is never taken', async () => {
        seed({
            intel_reports: [
                { id: 'i1', organization_id: ORG, created_at: OLD, record_kind: 'report', review_state: 'accepted', classification_level: 0 },
                { id: 'i2', organization_id: ORG, created_at: RECENT, record_kind: 'report', review_state: 'accepted', classification_level: 0 },
                { id: 'i3', organization_id: OTHER, created_at: OLD, record_kind: 'report', review_state: 'accepted', classification_level: 0 },
                // Open work: its verifiers' owed rows and its filer's questions resolve only by a review, a withdrawal or a
                // delete, so a purge that took it would leave them on somebody's badge for good.
                { id: 'i4', organization_id: ORG, created_at: OLD, record_kind: 'report', review_state: 'unverified', classification_level: 0 },
                { id: 'i5', organization_id: ORG, created_at: OLD, record_kind: 'report', review_state: 'rejected', classification_level: 0 },
                { id: 'i6', organization_id: ORG, created_at: OLD, record_kind: 'report', review_state: 'withdrawn', classification_level: 0 },
            ],
            intel_report_limiting_markers: [],
        });
        const p = await previewPurge(ORG, 'intel', 90, NOW);
        expect(p).toMatchObject({ count: 3, phrase: 'PURGE 3 REPORTS' });
        expect(p.survives).toContain('Reports still waiting for review are kept');
        await runPurge(ORG, ACTOR, 'intel', 90, p.phrase, NOW);
        expect(h.db.rows('intel_reports').map((r) => r.id).sort()).toEqual(['i2', 'i3', 'i4']);
    });

    // An AI read is written from its subject's records; a purge that took them leaves no summary of them on the file.
    const aiRead = (id: string, org: string, subject_id: string): Row => ({ id, organization_id: org, subject_id, generated_by: 9, used_max_level: 0, used_markers: [], summary: 'A read.', model: 'm' });
    const seedReads = () => seed({
        intel_reports: [
            { id: 'i1', organization_id: ORG, created_at: OLD, record_kind: 'report', review_state: 'accepted', classification_level: 0, subject_id: 's1' },
            { id: 'i2', organization_id: ORG, created_at: RECENT, record_kind: 'report', review_state: 'accepted', classification_level: 0, subject_id: 's2' },
            { id: 'i3', organization_id: OTHER, created_at: OLD, record_kind: 'report', review_state: 'accepted', classification_level: 0, subject_id: 's1' },
        ],
        intel_report_limiting_markers: [],
        intel_ai_reads: [aiRead('a1', ORG, 's1'), aiRead('a2', ORG, 's2'), aiRead('a3', OTHER, 's1')],
    });

    it('intel: a purged record takes its subject\'s AI reads with it; another subject\'s and another org\'s stay', async () => {
        seedReads();
        const r = await runPurge(ORG, ACTOR, 'intel', 90, 'PURGE 1 REPORTS', NOW);
        expect(r.deleted).toBe(1);
        expect(h.db.rows('intel_ai_reads').map((x) => x.id).sort()).toEqual(['a2', 'a3']);
    });

    it('intel: a read stored between the first drop and the delete goes too', async () => {
        seedReads();
        h.db.beforeWrite = (call) => {
            if (call.table === 'intel_reports' && call.verb === 'delete') h.db.rows('intel_ai_reads').push(aiRead('a4', ORG, 's1'));
        };
        await runPurge(ORG, ACTOR, 'intel', 90, 'PURGE 1 REPORTS', NOW);
        expect(h.db.rows('intel_ai_reads').map((x) => x.id).sort()).toEqual(['a2', 'a3']);
    });

    it('intel: when the AI reads cannot be dropped, the chunk is not deleted and it says so', async () => {
        seedReads();
        h.db.fail = (call) => (call.table === 'intel_ai_reads' && call.verb === 'delete' ? { code: '57014', message: 'timeout' } : null);
        await expect(runPurge(ORG, ACTOR, 'intel', 90, 'PURGE 1 REPORTS', NOW)).rejects.toThrow('0 of 1 were deleted; the rest could not be.');
        expect(h.db.rows('intel_reports').map((x) => x.id).sort()).toEqual(['i1', 'i2', 'i3']);
        expect(h.db.rows('intel_ai_reads').map((x) => x.id).sort()).toEqual(['a1', 'a2', 'a3']);
    });

    it('the phrase noun is the target\'s own', () => {
        expect(PURGE_TARGET_IDS.map((t) => purgePhrase(t, 1847))).toEqual([
            'PURGE 1847 OPS', 'PURGE 1847 REQUESTS', 'PURGE 1847 ADVISORIES', 'PURGE 1847 REPORTS', 'PURGE 1847 APPLICATIONS',
        ]);
    });
});

// =============================================================================
// A record is old by the LAST thing that happened to it. The window used to read created_at alone, so a request filed
// in August and closed an hour ago, an operation concluded yesterday (its debrief window still open) or an
// application rejected today was "older than 30 days" and went.
// =============================================================================
describe('dated by the last thing that happened to it', () => {
    const IN_5_DAYS = new Date(NOW + 5 * 86_400_000).toISOString();

    it('a request filed long ago but closed since the cut-off is not old: not counted, not deleted', async () => {
        h.db.rows('service_requests').push({ ...req(600, ORG, TERMINAL_REQUEST_STATUSES[0], OLD), closed_at: RECENT, updated_at: RECENT });
        const p = await previewPurge(ORG, 'requests', 90, NOW);
        expect(p.count).toBe(CLOSED_OLD);
        await runPurge(ORG, ACTOR, 'requests', 90, p.phrase, NOW);
        expect(h.db.rows('service_requests').some((r) => r.id === 600)).toBe(true);
    });

    it('every delete carries every date the target reads, not only when it was filed', async () => {
        await runPurge(ORG, ACTOR, 'requests', 90, `PURGE ${CLOSED_OLD} REQUESTS`, NOW);
        const cutoff = new Date(NOW - 90 * 86_400_000).toISOString();
        for (const d of h.db.writes('service_requests').filter((c) => c.verb === 'delete')) {
            expect(d.preds).toEqual(expect.arrayContaining([
                { op: 'lt', col: 'created_at', val: cutoff },
                { op: 'or', col: '', val: `updated_at.is.null,updated_at.lt.${cutoff}` },
                { op: 'or', col: '', val: `closed_at.is.null,closed_at.lt.${cutoff}` },
            ]));
        }
    });

    it('an operation concluded, settled or still in its debrief window since the cut-off stays, however long ago it was filed', async () => {
        const op = (n: number, extra: Row): Row => ({
            id: `a0000000-0000-4000-8000-0000000000a${n}`, organization_id: ORG, created_at: OLD, updated_at: OLD,
            status: 'Concluded', total_uec: null, total_costs: 0, name: `op${n}`, ...extra,
        });
        seed({
            operations: [
                op(1, { settle_ready_at: OLD, active_end_time: OLD }),
                op(2, { settle_ready_at: RECENT, active_end_time: RECENT }),
                op(3, { settle_ready_at: OLD, debrief_locks_at: IN_5_DAYS }),
                op(4, { settle_ready_at: OLD, settled_at: RECENT, total_uec: 500 }),
                op(5, { active_end_time: RECENT }),
                op(6, { updated_at: RECENT }),
            ],
            operation_participants: [],
            operation_aar_entries: [],
        });
        const p = await previewPurge(ORG, 'operations', 90, NOW);
        expect(p.count).toBe(1);
        await runPurge(ORG, ACTOR, 'operations', 90, p.phrase, NOW);
        expect(h.db.rows('operations').map((o) => o.name).sort()).toEqual(['op2', 'op3', 'op4', 'op5', 'op6']);
    });

    it('an application decided since the cut-off stays, however long ago it was filed', async () => {
        seed({
            hr_applications: [
                { id: 'p1', organization_id: ORG, kind: 'application', outcome: 'declined', created_at: OLD, updated_at: OLD, decided_at: OLD },
                { id: 'p2', organization_id: ORG, kind: 'application', outcome: 'declined', created_at: OLD, updated_at: RECENT, decided_at: OLD },
            ],
            hr_application_logs: [],
            hr_interviews: [],
            hr_case_access: [],
        });
        const p = await previewPurge(ORG, 'applications', 90, NOW);
        expect(p.count).toBe(1);
        await runPurge(ORG, ACTOR, 'applications', 90, p.phrase, NOW);
        expect(h.db.rows('hr_applications').map((a) => a.id)).toEqual(['p2']);
    });

    it('each target says which date makes it old', () => {
        for (const t of PURGE_TARGETS) expect(t.datedBy, t.id).toMatch(/^by /);
        expect(purgeTarget('requests').datedBy).toBe('by when they closed');
    });
});

// =============================================================================
// An operation that goes takes its owed work with it. A debrief action is an OPEN notice on a named person that only
// completing, deleting or reassigning the action resolves; the purge's cascade deleted the action and left the notice —
// a permanent badge nobody could clear. And a purged operation lets go of the hulls it still holds.
// =============================================================================
describe('owed work and held hulls go with the operation', () => {
    const GONE = 'a0000000-0000-4000-8000-0000000000b1';
    const KEPT = 'a0000000-0000-4000-8000-0000000000b2';
    const entry = (id: number, operation_id: string, category: string, done_at: string | null): Row => ({
        id, operation_id, category, done_at, assignee_id: 11, author_id: 1, content: 'x', created_at: OLD, upvotes: 0,
    });
    beforeEach(() => {
        const op = (id: string, name: string): Row => ({
            id, organization_id: ORG, created_at: OLD, updated_at: OLD, settle_ready_at: OLD, status: 'Concluded', total_uec: null, total_costs: 0, name,
        });
        seed({
            operations: [op(GONE, 'gone'), op(KEPT, 'kept')],
            operation_participants: [{ operation_id: GONE, user_id: 11 }, { operation_id: GONE, user_id: 12 }, { operation_id: KEPT, user_id: 11 }],
            operation_aar_entries: [entry(901, GONE, 'action_item', null), entry(902, GONE, 'action_item', OLD), entry(903, GONE, 'observation', null), entry(904, KEPT, 'action_item', null)],
            fleet_bookings: [
                { id: 'bk1', organization_id: ORG, holder_kind: 'operation', holder_id: GONE, state: 'held', user_ship_id: 77, starts_at: OLD, ends_at: OLD },
                { id: 'bk2', organization_id: ORG, holder_kind: 'operation', holder_id: KEPT, state: 'held', user_ship_id: 78, starts_at: OLD, ends_at: OLD },
            ],
        });
        // KEPT leaves the rule between the count and the delete: it stays, and so do its owed work and its hull.
        h.db.beforeWrite = (call) => {
            if (call.table === 'operations' && call.verb === 'delete') {
                const k = h.db.rows('operations').find((o) => o.id === KEPT);
                if (k) k.status = 'Active';
            }
        };
    });

    it('the rework: an open seat request of a purged operation is resolved (system:purged) in the host org and the asker\'s own; a held seat and a kept operation\'s request are not', async () => {
        const ALLY_ORG = 'bbbbbbbb-0000-4000-8000-0000000000aa';
        const hook = h.db.beforeWrite;
        seed({
            operations: h.db.rows('operations').map((o) => ({ ...o })),
            operation_participants: h.db.rows('operation_participants').map((p) => ({ ...p })),
            operation_aar_entries: h.db.rows('operation_aar_entries').map((e) => ({ ...e })),
            fleet_bookings: h.db.rows('fleet_bookings').map((b) => ({ ...b })),
            users: [{ id: 21, organization_id: ALLY_ORG }, { id: 11, organization_id: ORG }, { id: 12, organization_id: ORG }],
            operation_slot_assignments: [
                { id: 7001, operation_id: GONE, slot_id: 1, user_id: 21, status: 'applied' },
                { id: 7002, operation_id: GONE, slot_id: 1, user_id: 11, status: 'assigned' },
                { id: 7003, operation_id: KEPT, slot_id: 2, user_id: 12, status: 'applied' },
            ],
        });
        h.db.beforeWrite = hook;
        await runPurge(ORG, ACTOR, 'operations', 90, 'PURGE 2 OPS', NOW);
        const asks = h.resolved.filter((r) => r.source === 'operation_seat_request');
        expect(asks).toEqual([
            { organizationId: ORG, source: 'operation_seat_request', sourceId: '7001', resolvedBy: { by: 'system', reason: 'purged' }, scope: 'group' },
            { organizationId: ALLY_ORG, source: 'operation_seat_request', sourceId: '7001', resolvedBy: { by: 'system', reason: 'purged' }, scope: 'group' },
        ]);
    });

    it('the open debrief action of a purged operation is resolved (system:purged); a done one, a contribution and a kept operation\'s are not touched', async () => {
        const r = await runPurge(ORG, ACTOR, 'operations', 90, 'PURGE 2 OPS', NOW);
        expect(r).toMatchObject({ confirmed: 2, deleted: 1 });
        expect(h.resolved).toEqual([{ organizationId: ORG, source: 'operation_action', sourceId: '901', resolvedBy: { by: 'system', reason: 'purged' }, scope: 'group' }]);
    });

    it('the held hull bookings of a purged operation are cancelled; a kept operation keeps its own', async () => {
        await runPurge(ORG, ACTOR, 'operations', 90, 'PURGE 2 OPS', NOW);
        expect(h.db.rows('fleet_bookings').map((b) => [b.id, b.state, b.ended_reason ?? null])).toEqual([['bk1', 'cancelled', 'operation_deleted'], ['bk2', 'held', null]]);
    });

    it('when the open actions cannot be read, nothing is deleted (they could not be resolved after) and it says so', async () => {
        h.db.fail = (call) => (call.table === 'operation_aar_entries' && call.verb === 'select' ? { code: '57014', message: 'timeout' } : null);
        await expect(runPurge(ORG, ACTOR, 'operations', 90, 'PURGE 2 OPS', NOW)).rejects.toThrow('0 of 2 were deleted; the rest could not be.');
        expect(h.db.rows('operations')).toHaveLength(2);
        expect(h.resolved).toEqual([]);
    });

    it('names the same notice source as the debrief that wrote it', async () => {
        const { ACTION_SOURCE } = await import('../lib/db/opDebrief');
        const { DEBRIEF_ACTION_SOURCE } = await import('../lib/db/purge');
        expect(DEBRIEF_ACTION_SOURCE).toBe(ACTION_SOURCE);
    });

    // Everything that goes is named; the main lines are counted, and so are the members whose records list them.
    it('the preview counts the main lines, names the rest, and counts the members whose records list them', async () => {
        h.db.beforeWrite = () => {};
        const p = await previewPurge(ORG, 'operations', 90, NOW);
        expect(p.count).toBe(2);
        expect(p.cascade.map((c) => [c.table, c.count])).toEqual([
            ['operation_participants', 3], ['operation_slot_assignments', 0], ['operation_aar_entries', 4], ['operation_log_entries', 0],
        ]);
        expect(p.alsoGoes).toEqual(purgeTarget('operations').alsoGoes.map((c) => c.words));
        expect(p.members).toBe(2);
    });
});

// =============================================================================
// A purged operation's Discord channel lines. 049 keeps a deleted operation's comms log lines with operation_id NULL; a
// Discord channel's key does not say it was an operation's, so a classified operation's attendance would reach every reader
// of the log. They go before the chunk's delete, and a removal that fails refuses the chunk.
// =============================================================================
describe('a purged operation takes its Discord channel lines with it (bot D)', () => {
    const GONE = 'a0000000-0000-4000-8000-0000000000c1';
    const LIVE = 'a0000000-0000-4000-8000-0000000000c2';
    const line = (n: number, operation_id: string | null, carrier: string, net_key: string): Row => ({
        id: `b0000000-0000-4000-8000-00000000000${n}`, organization_id: ORG, at: OLD, kind: 'joined', net_key, net_name: 'Op', carrier,
        listen: null, actor_id: null, subject_id: 11, reached: null, words: null, request_id: null, operation_id, session_id: null,
    });
    beforeEach(() => {
        seed({
            operations: [
                { id: GONE, organization_id: ORG, created_at: OLD, updated_at: OLD, settle_ready_at: OLD, status: 'Concluded', total_uec: null, total_costs: 0, name: 'gone' },
                { id: LIVE, organization_id: ORG, created_at: RECENT, updated_at: RECENT, settle_ready_at: null, status: 'Active', total_uec: null, total_costs: 0, name: 'live' },
            ],
            comms_log: [
                line(1, GONE, 'discord_voice', 'discord-voice-123456789012345678'),
                line(2, GONE, 'livekit', `op-radio-${GONE}`),
                line(3, LIVE, 'discord_voice', 'discord-voice-123456789012345679'),
                line(4, null, 'discord_voice', 'discord-voice-123456789012345670'),
            ],
        });
    });

    it('its Discord lines go before it does; its LiveKit line stays with no operation (the readers withhold it); nobody else\'s is touched', async () => {
        expect(await runPurge(ORG, ACTOR, 'operations', 90, 'PURGE 1 OPS', NOW)).toMatchObject({ confirmed: 1, deleted: 1 });
        expect(h.db.rows('comms_log').map((l) => [l.id, l.operation_id])).toEqual([
            ['b0000000-0000-4000-8000-000000000002', null],
            ['b0000000-0000-4000-8000-000000000003', LIVE],
            ['b0000000-0000-4000-8000-000000000004', null],
        ]);
        const writes = h.db.writes().map((c) => `${c.verb} ${c.table}`);
        expect(writes.indexOf('delete comms_log')).toBeGreaterThanOrEqual(0);
        expect(writes.indexOf('delete comms_log')).toBeLessThan(writes.indexOf('delete operations'));
    });

    it('a removal that fails deletes nothing and says so', async () => {
        h.db.fail = (call) => (call.table === 'comms_log' && call.verb === 'delete' ? { code: '57014', message: 'timeout' } : null);
        await expect(runPurge(ORG, ACTOR, 'operations', 90, 'PURGE 1 OPS', NOW)).rejects.toThrow('0 of 1 were deleted; the rest could not be.');
        expect(h.db.rows('operations')).toHaveLength(2);
        expect(h.db.rows('comms_log')).toHaveLength(4);
    });
});

// =============================================================================
// The words the admin consents to. And its crew's payout shares and paid marks sit on its crew list. The page said
// "Payouts and treasury entries are kept"; it now says what happens to them.
// =============================================================================
describe('the operations words match what goes', () => {
    it('a pre-v16 operation with money on it and an unpaid crew goes, and the preview says its payout marks go with it', async () => {
        const PRE = 'a0000000-0000-4000-8000-0000000000c1';
        seed({
            operations: [{ id: PRE, organization_id: ORG, created_at: OLD, updated_at: OLD, status: 'Concluded', settle_ready_at: null, total_uec: 500_000, total_costs: 0, name: 'pre' }],
            operation_participants: [{ operation_id: PRE, user_id: 11, payout_share_percent: 20, payout_paid_at: null }],
            operation_aar_entries: [],
        });
        const p = await previewPurge(ORG, 'operations', 90, NOW);
        expect(p.count).toBe(1);
        expect(purgeTarget('operations').rule).toContain('concluded before v16');
        expect(p.survives).toContain('On an operation concluded before v16, payout shares and paid marks sit on its crew list, so they go with it');
        expect(p.survives.some((s) => /^Payouts and treasury entries are kept/.test(s))).toBe(false);
        await runPurge(ORG, ACTOR, 'operations', 90, p.phrase, NOW);
        expect(h.db.rows('operations')).toEqual([]);
        expect(h.db.rows('operation_participants')).toEqual([]);
    });

    it('A purged operation\'s nominations go with it; an award stays on the record, unlinked, its stamped value kept', async () => {
        const OP = 'a0000000-0000-4000-8000-0000000000e1';
        const KEPT = 'a0000000-0000-4000-8000-0000000000e2';
        seed({
            operations: [
                { id: OP, organization_id: ORG, created_at: OLD, updated_at: OLD, status: 'Concluded', settle_ready_at: null, total_uec: 500_000, total_costs: 0, name: 'old' },
                { id: KEPT, organization_id: ORG, created_at: RECENT, updated_at: RECENT, status: 'Planning', settle_ready_at: null, total_uec: 0, total_costs: 0, name: 'kept' },
            ],
            operation_participants: [],
            operation_aar_entries: [],
            operation_award_nominations: [{ id: 'n-1', organization_id: ORG, operation_id: OP, state: 'open' }, { id: 'n-2', organization_id: ORG, operation_id: KEPT, state: 'open' }],
            user_commendations: [{ id: 1, user_id: 5, commendation_id: 7, reason: 'Held the screen.', operation_uuid: OP, reputation_value: 5 }, { id: 2, user_id: 5, commendation_id: 7, reason: 'Other.', operation_uuid: KEPT, reputation_value: 3 }],
        });
        const p = await previewPurge(ORG, 'operations', 90, NOW);
        expect(p.count).toBe(1);
        expect(p.alsoGoes).toContain('award nominations');
        expect(purgeTarget('operations').unlinked).toEqual(expect.arrayContaining([{ table: 'user_commendations', column: 'operation_uuid' }]));
        await runPurge(ORG, ACTOR, 'operations', 90, p.phrase, NOW);
        expect(h.db.rows('operation_award_nominations').map((n) => n.id)).toEqual(['n-2']);
        expect(h.db.rows('user_commendations').map((a) => [a.id, a.operation_uuid, a.reputation_value])).toEqual([[1, null, 5], [2, KEPT, 3]]);
        // Nothing wrote to the awards: the database's own key cleared the link.
        expect(h.db.calls.filter((c) => c.verb !== 'select' && c.table === 'user_commendations')).toEqual([]);
    });

    it('A unit kit ask that names a purged operation is kept, unlinked, by the key alone', async () => {
        const OP = 'a0000000-0000-4000-8000-0000000000f1';
        const KEPT = 'a0000000-0000-4000-8000-0000000000f2';
        seed({
            operations: [
                { id: OP, organization_id: ORG, created_at: OLD, updated_at: OLD, status: 'Concluded', settle_ready_at: null, total_uec: 500_000, total_costs: 0, name: 'old' },
                { id: KEPT, organization_id: ORG, created_at: RECENT, updated_at: RECENT, status: 'Planning', settle_ready_at: null, total_uec: 0, total_costs: 0, name: 'kept' },
            ],
            operation_participants: [],
            operation_aar_entries: [],
            qm_unit_asks: [{ id: 'k-1', organization_id: ORG, unit_id: 7, operation_uuid: OP, status: 'requested' }, { id: 'k-2', organization_id: ORG, unit_id: 7, operation_uuid: KEPT, status: 'requested' }],
            logistics_supply_asks: [{ id: 'sa-1', organization_id: ORG, store: 'kit', status: 'open' }],
            logistics_supply_offers: [{ id: 'so-1', organization_id: ORG, ask_id: 'sa-1', status: 'offered' }],
        });
        const p = await previewPurge(ORG, 'operations', 90, NOW);
        expect(p.count).toBe(1);
        expect(purgeTarget('operations').unlinked).toEqual(expect.arrayContaining([{ table: 'qm_unit_asks', column: 'operation_uuid' }]));
        await runPurge(ORG, ACTOR, 'operations', 90, p.phrase, NOW);
        expect(h.db.rows('qm_unit_asks').map((a) => [a.id, a.operation_uuid, a.status])).toEqual([['k-1', null, 'requested'], ['k-2', KEPT, 'requested']]);
        expect(h.db.calls.filter((c) => c.verb !== 'select' && c.table === 'qm_unit_asks')).toEqual([]);
        // A supply ask names no operation, so an operations purge reaches neither table.
        expect(h.db.calls.filter((c) => c.table.startsWith('logistics_supply'))).toEqual([]);
        expect(h.db.rows('logistics_supply_offers').map((o) => o.status)).toEqual(['offered']);
    });

    it('The bot (049): a purged operation\'s comms record goes with it, its log lines stay unlinked for their 90 days, and the preview says both', async () => {
        const OP = 'a0000000-0000-4000-8000-0000000000e1';
        const KEPT = 'a0000000-0000-4000-8000-0000000000e2';
        seed({
            operations: [
                { id: OP, organization_id: ORG, created_at: OLD, updated_at: OLD, status: 'Concluded', settle_ready_at: null, total_uec: 500_000, total_costs: 0, name: 'old' },
                { id: KEPT, organization_id: ORG, created_at: RECENT, updated_at: RECENT, status: 'Planning', settle_ready_at: null, total_uec: 0, total_costs: 0, name: 'kept' },
            ],
            operation_participants: [],
            operation_aar_entries: [],
            operation_comms_record: [{ source_line_id: 'r-1', organization_id: ORG, operation_id: OP, kind: 'joined' }, { source_line_id: 'r-2', organization_id: ORG, operation_id: KEPT, kind: 'joined' }],
            comms_log: [{ id: 'l-1', organization_id: ORG, operation_id: OP, kind: 'joined' }, { id: 'l-2', organization_id: ORG, operation_id: KEPT, kind: 'joined' }],
        });
        const p = await previewPurge(ORG, 'operations', 90, NOW);
        expect(p.count).toBe(1);
        expect(p.alsoGoes).toContain('the comms record');
        expect(p.alsoGoes).toContain('people shown in its Discord channel');
        expect(p.survives).toContain('Comms log lines about them are kept for their 90 days, unlinked');
        await runPurge(ORG, ACTOR, 'operations', 90, p.phrase, NOW);
        expect(h.db.rows('operation_comms_record').map((r) => r.source_line_id)).toEqual(['r-2']);
        expect(h.db.rows('comms_log').map((l) => [l.id, l.operation_id])).toEqual([['l-1', null], ['l-2', KEPT]]);
    });

    it('A diagram drawn for a purged operation and a repair naming it are kept, unlinked, and the preview says so', async () => {
        const OP = 'a0000000-0000-4000-8000-0000000000d1';
        const KEPT = 'a0000000-0000-4000-8000-0000000000d2';
        seed({
            operations: [
                { id: OP, organization_id: ORG, created_at: OLD, updated_at: OLD, status: 'Concluded', settle_ready_at: null, total_uec: 500_000, total_costs: 0, name: 'old' },
                { id: KEPT, organization_id: ORG, created_at: RECENT, updated_at: RECENT, status: 'Planning', settle_ready_at: null, total_uec: 0, total_costs: 0, name: 'kept' },
            ],
            operation_participants: [],
            operation_aar_entries: [],
            fleet_diagrams: [{ id: 'dg-1', organization_id: ORG, operation_id: OP, name: 'ORBAT' }, { id: 'dg-2', organization_id: ORG, operation_id: KEPT, name: 'Next' }],
            fleet_repairs: [{ id: 'rp-1', organization_id: ORG, operation_id: OP, user_ship_id: 5, state: 'open' }],
        });
        const p = await previewPurge(ORG, 'operations', 90, NOW);
        expect(p.count).toBe(1);
        expect(p.survives).toContain('Diagrams drawn for them and repairs that name them are kept, unlinked');
        expect(purgeTarget('operations').unlinked).toEqual(expect.arrayContaining([
            { table: 'fleet_diagrams', column: 'operation_id' }, { table: 'fleet_repairs', column: 'operation_id' },
        ]));
        await runPurge(ORG, ACTOR, 'operations', 90, p.phrase, NOW);
        expect(h.db.rows('operations').map((o) => o.id)).toEqual([KEPT]);
        expect(h.db.rows('fleet_diagrams').map((d) => [d.id, d.operation_id])).toEqual([['dg-1', null], ['dg-2', KEPT]]);
        expect(h.db.rows('fleet_repairs').map((r) => [r.id, r.operation_id])).toEqual([['rp-1', null]]);
        // Nothing wrote to them: the database's own key cleared the link.
        expect(h.db.calls.filter((c) => c.verb !== 'select' && (c.table === 'fleet_diagrams' || c.table === 'fleet_repairs'))).toEqual([]);
    });
});
