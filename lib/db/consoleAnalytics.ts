// Analytics, counted on the SERVER under each figure's own scope.
//
// A permission-scoped figure SAYS so. Requests are read through the request board's own scope resolver (lib/db.ts
// viewerRowScope, handed in by the query handler): a board viewer's figures are the org's ('org'), anyone else's are
// their own ('yours'). Operations are those Active now — the org's for operations:manage, otherwise only the ones the
// viewer can see (lib/opVisibility.ts, 'visible'), and absent with Operations off. Clients only for
// admin:view:clients; open applications only for an HR case permission while HR is on. A block the viewer may not see
// is absent; a read that failed or was cut is `unavailable`.

import { supabase, isModuleOn } from './common.js';
import { countExactly, readExactly } from './exactReads.js';
import { clientRoleIdOf } from './structureMeets.js';
import { log as baseLog } from '../log.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { viewerCanSeeOperation, type OpViewer } from '../opVisibility.js';
import { HR_CASE_FILE_PERMS } from '../hrPerms.js';
import { TERMINAL_REQUEST_STATUSES } from '../requestStates.js';
import { ApplicationStatus, ServiceRequestStatus, type AdminAnalytics, type AnalyticsRange, type ConsoleBlock, type RequestOutcomes } from '../../types.js';

const log = baseLog.child({ module: 'db.consoleAnalytics' });

export const ANALYTICS_RANGES: readonly AnalyticsRange[] = ['7d', '30d', '6m'];
export const isAnalyticsRange = (v: unknown): v is AnalyticsRange => typeof v === 'string' && (ANALYTICS_RANGES as readonly string[]).includes(v);

/** The most rows one figure reads; past it the figure is unavailable, never a part. */
export const ANALYTICS_ROW_CAP = 20_000;
/** Member joins are drawn for this many months, whatever the range (1o's fourth chart). */
export const JOIN_MONTHS = 6;

const DAY_MS = 24 * 60 * 60 * 1000;
/** An application still being decided (the open ones: Analytics' tile and the Modules page's HR figure). */
export const OPEN_APPLICATION_STATUSES = [ApplicationStatus.Applied, ApplicationStatus.Screening, ApplicationStatus.Interviewing, ApplicationStatus.OnHold, ApplicationStatus.Offered];

const ok = <T>(data: T): ConsoleBlock<T> => ({ state: 'ok', data });
const UNAVAILABLE = { state: 'unavailable' } as const;
async function block<T>(what: string, organizationId: string, read: () => Promise<T>): Promise<ConsoleBlock<T>> {
    try {
        return ok(await read());
    } catch (err) {
        log.warn('analytics: a figure could not be read', { organizationId, what, err });
        return UNAVAILABLE;
    }
}

const startOfUtcDay = (ms: number): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const startOfUtcMonth = (ms: number, back = 0): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1); };

/** The range's buckets, oldest first: a UTC day each for 7d / 30d, a UTC calendar month each for 6m. */
export function analyticsBuckets(range: AnalyticsRange, nowMs: number): Array<{ key: string; start: number; end: number }> {
    if (range === '6m') {
        return Array.from({ length: 6 }, (_, i) => {
            const start = startOfUtcMonth(nowMs, 5 - i);
            const end = startOfUtcMonth(start, -1);
            return { key: new Date(start).toISOString().slice(0, 7), start, end };
        });
    }
    const days = range === '7d' ? 7 : 30;
    const today = startOfUtcDay(nowMs);
    return Array.from({ length: days }, (_, i) => {
        const start = today - (days - 1 - i) * DAY_MS;
        return { key: new Date(start).toISOString().slice(0, 10), start, end: start + DAY_MS };
    });
}

const bucketOf = (buckets: ReadonlyArray<{ start: number; end: number }>, iso: string | null): number => {
    if (!iso) return -1;
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return -1;
    return buckets.findIndex((b) => t >= b.start && t < b.end);
};

