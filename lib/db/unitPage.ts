// =============================================================================
// The member-facing unit page.
// =============================================================================
// One read for the page that replaces MyUnitView's assembly: who is in it, who leads it, the hulls its members fly, what it has
// done, availability now, the lead's view (what the unit owes) and the feed. Every part reuses the reader that already
// owns it, never a second copy:
//   access       — lib/db/system.ts resolveUnitAccess, the rule the feed's actions (assertUnitAccess) read;
//   feed         — getUnitFeed, as unit:get_feed serves it (posting and deleting stay unit:create_post / unit:delete_post);
//   availability — lib/db/duty.ts getDutyBoard, the viewer's own projection, narrowed to the unit's members;
//   its hulls    — lib/db/fleetFilters.ts: the members' live hulls, each through projectHull for THIS viewer;
//   what it did  — the record's operations legs (memberRecord.ts operationFullLegs: the Operations verdict, PIN and drafts
//                  included, lib/db/markerGate.ts in SQL); what it owes — the structure checker (structureMeets.ts,
//                  lib/structure/requirements.ts): members short of the bar of a seat they hold. Advice only, for the
//                  lead or a unit manager (the editor's own rule). Ruling 7: a RESTRICTED unit is a count to an
//                  outsider: the head, the lead and the member count, nothing else (no names, no feed, no hulls, no
//                  operations, no availability). Members, the lead and units:view_all holders read it all. A Client
//                  never reaches here (SUBSET_DENIED_TO_CLIENTS, by the Client ROLE ID) and is refused again below
//                  (null). Each section is `unavailable` when its read fails, never an empty list.
import type {
    DutyShiftWire, FleetHull, MemberChipData, RecordRead, UnitOperationRow, UnitOwedRow, UnitPage, UnitPageHead, UnitPost, User,
} from '../../types.js';
import { OperationStatus } from '../../types.js';
import { supabase, getSystemRoles, moduleSwitchOf } from './common.js';
import { resolveUnitAccess, getUnitFeed, type UnitAccessVerdict } from './system.js';
import { getDutyBoard } from './duty.js';
import { readAwayUntil } from './absences.js';
import { readMembersHulls, projectHull, fleetManages } from './fleetFilters.js';
import { operationFullLegs } from './memberRecord.js';
import { unheldMarkerEmbed } from './markerGate.js';
import { OP_MARKING_COLS, isClassifiedOpRow, type OpMarkingRow } from '../operations/classified.js';
import { readPositionBars } from './structure.js';
import { heldPositionsOf, type HoldingEmbedRow } from './mappers.js';
import { OPEN_HOLDINGS_ONLY } from './positionHoldings.js';
import { readMemberFacts, readRankLadder, awardIdsOf, memberLabel, notClientFilter } from './structureMeets.js';
import { meetsPosition } from '../structure/requirements.js';
import { toChipData } from '../memberChip.js';
import { listMetaOf } from '../listMeta.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { SecurityDenial } from '../errors.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.unitPage' });

/** Members listed on the page (a unit past it says so through membersMeta; the count stays exact). */
export const UNIT_MEMBERS_CAP = 500;
/** The unit's newest concluded operations shown (`more` says whether there are older ones). */
export const UNIT_OPS_CAP = 10;

const UNIT_HEAD_COLS = 'id, name, motto, description, logo_url, banner_url, parent_unit_id, is_restricted';
/**
 * A member as the page shows them: the chip's fields, and every position they hold (the open ones are kept by
 * heldPositionsOf), which the lead's view judges.
 */
const UNIT_MEMBER_SELECT = 'id, name, display_name, avatar_url, tenure_start_date, created_at, '
    + 'rank:ranks(name, icon_url), holdings:user_hr_position_history!user_hr_position_history_user_id_fkey(id, started_at, ended_at, position:personnel_positions(id, name)), '
    + 'profile:member_profiles!member_profiles_user_id_fkey(callsign)';
/** With its marking: a classified operation's name is drawn out of a report's picture. */
const UNIT_OP_SELECT = `id, name, status, ran_at:operation_ran_at, ${OP_MARKING_COLS}`;

