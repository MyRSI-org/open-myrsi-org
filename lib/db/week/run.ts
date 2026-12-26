// =============================================================================
// The week's read: one call reads the kinds it was asked (a band's, or the kinds a signal touched), each through its own
// gate, each in one slot of the week's lane and inside its own deadline, so a kind that fails or is late never holds another.
// =============================================================================
// Gate order per kind (lib/db/search/gates.ts, imported): the Client, the permission, the module switch (could not be read is
// `failed`), then the reader with the module's own row gate in SQL inside the window. The answer is built field by field: no
// spread, no total, no count, no error text. A kind the viewer may not read is absent; an error, a late read, no slot or a
// switch unread is `failed`, never an empty group; a cap reached, a part unread or a row refused is `partial`. Nothing is
// written: no notice, no realtime event, no audit. A failure logs its kind, its reason and a PostgREST code: never the unit, its
// members, the window or a row's words.

import {
    WEEK_KIND_CAP, WEEK_KIND_SPECS, WEEK_KINDS, WEEK_EDGES, WEEK_WORDS, WEEK_GOV_OWED_RECORDS, weekGovOwedKey,
    type WeekAlso, type WeekAnswer, type WeekEdge, type WeekGroup, type WeekKind, type WeekOwed, type WeekRow, type WeekScope, type WeekZoneSource,
} from '../../week/kinds.js';
import { gateParts, makeGate, type SearchGateMaps } from '../search/gates.js';
import { runBounded, WEEK_DEADLINE_MS } from '../search/limits.js';
import { pgCodeOf } from '../search/text.js';
import { placedClientRoleId } from '../common.js';
import { isNotificationLink } from '../../notificationSpine.js';
import { RenderableDenial } from '../../errors.js';
import { readOwnWeekDays } from '../memberProfiles.js';
import { WEEK_ADAPTERS, type WeekAdapter, type WeekKindRead, type WeekWindow } from './registry.js';
import { readWeekUnit, type WeekUnit } from './scope.js';
import { readWeekOwed } from './owed.js';
import { log as baseLog } from '../../log.js';
import type { DutyMode, User } from '../../../types.js';
import { readWeekDutyMode } from '../dutyCover.js';

const log = baseLog.child({ module: 'db.week' });

export interface RunWeekInput {
    organizationId: string;
    viewer: User;
    scope: WeekScope;
    window: WeekWindow;
    zoneSource: WeekZoneSource;
    /** The kinds asked, or null for every kind. */
    kinds: readonly WeekKind[] | null;
    also: readonly WeekAlso[];
    maps: SearchGateMaps;
    /** Tests only: a shorter deadline, a fixed clock, another registry. */
    deadlineMs?: number;
    nowMs?: number;
    adapters?: Readonly<Record<WeekKind, WeekAdapter | null>>;
}

