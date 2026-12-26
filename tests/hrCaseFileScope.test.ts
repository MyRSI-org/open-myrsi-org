import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// HR case files — `hr:view` is self-service, not a staff read gate
// =============================================================================
// THE BUG: `hr:view` is a seeded Member default and is deliberately staying one —
// it is how a member does self-service career management (My Applications, My
// Interviews, My Transfers). It was ALSO the entire gate on the recruiter-grade
// case files, on all three delivery paths (the boot bundle via getState, the `hr`
// subset, and a dead `hr:get_state` RPC). So every member of every org received,
// for the whole org; applicant names, RSI handles and Discord ids, the free-text
// recruiter `notes`, `referral_source`; interview scores and per-question
// answers, and transfer admin notes. The Search Center rendered `notes` as the
// result summary, so it was readable in the product without any tooling.
//
// THE FIX is a scope narrowing, not a field blanklist: a non-recruiter gets only
// their OWN rows. Two properties this file pins, because both are load-bearing:
//
//   1. It is enforced with a NARROWED QUERY, not a filter over the bundle result.
//      getHRApplications caps at 200 rows ordered created_at DESC, so in a busy
//      org a member's own application falls outside that window — post-filtering
//      would silently show them nothing. The tests therefore assert on the
//      FILTERS the query carried, not just on the rows returned.
//
//   2. It fails CLOSED. An unidentified caller gets the empty projection and
//      never reaches the case-file tables at all.
//
// The by-id detail fetchers are pinned too: they are the realtime gatedPatch
// path, and an ungated one is a second route to every row the bundle withholds,
// one id at a time — which is all an id-only broadcast needs.