interface MemberRow {
    id: number; name: string | null; display_name: string | null; avatar_url: string | null;
    tenure_start_date: string | null; created_at: string | null;
    rank?: { name?: string | null; icon_url?: string | null } | null;
    holdings?: HoldingEmbedRow[] | null;
    profile?: { callsign?: string | null } | Array<{ callsign?: string | null }> | null;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

async function settle<T>(section: string, organizationId: string, read: () => Promise<T>): Promise<RecordRead<T>> {
    try {
        return { state: 'ok', data: await read() };
    } catch (err) {
        log.warn('unit page: a section could not be read', { organizationId, section, err });
        return { state: 'unavailable' };
    }
}

/**
 * A member as the unit page draws them. No unit: on the unit's own page it would only repeat the page's name on every
 * row (pass [#1i] draws one line a member), and the lead may sit in another unit, which this read does not name.
 */
function chipOf(row: MemberRow, awayUntil: ReadonlyMap<number, string> | null): MemberChipData {
    const profile = Array.isArray(row.profile) ? row.profile[0] : row.profile;
    return toChipData({
        id: row.id,
        name: memberLabel({ name: row.name, display_name: row.display_name }),
        avatarUrl: row.avatar_url,
        callsign: profile?.callsign ?? null,
        rank: row.rank ? { name: row.rank.name, iconUrl: row.rank.icon_url } : null,
        position: heldPositionsOf(row.holdings)[0] ?? null,
        tenureStartDate: row.tenure_start_date,
        createdAt: row.created_at,
        awayUntil: awayUntil?.get(row.id) ?? null,
    });
}

async function countMembers(organizationId: string, unitId: number, clientRoleId: number | null): Promise<number> {
    if (clientRoleId === null) throw new Error('the Client role could not be placed');
    const { count, error } = await supabase.from('users')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('unit_id', unitId)
        .is('deleted_at', null)
        .or(notClientFilter(clientRoleId));
    if (error || typeof count !== 'number') throw new Error(`member count: ${error?.code ?? 'no count'}`);
    return count;
}

async function readMembers(organizationId: string, unitId: number, clientRoleId: number | null): Promise<MemberRow[]> {
    if (clientRoleId === null) throw new Error('the Client role could not be placed');
    // The unit's live members, Clients aside, all in SQL (so the meta is honest), to the cap.
    const { data, error } = await supabase.from('users')
        .select(UNIT_MEMBER_SELECT)
        .eq('organization_id', organizationId)
        .eq('unit_id', unitId)
        .is('deleted_at', null)
        .is(OPEN_HOLDINGS_ONLY, null)
        .or(notClientFilter(clientRoleId))
        .order('id', { ascending: true })
        .limit(UNIT_MEMBERS_CAP);
    if (error) throw new Error(`members: ${error.code ?? 'read failed'}`);
    return (data ?? []) as unknown as MemberRow[];
}

/** The lead's chip: live, in the org, not a Client; null when the unit has none (or they left). */
async function readLead(organizationId: string, leaderId: number | null, clientRoleId: number | null, fromMembers: MemberRow[] | null): Promise<MemberRow | null> {
    if (!isId(leaderId)) return null;
    const inUnit = fromMembers?.find((m) => m.id === leaderId);
    if (inUnit) return inUnit;
    if (clientRoleId === null) throw new Error('the Client role could not be placed');
    const { data, error } = await supabase.from('users')
        .select(UNIT_MEMBER_SELECT)
        .eq('id', leaderId)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .is(OPEN_HOLDINGS_ONLY, null)
        .or(notClientFilter(clientRoleId))
        .maybeSingle();
    if (error) throw new Error(`lead: ${error.code ?? 'read failed'}`);
    return (data as unknown as MemberRow | null) ?? null;
}

/** One leg's base: the unit's concluded operations, newest first, one past the cap (the legs add the viewer's gate). */
function unitOperationQuery(organizationId: string, unitId: number, select: string) {
    return supabase.from('operations')
        .select(select)
        .eq('organization_id', organizationId)
        .eq('unit_id', unitId)
        .eq('status', OperationStatus.Concluded)
        .order('operation_ran_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(UNIT_OPS_CAP + 1);
}
type UnitOperationQuery = ReturnType<typeof unitOperationQuery>;

/** The unit's concluded operations the viewer may open, newest first (the record's legs, over unit_id). Exported for its test. */
export async function readUnitOperations(organizationId: string, unitId: number, viewer: User): Promise<{ rows: UnitOperationRow[]; more: boolean }> {
    // The Operations verdict's full read (operationFullLegs): a PIN operation or a draft the viewer neither commands nor sits
    // on nor deputises is a stub or hidden there, so it is no row here.
    const legs = operationFullLegs<UnitOperationQuery>(organizationId, viewer, (gated, _head, embeds) => unitOperationQuery(organizationId, unitId,
        `${UNIT_OP_SELECT}${gated ? `, ${unheldMarkerEmbed('operation_limiting_markers')}` : ''}${embeds}`));
    const results = await Promise.all(legs.map((leg) => leg(false)));
    const seen = new Set<string>();
    const union: Array<UnitOperationRow & { ms: number }> = [];
    results.forEach((res, i) => {
        if (res.error) throw new Error(`operations ${i}: ${res.error.code ?? 'error'}`);
        for (const raw of (res.data ?? []) as Array<OpMarkingRow & { id?: unknown; name?: unknown; ran_at?: unknown }>) {
            const ms = typeof raw.ran_at === 'string' ? Date.parse(raw.ran_at) : NaN;
            if (typeof raw.id !== 'string' || !Number.isFinite(ms)) throw new Error('operations: a row with no id or run date');
            if (seen.has(raw.id)) continue;
            seen.add(raw.id);
            union.push({ id: raw.id, name: typeof raw.name === 'string' ? raw.name : '', at: raw.ran_at as string, ms, ...(isClassifiedOpRow(raw) ? { classified: true as const } : {}) });
        }
    });
    union.sort((a, b) => b.ms - a.ms || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return { rows: union.slice(0, UNIT_OPS_CAP).map(({ id, name, at, classified }) => ({ id, name, at, ...(classified ? { classified } : {}) })), more: union.length > UNIT_OPS_CAP };
}

/** The lead's view: each member short of the bar of a position they hold, every one. */
async function readOwed(organizationId: string, members: MemberRow[], chips: ReadonlyMap<number, MemberChipData>, nowMs: number): Promise<UnitOwedRow[]> {
    const seats = [...new Set(members.flatMap((m) => heldPositionsOf(m.holdings).map((p) => p.id)))].filter(isId);
    if (seats.length === 0) return [];
    const bars = await readPositionBars(organizationId, seats);
    if (bars.size === 0) return [];
    const { certificationIds, specialisationIds } = awardIdsOf([...bars.values()].map((b) => b.bar));
    const [facts, ladder] = await Promise.all([
        readMemberFacts(organizationId, certificationIds, specialisationIds, nowMs),
        readRankLadder(organizationId),
    ]);
    const inUnit = new Set(members.map((m) => m.id));
    const out: UnitOwedRow[] = [];
    for (const f of facts) {
        if (!inUnit.has(f.userId)) continue;
        const chip = chips.get(f.userId);
        if (!chip) continue;
        for (const seat of f.positionIds) {
            if (!isId(seat)) continue;
            const held = bars.get(seat);
            if (!held) continue;
            const r = meetsPosition(f, held.bar, ladder, nowMs);
            if (!r.meets) out.push({ member: chip, position: { id: seat, name: held.name }, met: r.met, of: r.of, gaps: r.gaps });
        }
    }
    return out;
}

/**
 * The `unit_page` read. Null for a bad id, a unit not in this org, or a Client viewer (one 404). Throws only when the
 * unit itself cannot be read (the route answers in words).
 */
export async function getUnitPage(
    organizationId: string,
    unitId: number,
    viewer: User,
    opts?: { clientRoleId: number | null },
    nowMs: number = Date.now(),
): Promise<UnitPage | null> {
    if (!organizationId) throw new Error('getUnitPage: organizationId is required');
    if (!isId(unitId) || !viewer || !isId(viewer.id)) return null;
    if (viewer.organizationId !== undefined && viewer.organizationId !== organizationId) return null;

    const clientRoleId = opts ? opts.clientRoleId : await getSystemRoles(organizationId)
        .then((r) => (isId(r?.client?.id) ? r.client.id : null)).catch(() => null);
    // The belt under SUBSET_DENIED_TO_CLIENTS: a Client has no unit page. A Client role that cannot be placed answers
    // nobody (fail closed), as the gate above it does.
    if (clientRoleId === null || viewer.roleId === clientRoleId) return null;

    const { data: unitRow, error: unitError } = await supabase.from('units')
        .select(UNIT_HEAD_COLS)
        .eq('id', unitId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (unitError) throw new Error("This unit couldn't be checked. Try again.");
    if (!unitRow) return null;
    const u = unitRow as { id: number; name: string; motto: string | null; description: string | null; logo_url: string | null; banner_url: string | null; parent_unit_id: number | null; is_restricted: boolean | null };
    const unit: UnitPageHead = {
        id: u.id, name: u.name, motto: u.motto ?? null, description: u.description ?? null,
        logoUrl: u.logo_url ?? null, bannerUrl: u.banner_url ?? null, parentUnitId: u.parent_unit_id ?? null, isRestricted: !!u.is_restricted,
    };

    let verdict: UnitAccessVerdict;
    try {
        verdict = await resolveUnitAccess(unitId, viewer.id, organizationId, { full: true });
    } catch (e) {
        if (e instanceof SecurityDenial) return null;
        throw e;
    }

    const away = await settle('away', organizationId, () => readAwayUntil(organizationId, new Date(nowMs)));
    const awayUntil = away.state === 'ok' ? away.data : null;

    // ── Ruling 7: an outsider of a restricted unit reads a count, and who to ask. ──
    if (verdict.access === 'outsider') {
        const [memberCount, lead] = await Promise.all([
            settle('member_count', organizationId, () => countMembers(organizationId, unitId, clientRoleId)),
            settle('lead', organizationId, async () => {
                const row = await readLead(organizationId, verdict.leaderId, clientRoleId, null);
                return row ? chipOf(row, awayUntil) : null;
            }),
        ]);
        return { unit, access: 'outsider', lead, memberCount };
    }

    const perms = viewer.permissions ?? [];
    const may = {
        post: true,
        // The delete action's own test (unit:delete_post): the author, the lead, or a units:view_all holder.
        moderate: verdict.access === 'lead' || perms.includes('units:view_all'),
        // The editor's own rule (assertUnitDetailsEditor): admin:config:units, the lead, or unit:manage:own in the unit.
        edit: permissionSatisfied(perms, 'admin:config:units') || verdict.access === 'lead'
            || (verdict.access === 'member' && permissionSatisfied(perms, 'unit:manage:own')),
    };

    const membersRead = await settle('members', organizationId, () => readMembers(organizationId, unitId, clientRoleId));
    const memberRows = membersRead.state === 'ok' ? membersRead.data : null;
    const chips = new Map<number, MemberChipData>((memberRows ?? []).map((m) => [m.id, chipOf(m, awayUntil)]));

    const [memberCount, lead, feed, board, hulls, operations, owes] = await Promise.all([
        settle('member_count', organizationId, () => countMembers(organizationId, unitId, clientRoleId)),
        settle('lead', organizationId, async () => {
            const row = await readLead(organizationId, verdict.leaderId, clientRoleId, memberRows);
            return row ? chips.get(row.id) ?? chipOf(row, awayUntil) : null;
        }),
        settle<UnitPost[]>('feed', organizationId, () => getUnitFeed(unitId, organizationId)),
        getDutyBoard(organizationId, viewer),
        (async (): Promise<RecordRead<FleetHull[]> | undefined> => {
            if (!permissionSatisfied(perms, 'fleet:view')) return undefined;
            const on = await moduleSwitchOf(organizationId, 'fleet');
            if (on === false) return undefined;
            if (on === null || !memberRows || clientRoleId === null) return { state: 'unavailable' };
            return settle('hulls', organizationId, async () => {
                const rows = await readMembersHulls(organizationId, memberRows.map((m) => m.id));
                const manage = fleetManages(viewer);
                return rows.map((r) => projectHull(r, viewer, { manage, clientRoleId })).filter((h): h is FleetHull => h !== null);
            });
        })(),
        (async (): Promise<RecordRead<{ rows: UnitOperationRow[]; more: boolean }> | undefined> => {
            if (!permissionSatisfied(perms, 'operations:view')) return undefined;
            const on = await moduleSwitchOf(organizationId, 'operations');
            if (on === false) return undefined;
            if (on === null) return { state: 'unavailable' };
            return settle('operations', organizationId, () => readUnitOperations(organizationId, unitId, viewer));
        })(),
        (async (): Promise<RecordRead<UnitOwedRow[]> | undefined> => {
            if (!may.edit) return undefined;
            if (!memberRows) return { state: 'unavailable' };
            return settle('owes', organizationId, () => readOwed(organizationId, memberRows, chips, nowMs));
        })(),
    ]);

    // Availability now: the viewer's own board, narrowed to the unit. A board that could not be read, or that this
    // viewer may not see the rows of, says so; the away line rides on each member's chip.
    let availability: UnitPage['availability'];
    if (!memberRows) {
        availability = { mode: board.mode, onDuty: null, shifts: [], unknown: true };
    } else {
        const ids = new Set(memberRows.map((m) => m.id));
        const shifts: DutyShiftWire[] = board.shifts.filter((s) => ids.has(s.userId));
        const readable = !board.unknown && !board.shiftsWithheld && board.mode !== 'off';
        availability = {
            mode: board.mode,
            onDuty: readable ? shifts.filter((s) => s.state !== 'lapsed').length : null,
            shifts,
            ...(board.unknown ? { unknown: true as const } : {}),
            ...(board.shiftsWithheld ? { shiftsWithheld: true as const } : {}),
        };
    }

    const page: UnitPage = {
        unit,
        access: verdict.access,
        lead,
        memberCount,
        members: membersRead.state === 'ok' ? { state: 'ok', data: [...chips.values()] } : { state: 'unavailable' },
        membersMeta: memberRows ? listMetaOf(memberRows, UNIT_MEMBERS_CAP) : null,
        availability,
        feed,
        may,
    };
    if (hulls) page.hulls = hulls;
    if (operations) page.operations = operations;
    if (owes) page.owes = owes;
    return page;
}