/** The whole call could not be read (a Client role that cannot be placed, My unit unread): never an empty answer. */
export function weekUnreadableDenial(organizationId: string, userId: number): RenderableDenial {
    return new RenderableDenial(WEEK_WORDS.unreadable, {
        auditEvent: 'week.unreadable', outcome: 'failed', clientCode: 'WEEK_UNREADABLE', httpStatus: 503,
        fields: { organizationId, userId },
    });
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const instant = (v: unknown): number | null => (typeof v === 'string' && v !== '' ? (Number.isFinite(Date.parse(v)) ? Date.parse(v) : null) : null);
const isEdge = (v: unknown): v is WeekEdge => typeof v === 'string' && (WEEK_EDGES as readonly string[]).includes(v);

/** A row rebuilt field by field: an adapter's extra key can never reach the wire. Null for a row that cannot be sent whole. */
export function wireRow(kind: WeekKind, r: WeekRow): WeekRow | null {
    if (!r || r.kind !== kind || instant(r.at) === null || !isNotificationLink(r.link)) return null;
    if (r.endsAt !== null && r.endsAt !== undefined && instant(r.endsAt) === null) return null;
    const out: WeekRow = {
        kind, id: String(r.id), title: String(r.title ?? ''), sub: String(r.sub ?? ''), at: r.at,
        endsAt: typeof r.endsAt === 'string' ? r.endsAt : null, link: r.link, mine: r.mine === true,
    };
    if (isEdge(r.edge)) out.edge = r.edge;
    if (typeof r.status === 'string' && r.status !== '') out.status = r.status;
    const people = Array.isArray(r.people) ? r.people.filter(isId) : [];
    if (people.length > 0) out.people = people;
    if (r.classified === true) out.classified = true;
    return out;
}

/** In the week: a span overlaps the window; a point row's instant is inside it. */
function inWindow(row: WeekRow, w: WeekWindow): boolean {
    const at = instant(row.at) as number;
    const ends = row.endsAt === null ? null : instant(row.endsAt);
    return ends === null ? at >= w.startsMs && at < w.endsMs : at < w.endsMs && ends > w.startsMs;
}

const byTime = (a: WeekRow, b: WeekRow): number =>
    (instant(a.at) as number) - (instant(b.at) as number) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A kind's group from its read: rows sent whole, in the week, by time, cut at the cap; `partial` when anything is unproved. */
function groupOf(kind: WeekKind, read: WeekKindRead, window: WeekWindow, cap: number, partFailed: boolean, organizationId: string): WeekGroup {
    const sent: WeekRow[] = [];
    let refused = false;
    for (const r of Array.isArray(read.rows) ? read.rows : []) {
        const row = wireRow(kind, r);
        if (row === null) { refused = true; continue; }
        if (inWindow(row, window)) sent.push(row);
    }
    if (refused) log.warn('week: a row could not be sent whole', { organizationId, kind, reason: 'row_refused' });
    sent.sort(byTime);
    const more = read.more === true || sent.length > cap;
    return {
        kind,
        state: more || read.partial === true || partFailed || refused ? 'partial' : 'server',
        rows: sent.slice(0, cap),
        more,
    };
}

const failedGroup = (kind: WeekKind): WeekGroup => ({ kind, state: 'failed', rows: [], more: false });

/** Run one week call. Never throws for a kind: each answers alone. Throws for the whole call only in words (a refusal). */
export async function runWeek(input: RunWeekInput): Promise<WeekAnswer> {
    const { organizationId, viewer, scope, window } = input;
    if (!organizationId) throw new Error('runWeek: organizationId is required');
    const adapters = input.adapters ?? WEEK_ADAPTERS;
    const deadlineMs = input.deadlineMs ?? WEEK_DEADLINE_MS;
    const nowMs = input.nowMs ?? Date.now();

    // A Client role that cannot be placed fails the whole call, never an empty answer; a Client is refused (the namespace
    // refuses them first; held again so the read can never outlive that).
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) throw weekUnreadableDenial(organizationId, viewer.id);
    if (viewer.roleId === clientRoleId) {
        throw new RenderableDenial('This area is not available to clients.', {
            auditEvent: 'authz.client_namespace.denied', outcome: 'denied', clientCode: 'WEEK_CLIENT', httpStatus: 403,
            fields: { organizationId, userId: viewer.id },
        });
    }

    // My unit, in the week's lane: refused in words, or unread (the whole call: the kinds cannot be scoped without it).
    let unit: WeekUnit | null = null;
    if (scope === 'unit') {
        const outcome = await runBounded(organizationId, 1, deadlineMs, () => readWeekUnit(organizationId, viewer), 'week');
        if (!outcome.ok) {
            if (outcome.error instanceof RenderableDenial) throw outcome.error;
            log.warn('week: the unit could not be read', { organizationId, reason: outcome.reason, code: pgCodeOf(outcome.error) });
            throw weekUnreadableDenial(organizationId, viewer.id);
        }
        unit = outcome.value;
    }

    // The duty mode, once a call and only when a kind asks (watch and shift): a lazy memo read inside the asking kind's slot,
    // never an eager read beside the kinds (that would send it when neither runs, and outside the lane's pace).
    let dutyModeRead: Promise<DutyMode> | null = null;
    const dutyMode = (): Promise<DutyMode> => (dutyModeRead ??= readWeekDutyMode(organizationId));

    const gate = makeGate(organizationId, viewer, input.maps);
    const asked = WEEK_KINDS.filter((k) => (input.kinds === null || input.kinds.includes(k))
        && WEEK_KIND_SPECS[k].scopes.includes(scope) && adapters[k] !== null);

    const groupsP = Promise.all(asked.map(async (kind): Promise<WeekGroup | null> => {
        const adapter = adapters[kind] as WeekAdapter;
        const parts = adapter.parts.filter((p) => p.scopes.includes(scope));
        if (parts.length === 0 || !adapter.scopes.includes(scope)) return null;
        const held = await gateParts(gate, parts);
        if (held === null) return null;
        // Off is absent; a switch that could not be read is `failed`.
        if (held.open.length === 0) return held.failed.length > 0 ? failedGroup(kind) : null;
        const outcome = await runBounded(organizationId, adapter.statements, deadlineMs, () => adapter.read({
            organizationId, viewer, scope, window, unit, parts: held.open.map((p) => p.key), cap: WEEK_KIND_CAP, nowMs, clientRoleId, dutyMode,
        }), 'week');
        if (!outcome.ok) {
            log.warn('week: a kind did not answer', { organizationId, kind, reason: outcome.reason, code: pgCodeOf(outcome.error) });
            return failedGroup(kind);
        }
        // The module's own mode below the kind's floor: absent, as off is; nothing of the read is sent.
        if (outcome.value.absent === true) return null;
        return groupOf(kind, outcome.value, window, WEEK_KIND_CAP, held.failed.length > 0, organizationId);
    }));

    // Mine only: the owed tag and the declared week, each its own statement in the lane, null when unread.
    const mine = scope === 'mine';
    const owedP: Promise<WeekOwed[] | null> | null = mine && input.also.includes('owed') ? (async () => {
        const entities = new Set(WEEK_KINDS.filter((k) => adapters[k] !== null).map((k) => WEEK_KIND_SPECS[k].entity).filter((e): e is string => e !== null));
        // Government's records are not entities: its owed votes match by the Government record their link names.
        if (adapters.government !== null) for (const r of WEEK_GOV_OWED_RECORDS) entities.add(weekGovOwedKey(r));
        const outcome = await runBounded(organizationId, 1, deadlineMs, () => readWeekOwed(organizationId, viewer.id, entities), 'week');
        if (outcome.ok) return outcome.value;
        log.warn('week: the owed rows could not be read', { organizationId, reason: outcome.reason, code: pgCodeOf(outcome.error) });
        return null;
    })() : null;
    const freeP: Promise<number | null> | null = mine && input.also.includes('free') ? (async () => {
        const outcome = await runBounded(organizationId, 1, deadlineMs, () => readOwnWeekDays(organizationId, viewer.id), 'week');
        if (outcome.ok) return outcome.value;
        log.warn('week: the declared week could not be read', { organizationId, reason: outcome.reason, code: pgCodeOf(outcome.error) });
        return null;
    })() : null;

    const [groups, owed, freeDays] = await Promise.all([groupsP, owedP, freeP]);
    const answer: WeekAnswer = {
        zone: window.zone,
        zoneSource: input.zoneSource,
        from: window.from,
        to: window.to,
        scope,
        unit: unit === null ? null : { name: unit.name },
        groups: groups.filter((g): g is WeekGroup => g !== null).map((g) => ({ kind: g.kind, state: g.state, rows: g.rows, more: g.more })),
    };
    if (freeP !== null) answer.freeDays = freeDays === null || freeDays === undefined ? null : freeDays;
    if (owedP !== null) answer.owed = owed === null || owed === undefined ? null : owed.map((o) => ({ link: o.link, verb: o.verb }));
    return answer;
}