/**
 * The request board's scope for this viewer (lib/db.ts viewerRowScope): null = no rows (fail closed). `scopeSaturated`:
 * the viewer's responder list was cut at its cap, so a count over it would be short — the figure is unavailable.
 */
export interface AnalyticsRequestScope { isBoardViewer: boolean; orFilter: string | null; scopeSaturated?: boolean }

/** The viewer as the query handler resolves it (toUser's shape: permissions, clearance, markers). */
export type AnalyticsViewer = OpViewer & { id: number; permissions?: string[] | null };

type RequestRow = { id: string; created_at: string; closed_at: string | null; status: string; service_type: string | null };

function requestQuery(organizationId: string, scope: AnalyticsRequestScope, head: boolean) {
    let q = supabase.from('service_requests').select(head ? 'id' : 'id, created_at, closed_at, status, service_type', head ? { count: 'exact', head: true } : undefined)
        .eq('organization_id', organizationId);
    if (scope.orFilter) q = q.or(scope.orFilter);
    return q;
}

/**
 * What a filed request came to, in 1o's five words: its status TODAY — still in flight is `active`; a game error, a
 * failure and a refusal are one ("Failed or refused"). Null for a status this build does not know.
 */
export function requestOutcome(status: string): keyof RequestOutcomes | null {
    const S = ServiceRequestStatus;
    switch (status) {
        case S.Success: return 'success';
        case S.Cancelled: return 'cancelled';
        case S.Aborted: return 'aborted';
        case S.Failed: case S.GameError: case S.Refused: return 'failedOrRefused';
        case S.Submitted: case S.Triaged: case S.Accepted: case S.InProgress: return 'active';
        default: return null;
    }
}
const noOutcomes = (): RequestOutcomes => ({ success: 0, active: 0, cancelled: 0, aborted: 0, failedOrRefused: 0 });