const h = vi.hoisted(() => ({
    rowsByTable: {} as Record<string, any[]>,
    failTables: new Set<string>(),
    calls: [] as Array<{ table: string; select: string; filters: Array<[string, any]>; ins: Array<[string, any[]]>; or: string[] }>,
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const rec = { table, select: '', filters: [] as Array<[string, any]>, ins: [] as Array<[string, any[]]>, or: [] as string[] };
        h.calls.push(rec);
        // The fake APPLIES its recorded filters rather than returning every seeded row.
        // Without this the suite only pins the INTENT of a query. Dotted paths
        // ('application.organization_id') address an embed, which this flat fake cannot
        // model, so they are recorded for assertion but not applied.
        const matches = (row: any) =>
            rec.filters.every(([col, val]) => col.includes('.') || row?.[col] === val) &&
            rec.ins.every(([col, vals]) => vals.includes(row?.[col])) &&
            // Only the col.is.null / col.neq.value shape this module emits is
            // modelled — enough to make the case-file exclusion a real filter
            // rather than a recorded intention.
            rec.or.every(expr => expr.split(',').some(leg => {
                const [col, op, val] = leg.split('.');
                if (op === 'is' && val === 'null') return (row?.[col] ?? null) === null;
                if (op === 'neq') return row?.[col] !== val;
                return true;
            }));
        const resolve = () => Promise.resolve(h.failTables.has(table)
            ? { data: null, error: { code: '57014', message: 'timeout' } }
            : { data: (h.rowsByTable[table] ?? []).filter(matches), error: null });
        const builder: any = {
            select: (cols?: string) => { rec.select = cols ?? ''; return builder; },
            eq: (col: string, val: any) => { rec.filters.push([col, val]); return builder; },
            or: (expr: string) => { rec.or.push(expr); return builder; },
            in: (col: string, vals: any[]) => { rec.ins.push([col, vals]); return builder; },
            order: () => builder,
            limit: () => builder,
            maybeSingle: () => resolve().then((r: any) => ({ data: (r.data as any[])[0] ?? null, error: null })),
            then: (onF: any, onR: any) => resolve().then(onF, onR),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: () => {},
        // A placed system Client role (id 1): the staff transfer list reads its reader's standing (lib/db/hr.ts readableTransferRows).
        getSystemRoles: async () => ({ client: { id: 1 } }),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
        broadcastToOrg: () => {},
        safeFetch: async (q: any, fallback: any) => {
            try { const r: any = await q; return r?.data ?? fallback; } catch { return fallback; }
        },
    };
});
// A staff reader's case list keeps only the cases they read at caseAccess `full`. That decision (recusal, the subject, a
// party) is proved over the real case world in tests/interviewV15Recusal.test.ts; this file pins query scope, so here
// every case this flat fake returns reads `full`.
vi.mock('../lib/db/peopleOpsReads/access', async (o) => ({
    ...(await o<typeof import('../lib/db/peopleOpsReads/access')>()),
    readCaseAccessMany: async (_org: string, _actor: unknown, rows: Array<{ id: string }>) =>
        new Map(rows.map((r) => [r.id, { level: 'full', canWrite: true }])),
}));

import { canReadHRCaseFiles, hrSelfScopeId, HR_CASE_FILE_PERMS } from '../lib/db/hrFilters';
import {
    getHRState,
    getTransferRequestDetail,
    getMyApplication,
} from '../lib/db/hr';

const ORG = 'org-1';
const ME = 5;
const SOMEONE_ELSE = 99;

// A member on the seeded default: hr:view and nothing else HR-ish.
const MEMBER = { id: ME, permissions: ['hr:view', 'intel:view', 'wiki:view', 'operations:view'] };
const RECRUITER = { id: ME, permissions: ['hr:view', 'hr:recruiter'] };

const APP_MINE = {
    id: 'app-mine', organization_id: ORG, applicant_name: 'Me', applicant_discord_id: 'd1', rsi_handle: 'me',
    status: 'Applied', referral_source: 'SECURITY_VETTING', notes: 'internal note',
    linked_user_id: ME, created_at: '2026-01-01', kind: 'vetting', sensitivity: 'routine',
};
const APP_THEIRS = { ...APP_MINE, id: 'app-theirs', applicant_name: 'Them', linked_user_id: SOMEONE_ELSE };

const filtersFor = (table: string) => h.calls.filter(c => c.table === table).flatMap(c => c.filters);
const queried = (table: string) => h.calls.some(c => c.table === table);

beforeEach(() => {
    // Both people are members of the org: a staff case list leaves out a case whose subject is not (lib/db/hr.ts fullCaseIds).
    // Both are placed and live (role 2, not the Client's), so a staff reader's standing reads as a member's.
    const member = (id: number) => ({ id, organization_id: ORG, role_id: 2, departed_at: null, deleted_at: null });
    h.rowsByTable = { users: [member(ME), member(SOMEONE_ELSE)] };
    h.calls = [];
    h.failTables.clear();
});

// ---------------------------------------------------------------------------
// 1. The predicate
// ---------------------------------------------------------------------------
describe('canReadHRCaseFiles', () => {
    it('is FALSE for hr:view alone — the whole point of the fix', () => {
        expect(canReadHRCaseFiles(MEMBER)).toBe(false);
    });

    it('is true for each case-file permission', () => {
        for (const perm of HR_CASE_FILE_PERMS) {
            expect(canReadHRCaseFiles({ id: 1, permissions: ['hr:view', perm] })).toBe(true);
        }
    });

    it('fails closed on a missing or malformed requester', () => {
        expect(canReadHRCaseFiles(undefined)).toBe(false);
        expect(canReadHRCaseFiles({} as any)).toBe(false);
        expect(canReadHRCaseFiles({ id: 1, permissions: undefined })).toBe(false);
        expect(canReadHRCaseFiles({ id: 1, permissions: 'hr:admin' } as any)).toBe(false);
    });

    it('ignores role entirely — forbids gating on the derived tier', () => {
        expect(canReadHRCaseFiles({ id: 1, permissions: [], role: 'Admin' } as any)).toBe(false);
    });

    it('hrSelfScopeId rejects ids that cannot scope a query', () => {
        expect(hrSelfScopeId({ id: 7, permissions: [] })).toBe(7);
        expect(hrSelfScopeId(undefined)).toBeUndefined();
        expect(hrSelfScopeId({ id: 0, permissions: [] })).toBeUndefined();
        expect(hrSelfScopeId({ id: -1, permissions: [] })).toBeUndefined();
        expect(hrSelfScopeId({ id: '5' as any, permissions: [] })).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------
// 2. The bundle
// ---------------------------------------------------------------------------
// -----------------------------------------------------------------------------
// The client product's membership card: hr:my_application — the caller's own newest
// application, self-scoped in the QUERY, never a case file, three fields only.
// -----------------------------------------------------------------------------
describe('getMyApplication', () => {
    it('returns the caller\'s own newest application as three fields, and null when they never applied', async () => {
        h.rowsByTable['hr_applications'] = [
            { ...APP_MINE, id: 'app-old', referral_source: 'WEBSITE_APPLICATION', status: 'Rejected', created_at: '2026-01-01' },
            { ...APP_MINE, id: 'app-new', referral_source: 'WEBSITE_APPLICATION', status: 'Screening', created_at: '2026-02-01' },
            APP_THEIRS,
        ];
        const mine = await getMyApplication(ORG, ME);
        // The stub applies filters but not ORDER BY; the query orders newest first, so the
        // first row it returns is what the card shows — pinned as the query's own filters.
        expect(mine).not.toBeNull();
        expect(Object.keys(mine!).sort()).toEqual(['createdAt', 'id', 'status']);
        expect(['app-old', 'app-new']).toContain(mine!.id);
        expect(filtersFor('hr_applications')).toContainEqual(['linked_user_id', ME]);
        expect(filtersFor('hr_applications')).toContainEqual(['organization_id', ORG]);
        const select = h.calls.find(c => c.table === 'hr_applications')!.select;
        expect(select).not.toContain('notes');
        expect(select).not.toContain('applicant_discord_id');

        h.rowsByTable['hr_applications'] = [APP_THEIRS];
        expect(await getMyApplication(ORG, ME)).toBeNull();
    });

    it('an internal-affairs case file against the caller is not "my application"', async () => {
        h.rowsByTable['hr_applications'] = [{ ...APP_MINE, referral_source: 'INTERNAL_CASE' }]; // the case-file referral
        expect(await getMyApplication(ORG, ME)).toBeNull();
    });

    it('fails closed on a missing org', async () => {
        await expect(getMyApplication('', ME)).rejects.toThrow(/organizationId is required/);
    });
});

describe('getHRState projection', () => {
    it('returns ONLY the member\'s own rows — and still returns them', async () => {
        // Both directions matter. Leak direction: another member's case file must
        // not come back. Empty-tabs direction: the caller's own row MUST, which is
        // the regression the narrowed-query approach exists to avoid.
        h.rowsByTable['hr_applications'] = [APP_MINE, APP_THEIRS];
        h.rowsByTable['hr_transfer_requests'] = [
            { id: 't-mine', organization_id: ORG, user_id: ME, target_unit_id: 1, reason: 'r', status: 'Pending', created_at: 'a', updated_at: 'b' },
            { id: 't-theirs', organization_id: ORG, user_id: SOMEONE_ELSE, target_unit_id: 1, reason: 'r', status: 'Pending', created_at: 'a', updated_at: 'b' },
        ];
        const state = await getHRState(ORG, MEMBER);

        expect((state.hr.applicants ?? []).map((a: any) => a.id)).toEqual(['app-mine']);
        expect(state.hr.transfers?.map((t: any) => t.id)).toEqual(['t-mine']);
    });

    it('a transfers read that failed leaves its key off, never "no transfers"; the rest of the answer stands', async () => {
        h.rowsByTable['hr_applications'] = [APP_MINE];
        expect((await getHRState(ORG, MEMBER)).hr.transfers).toEqual([]);
        h.failTables.add('hr_transfer_requests');
        const { hr } = await getHRState(ORG, MEMBER);
        expect(hr).not.toHaveProperty('transfers');
        expect((hr.applicants ?? []).map((a: any) => a.id)).toEqual(['app-mine']);
    });

    it('never REQUESTS the recruiter-grade columns for a member, even on their own row', async () => {
        // Scoping the rows is not sufficient. AddCaseFileModal files internal-affairs
        // cases as applications against a member BY RSI HANDLE, and createHRApplication
        // resolves linked_user_id from it. Likewise an interviewee must not receive the
        // panel's assessment.
        //
        // Asserted on the SELECT STRING, not the returned row: the fake cannot model
        // PostgREST column projection, so a row-shape assertion here would pass for
        // the wrong reason. The column list is the thing that actually protects this.
        h.rowsByTable['hr_applications'] = [APP_MINE];
        await getHRState(ORG, MEMBER);

        const appSelect = h.calls.find(c => c.table === 'hr_applications')!.select;
        expect(appSelect).not.toContain('notes');
        expect(appSelect).not.toContain('applicant_discord_id');
        expect(appSelect).toContain('linked_user_id'); // still needed by the client filter

        for (const call of h.calls.filter(c => c.table === 'hr_interviews')) {
            expect(call.select).not.toContain('overall_notes');
            expect(call.select).not.toContain('final_score');
            expect(call.select).not.toContain('is_recommended');
            expect(call.select).not.toContain('responses');
            expect(call.select).toContain('!inner'); // the org boundary on this table
        }

        expect(h.calls.find(c => c.table === 'hr_transfer_requests')!.select).not.toContain('admin_notes');
    });

    it('a recruiter still gets the full column lists', async () => {
        h.rowsByTable['hr_applications'] = [APP_MINE];
        await getHRState(ORG, RECRUITER);
        expect(h.calls.find(c => c.table === 'hr_applications')!.select).toContain('notes');
        expect(h.calls.find(c => c.table === 'hr_transfer_requests')!.select).toContain('admin_notes');
    });

    it('narrows the QUERY for a member, rather than filtering the bundle', async () => {
        h.rowsByTable['hr_applications'] = [APP_MINE];
        await getHRState(ORG, MEMBER);

        // The decisive assertion: the scope is in the query. If this ever regresses
        // to a post-fetch .filter(), a member's own application drops out of the
        // 200-row window in a busy org and their self-service tabs go empty.
        expect(filtersFor('hr_applications')).toContainEqual(['linked_user_id', ME]);
        expect(filtersFor('hr_transfer_requests')).toContainEqual(['user_id', ME]);
        // The interviewer leg is gone (a seat reads people_interviews?scope=mine); only the member's own applications'.
        expect(filtersFor('hr_interviews')).not.toContainEqual(['interviewer_id', ME]);

        // Org scope is never traded away for the self scope. hr_interviews has no
        // organization_id of its own — the !inner application embed IS its boundary,
        // so both legs must carry the embed filter AND the join must stay inner.
        expect(filtersFor('hr_applications')).toContainEqual(['organization_id', ORG]);
        expect(filtersFor('hr_transfer_requests')).toContainEqual(['organization_id', ORG]);
        for (const call of h.calls.filter(c => c.table === 'hr_interviews')) {
            expect(call.filters).toContainEqual(['application.organization_id', ORG]);
        }
    });

    it('keeps the recruiter transfer query org-scoped — dropping it would cross tenants', async () => {
        // The commit rewrote this query out of the forbidden fail-open
        // `if (organizationId) query = query.eq(...)` shape. Assert the POSITIVE:
        // without the eq, the service-role key returns every tenant's transfers.
        await getHRState(ORG, RECRUITER);
        expect(filtersFor('hr_transfer_requests')).toContainEqual(['organization_id', ORG]);
    });

    it('also returns interviews ABOUT the member, not only ones they conduct', async () => {
        h.rowsByTable['hr_applications'] = [APP_MINE];
        await getHRState(ORG, MEMBER);
        const ins = h.calls.filter(c => c.table === 'hr_interviews').flatMap(c => c.ins);
        expect(ins).toContainEqual(['application_id', ['app-mine']]);
    });

    it('does NOT narrow for a recruiter', async () => {
        h.rowsByTable['hr_applications'] = [APP_MINE, APP_THEIRS];
        const state = await getHRState(ORG, RECRUITER);

        // The case list (the first hr_applications read, the full column list) is the org's, not the self scope.
        const list = h.calls.find(c => c.table === 'hr_applications')!;
        expect(list.select).toContain('applicant_name');
        expect(list.filters).not.toContainEqual(['linked_user_id', ME]);
        // Their own applications ride beside it only on the member's self projection: the read that carries the self
        // scope selects no notes and no applicant name.
        for (const call of h.calls.filter(c => c.table === 'hr_applications' && c.filters.some(([col]) => col === 'linked_user_id'))) {
            expect(call.select).not.toContain('notes');
            expect(call.select).not.toContain('applicant_name');
        }
        expect(filtersFor('hr_transfer_requests')).not.toContainEqual(['user_id', ME]);
        expect((state.hr.applicants ?? []).map((a: { id: string }) => a.id).sort()).toEqual(['app-mine', 'app-theirs']);
        // rel-screen review: each staff read of the list carries the case's kind to the screen (applicationFileVerdict: a conduct
        // case opened in v16 has no referral source to tell it by).
        const staffReads = h.calls.filter(c => c.table === 'hr_applications' && /\bapplicant_name\b/.test(c.select));
        expect(staffReads.length).toBeGreaterThan(0);
        for (const call of staffReads) expect(call.select.split(',').map((c: string) => c.trim())).toContain('kind');
        expect((state.hr.applicants ?? []).map((a: { kind?: string | null }) => a.kind)).toEqual(['vetting', 'vetting']);
    });

    it('fails CLOSED for an unidentified caller — empty, and never touches the case-file tables', async () => {
        h.rowsByTable['hr_applications'] = [APP_MINE, APP_THEIRS];

        // No requester at all (a call site that forgot to thread it through).
        const noRequester = await getHRState(ORG, undefined);
        expect(noRequester.hr.applicants).toEqual([]);
        expect(noRequester.hr.interviews).toEqual([]);
        expect(noRequester.hr.transfers).toEqual([]);
        expect(queried('hr_applications')).toBe(false);
        expect(queried('hr_interviews')).toBe(false);
        expect(queried('hr_transfer_requests')).toBe(false);

        // hr:view but no usable id.
        h.calls = [];
        const noId = await getHRState(ORG, { permissions: ['hr:view'] });
        expect(noId.hr.applicants).toEqual([]);
        expect(queried('hr_applications')).toBe(false);
    });

    it('still returns org config both ways — jobs and positions are member-facing', async () => {
        const member = await getHRState(ORG, MEMBER);
        expect(member.hr).toHaveProperty('jobs');
        expect(member.hr).toHaveProperty('positions');
        expect(member.hr).toHaveProperty('templates');
    });
});

// ---------------------------------------------------------------------------
// 3. The by-id detail fetchers — the realtime re-leak path
// ---------------------------------------------------------------------------
describe('HR detail fetchers respect the same scope', () => {
    // The application's by-id detail is retired with its id-ful signal (tests/retiredSubsets.test.ts). Only caseAccess
    // may open those.
    describe('the v15 HR readers never carry a ban appeal or a Restricted or Sealed case', () => {
        const BAN_APPEAL = { ...APP_THEIRS, id: 'appeal', referral_source: null, kind: 'ban_appeal', sensitivity: 'restricted', notes: 'appeal' };
        const RESTRICTED = { ...APP_THEIRS, id: 'restricted', kind: 'vetting', sensitivity: 'restricted', notes: 'restricted' };
        const SEALED = { ...APP_THEIRS, id: 'sealed', referral_source: 'INTERNAL_CASE', kind: 'conduct', sensitivity: 'sealed', notes: 'sealed' };

        it('a recruiter\'s list keeps the Routine case and drops the appeal, the Restricted and the Sealed case', async () => {
            h.rowsByTable['hr_applications'] = [APP_THEIRS, BAN_APPEAL, RESTRICTED, SEALED];
            const state = await getHRState(ORG, RECRUITER);
            expect((state.hr.applicants ?? []).map((a: { id: string }) => a.id)).toEqual(['app-theirs']);
            expect(filtersFor('hr_applications')).toContainEqual(['sensitivity', 'routine']);
        });

        it('a member\'s own list drops their own Restricted case', async () => {
            h.rowsByTable['hr_applications'] = [APP_MINE, { ...RESTRICTED, linked_user_id: ME }];
            const state = await getHRState(ORG, MEMBER);
            expect((state.hr.applicants ?? []).map((a: { id: string }) => a.id)).toEqual(['app-mine']);
        });
    });

    it('getTransferRequestDetail hides another member\'s transfer and its admin notes', async () => {
        const theirs = { id: 't-1', organization_id: ORG, user_id: SOMEONE_ELSE, target_unit_id: 2, reason: 'r', status: 'Pending', admin_notes: 'staff only', created_at: 'x', updated_at: 'y' };
        h.rowsByTable['hr_transfer_requests'] = [theirs];
        expect(await getTransferRequestDetail(ORG, 't-1', MEMBER)).toBeNull();

        h.rowsByTable['hr_transfer_requests'] = [{ ...theirs, user_id: ME }];
        expect((await getTransferRequestDetail(ORG, 't-1', MEMBER))?.userId).toBe(ME);

        h.rowsByTable['hr_transfer_requests'] = [theirs];
        expect((await getTransferRequestDetail(ORG, 't-1', RECRUITER))?.userId).toBe(SOMEONE_ELSE);
    });
});

// ---------------------------------------------------------------------------
// 4. The by-id fetchers narrow COLUMNS too, not only rows
// ---------------------------------------------------------------------------
// The bundle branch narrowed both; these three narrowed only rows. So on the
// caller's OWN row they returned exactly the fields getHRState deliberately
// drops — and that is not a hypothetical difference:
//
//   * AddCaseFileModal files internal-affairs cases as applications against
//     a member BY RSI HANDLE, and createHRApplication resolves
//     linked_user_id from it.
//   * overall_notes, final_score, is_recommended and responses[].score are the
//     panel's private assessment of the interviewee.
//   * admin_notes is the staff annotation on your own transfer request.
//
// And it needed no tooling: every HR mutation broadcasts hr_update, hr:view is in
// STAFF_JOIN_PERMS, so the subject's own browser fetches the row by id the moment
// a recruiter saves the note.
//
// Asserted on the SELECT STRING for the same reason as the bundle tests: the fake
// cannot model PostgREST column projection, so a row-shape assertion would pass
// for the wrong reason. The column list is the thing that protects this.
describe('HR detail fetchers narrow columns for a non-recruiter', () => {
    const selectFor = (table: string) => h.calls.find(c => c.table === table)!.select;

    it('the bundle\'s interviews withhold the panel\'s assessment from the interviewee', async () => {
        h.rowsByTable['hr_applications'] = [APP_MINE];
        h.rowsByTable['hr_interviews'] = [{
            id: 'int-1', scheduled_at: '2026-02-02', status: 'Scheduled', responses: [],
            interviewer_id: SOMEONE_ELSE, application_id: 'app-mine',
            application: { applicant_name: 'Me', organization_id: ORG, linked_user_id: ME },
        }];
        for (const who of [MEMBER, RECRUITER]) {
            h.calls = [];
            await getHRState(ORG, who);
            const sel = selectFor('hr_interviews');
            expect(sel).not.toContain('overall_notes');
            expect(sel).not.toContain('final_score');
            expect(sel).not.toContain('is_recommended');
            expect(sel).not.toContain('responses');
            expect(sel).toContain('!inner'); // the org boundary on this table
        }
    });

    it('the transfer detail withholds admin_notes on the member\'s own transfer', async () => {
        h.rowsByTable['hr_transfer_requests'] = [{
            id: 't-1', organization_id: ORG, user_id: ME, target_unit_id: 2,
            reason: 'r', status: 'Pending', admin_notes: 'staff only',
            created_at: 'x', updated_at: 'y',
        }];
        expect((await getTransferRequestDetail(ORG, 't-1', MEMBER))?.userId).toBe(ME);

        const sel = selectFor('hr_transfer_requests');
        expect(sel).not.toContain('admin_notes');
        expect(sel).toContain('user_id'); // the ownership gate reads it
    });

    it('a recruiter still gets the full transfer column list', async () => {
        // The other direction: narrowing everyone would break the desk (interviews are read on people_interviews).
        h.calls = [];
        h.rowsByTable['hr_transfer_requests'] = [{
            id: 't-1', organization_id: ORG, user_id: SOMEONE_ELSE, target_unit_id: 2,
            reason: 'r', status: 'Pending', admin_notes: 'staff only', created_at: 'x', updated_at: 'y',
        }];
        await getTransferRequestDetail(ORG, 't-1', RECRUITER);
        expect(selectFor('hr_transfer_requests')).toContain('admin_notes');
    });

});

// ---------------------------------------------------------------------------
// 5. An internal-affairs case file is not "my application"
// ---------------------------------------------------------------------------
// Column narrowing hides the report body. It does NOT hide the row, and the row
// is the tip-off: AddCaseFileModal files a case with referral 'INTERNAL_CASE'
// against a member BY RSI HANDLE, createHRApplication resolves linked_user_id
// from that handle, so the case lands squarely inside the subject's own
// self-service scope. MyApplicationsTab then renders it — referral source,
// status, assigned recruiter, date — as an application they never submitted.
//
// That one the member filed themselves (RequestClearanceModal), so hiding it
// would break the feature.
const APP_CASE_FILE = {
    ...APP_MINE, id: 'app-case', referral_source: 'INTERNAL_CASE', notes: 'IA report',
};
const APP_VETTING = { ...APP_MINE, id: 'app-vetting', referral_source: 'SECURITY_VETTING' };
const APP_NO_REFERRAL = { ...APP_MINE, id: 'app-plain', referral_source: null };

describe('internal-affairs case files are withheld from their subject', () => {
    it('the bundle omits the case file and keeps the member\'s real applications', async () => {
        h.rowsByTable['hr_applications'] = [APP_CASE_FILE, APP_VETTING, APP_NO_REFERRAL];
        const state = await getHRState(ORG, MEMBER);

        expect((state.hr.applicants ?? []).map((a: any) => a.id).sort())
            .toEqual(['app-plain', 'app-vetting']);
    });

    it('a NULL referral source survives — the three-valued-logic trap', async () => {
        // `referral_source <> 'INTERNAL_CASE'` is NULL for a NULL column, so a bare
        // .not(…, 'eq', …) would silently empty the tab for every ordinary
        // application. The null leg of the .or() is load-bearing.
        h.rowsByTable['hr_applications'] = [APP_NO_REFERRAL];
        const state = await getHRState(ORG, MEMBER);
        expect((state.hr.applicants ?? []).map((a: any) => a.id)).toEqual(['app-plain']);
    });

    it('excludes it in the QUERY, not after the fetch', async () => {
        // Same reason as the self scope: the read is capped at
        // HR_SELF_SERVICE_LIMIT, so anything filtered afterwards can be the row
        // that fell out of the window.
        h.rowsByTable['hr_applications'] = [APP_VETTING];
        await getHRState(ORG, MEMBER);
        const call = h.calls.find(c => c.table === 'hr_applications')!;
        expect(call.or.join('|')).toContain('referral_source.neq.INTERNAL_CASE');
        expect(call.or.join('|')).toContain('referral_source.is.null');
    });

    // The by-id detail (the realtime re-leak path) is retired with its id-ful signal; the bundle is the one path.
    it('a recruiter sees case files in the bundle — this is their tool', async () => {
        h.rowsByTable['hr_applications'] = [APP_CASE_FILE, APP_VETTING];
        const state = await getHRState(ORG, RECRUITER);
        expect((state.hr.applicants ?? []).map((a: any) => a.id)).toContain('app-case');
    });

    it('an interview attached to a case file does not leak through the interview leg', async () => {
        // getOwnHRInterviews takes its application ids from the applications the
        // member is entitled to, so dropping the case file drops its interviews.
        h.rowsByTable['hr_applications'] = [APP_CASE_FILE];
        await getHRState(ORG, MEMBER);
        const ins = h.calls.filter(c => c.table === 'hr_interviews').flatMap(c => c.ins);
        expect(ins).not.toContainEqual(['application_id', ['app-case']]);
    });

});