async function requestsFigure(organizationId: string, scope: AnalyticsRequestScope, from: string, buckets: ReturnType<typeof analyticsBuckets>) {
    const filed = await readExactly<RequestRow>('the requests filed in the range', ANALYTICS_ROW_CAP,
        () => requestQuery(organizationId, scope, true).gte('created_at', from),
        (a, b) => requestQuery(organizationId, scope, false).gte('created_at', from).order('id', { ascending: true }).range(a, b));
    const closed = await readExactly<RequestRow>('the requests closed in the range', ANALYTICS_ROW_CAP,
        () => requestQuery(organizationId, scope, true).gte('closed_at', from).in('status', [...TERMINAL_REQUEST_STATUSES]),
        (a, b) => requestQuery(organizationId, scope, false).gte('closed_at', from).in('status', [...TERMINAL_REQUEST_STATUSES])
            .order('id', { ascending: true }).range(a, b));
    // 1o's mission outcomes and its stacked seven-day activity: the requests FILED in the range (each bucket, the day or
    // month it was filed), by what each came to — the in-flight ones included, so success rate = success / filed.
    const outcomes = noOutcomes();
    const activity = buckets.map((b) => ({ bucket: b.key, filed: 0, closed: 0, outcomes: noOutcomes() }));
    for (const r of filed) {
        const o = requestOutcome(r.status);
        if (o) outcomes[o] += 1;
        const i = bucketOf(buckets, r.created_at);
        if (i >= 0) {
            activity[i].filed += 1;
            if (o) activity[i].outcomes[o] += 1;
        }
    }
    for (const r of closed) { const i = bucketOf(buckets, r.closed_at); if (i >= 0) activity[i].closed += 1; }
    const S = ServiceRequestStatus;
    const succeeded = closed.filter((r) => r.status === S.Success).length;
    const failed = closed.filter((r) => r.status === S.Failed || r.status === S.GameError).length;
    const stoodDown = closed.filter((r) => r.status === S.Cancelled || r.status === S.Refused || r.status === S.Aborted).length;
    const byTypeMap = new Map<string, number>();
    for (const r of filed) { const t = r.service_type ?? 'Other'; byTypeMap.set(t, (byTypeMap.get(t) ?? 0) + 1); }
    const byType = [...byTypeMap.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
    const { data: types, error } = await supabase.from('service_types').select('name').eq('organization_id', organizationId).eq('is_active', true)
        .order('name', { ascending: true }).limit(500);
    if (error) throw new Error('analytics: the service types could not be read');
    const typesNotRequested = ((types ?? []) as Array<{ name: string }>).map((t) => t.name).filter((n) => !byTypeMap.has(n));
    return {
        scope: (scope.isBoardViewer ? 'org' : 'yours') as 'org' | 'yours',
        filed: filed.length, closed: closed.length, succeeded, failed, stoodDown, outcomes, activity, byType, typesNotRequested,
    };
}

type OpRow = { id: string; owner_id: number | null; clearance_level: number | null; operation_limiting_markers?: Array<{ marker_id: number }> | null };

/** "2 tonight" (1o): published operations not yet live whose start falls in the next 24 hours. */
export const STARTING_SOON_MS = 24 * 60 * 60 * 1000;

/**
 * The operations reads, UNTYPED and written once for both windows: the typed client parses a select (and its embed) at
 * the type level per chain, and the frontend typecheck sits at the build's 3072 MB ceiling.
 */
interface OpsQuery extends PromiseLike<{ data: unknown; error: unknown; count: number | null }> {
    eq(col: string, val: unknown): OpsQuery;
    gte(col: string, val: string): OpsQuery;
    lt(col: string, val: string): OpsQuery;
    order(col: string, opts?: { ascending?: boolean }): OpsQuery;
    range(from: number, to: number): OpsQuery;
}
type OpsWindow = { status: 'Active' } | { status: 'Scheduled'; from: string; to: string };
const OP_ROW_COLS = 'id, owner_id, clearance_level, operation_limiting_markers(marker_id)';
function opsQuery(organizationId: string, cols: string, head: boolean, w: OpsWindow): OpsQuery {
    const base = (supabase as unknown as { from: (t: string) => { select: (c: string, o?: { count: 'exact'; head: true }) => OpsQuery } })
        .from('operations').select(cols, head ? { count: 'exact', head: true } : undefined)
        .eq('organization_id', organizationId).eq('status', w.status);
    return w.status === 'Scheduled' ? base.gte('scheduled_start', w.from).lt('scheduled_start', w.to) : base;
}

async function operationsFigure(organizationId: string, viewer: AnalyticsViewer, nowMs: number) {
    const active: OpsWindow = { status: 'Active' };
    const soon: OpsWindow = { status: 'Scheduled', from: new Date(nowMs).toISOString(), to: new Date(nowMs + STARTING_SOON_MS).toISOString() };
    if (permissionSatisfied(viewer.permissions, 'operations:manage')) {
        const [activeCount, startingSoon] = await Promise.all([
            countExactly('the active operations', () => opsQuery(organizationId, 'id', true, active)),
            countExactly('the operations starting soon', () => opsQuery(organizationId, 'id', true, soon)),
        ]);
        return { scope: 'org' as const, active: activeCount, startingSoon };
    }
    const sees = (op: OpRow) => viewerCanSeeOperation({
        ownerId: op.owner_id ?? undefined,
        clearanceLevel: op.clearance_level,
        limitingMarkers: (op.operation_limiting_markers ?? []).map((m) => ({ id: m.marker_id })),
    }, viewer);
    const visible = (w: OpsWindow, what: string) => readExactly<OpRow>(what, 1_000,
        () => opsQuery(organizationId, 'id', true, w),
        (a, b) => opsQuery(organizationId, OP_ROW_COLS, false, w).order('id', { ascending: true }).range(a, b));
    const [activeRows, soonRows] = await Promise.all([visible(active, 'the active operations'), visible(soon, 'the operations starting soon')]);
    return { scope: 'visible' as const, active: activeRows.filter(sees).length, startingSoon: soonRows.filter(sees).length };
}

async function clientsFigure(organizationId: string, from: string) {
    const clientRoleId = await clientRoleIdOf(organizationId);
    const base = () => supabase.from('users').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('role_id', clientRoleId).is('deleted_at', null)
        // A departed member sits on the Client role but is not a client.
        .is('departed_at', null);
    const [registered, joinedInRange] = await Promise.all([
        countExactly('the clients', () => base()),
        countExactly('the clients who joined in the range', () => base().gte('created_at', from)),
    ]);
    return { registered, joinedInRange };
}

async function memberJoinsFigure(organizationId: string, nowMs: number) {
    const since = startOfUtcMonth(nowMs, JOIN_MONTHS - 1);
    // A Client role that cannot be placed is unknown — never every Client counted as a member who joined.
    const clientRoleId: number | null = await clientRoleIdOf(organizationId);
    const rows = await readExactly<{ id: number; created_at: string; role_id: number | null }>('the members who joined', ANALYTICS_ROW_CAP,
        () => supabase.from('users').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('deleted_at', null).gte('created_at', new Date(since).toISOString()),
        (a, b) => supabase.from('users').select('id, created_at, role_id')
            .eq('organization_id', organizationId).is('deleted_at', null).gte('created_at', new Date(since).toISOString())
            .order('id', { ascending: true }).range(a, b));
    const months = Array.from({ length: JOIN_MONTHS }, (_, i) => {
        const start = startOfUtcMonth(nowMs, JOIN_MONTHS - 1 - i);
        return { key: new Date(start).toISOString().slice(0, 7), start, end: startOfUtcMonth(start, -1) };
    });
    const joined = months.map((m) => ({ month: m.key, joined: 0 }));
    for (const r of rows) {
        if (clientRoleId !== null && r.role_id === clientRoleId) continue;
        const i = bucketOf(months, r.created_at);
        if (i >= 0) joined[i].joined += 1;
    }
    return joined;
}

/**
 * `admin_analytics?range=` — the four charts and the tiles (1o), each under its own scope. `requestScope` is the
 * request board's answer for this viewer (null = the viewer's identity could not be resolved: no request figures).
 */
export async function getAdminAnalytics(
    organizationId: string,
    viewer: AnalyticsViewer,
    range: AnalyticsRange,
    requestScope: AnalyticsRequestScope | null,
    nowMs: number = Date.now(),
): Promise<AdminAnalytics> {
    if (!organizationId) throw new Error('getAdminAnalytics: organizationId is required');
    const buckets = analyticsBuckets(range, nowMs);
    const from = new Date(buckets[0].start).toISOString();
    const to = new Date(nowMs).toISOString();
    const perms = viewer?.permissions;

    const out: AdminAnalytics = {
        range,
        from,
        to,
        requests: requestScope && requestScope.scopeSaturated !== true
            ? await block('requests', organizationId, () => requestsFigure(organizationId, requestScope, from, buckets))
            : UNAVAILABLE,
        memberJoins: await block('member joins', organizationId, () => memberJoinsFigure(organizationId, nowMs)),
    };
    if (permissionSatisfied(perms, 'operations:view') && await isModuleOn(organizationId, 'operations')) {
        out.operations = await block('operations', organizationId, () => operationsFigure(organizationId, viewer, nowMs));
    }
    if (permissionSatisfied(perms, 'admin:view:clients')) {
        out.clients = await block('clients', organizationId, () => clientsFigure(organizationId, from));
    }
    if (HR_CASE_FILE_PERMS.some((p) => permissionSatisfied(perms, p)) && await isModuleOn(organizationId, 'hr')) {
        out.applications = await block('applications', organizationId, async () => ({
            open: await countExactly('the open applications', () => supabase.from('hr_applications').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('status', OPEN_APPLICATION_STATUSES)),
        }));
    }
    return out;
}
