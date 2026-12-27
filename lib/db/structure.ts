// The console's org chart; units, ranks and positions as ONE structure the console owns.
//
// What lives here:
//   - the `structure` subset (getStructure): the units, the rank ladder and the positions with their bindings,
//     each counted from ONE read of the org's live members; and `?reads=<kind>:<id>` (getStructureReads), what
//     reads one object, generated from the database's own keys.
//   - the position writers on an UN-switched path: create, update, delete, each asserting every id it is handed is
//     this org's BEFORE anything is written (a unit, a rank, a certification, a specialisation — SecurityDenial,
//     never a quiet no-op).
//   - the requirement preview (who a raised bar leaves below it, named, before the save).
//   - the reorders.
//   - the guarded deletes of a unit, a rank, a position, a certification and a specialisation: refused IN WORDS
//     while a live member or a record still points at it, the way out named; members who have LEFT are unlinked
//     first (their rows would otherwise block a delete nobody can clear).
//
// EVERYTHING ADVISES: nothing here refuses anybody a seat, an application or a promotion because of a requirement.
// The only refusals are a blocked delete, a malformed request and a foreign id.
//
// Every read is org-scoped and fails CLOSED on a missing org; every list is read exactly (lib/db/exactReads.ts) under
// a cap and a read that fails is `unavailable`, never an empty list. Realtime: `reference_update` (the boot bundle's
// ranks and units) and, for positions, the staff `hr_update { positionId }` (the HR bundle reads them).

import { supabase, handleSupabaseError, broadcastToOrg, isModuleOn } from './common.js';
import { signalRoomCheck } from './commsCutSignal.js';
import { roomForUnit } from '../commsNets.js';
import { readExactly, readExactlyAfter, countExactly, chunksOf } from './exactReads.js';
import { readOpenHoldings, holdersOfPosition, closeHoldingsOf } from './positionHoldings.js';
import { normalizeOrder, type OrderNoun } from './reorder.js';
import {
    readLiveMembers, readMemberFacts, awardIdsOf, clientRoleIdOf, notClientFilter, STRUCTURE_MEMBER_CAP, type LiveMemberRow,
} from './structureMeets.js';
import { owedAwards, resolveAwardOwedEach } from './academy/notices.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { bypassesIntelClearance } from '../intelAccess.js';
import { effectiveClearanceLevels } from './clearanceLapse.js';
import { imageAddressRefusal, sanitizeImageUrlOrLocalPath } from '../imageUrl.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { stripHtml, stripHtmlSingleLine } from '../textSanitize.js';
import { STRUCTURE_READERS, type StructureReader, type StructureTarget } from '../structure/readers.js';
import { closeUnitAsksOfUnit } from './qmUnitAsks.js';
import { holdsPagePermission } from '../adminConsole/pages.js';
import {
    ladderOf, meetsPosition, normaliseRankAbbreviation, parseRequirements, requirementKey,
    POSITION_DESCRIPTION_MAX, POSITION_ICON_MAX, POSITION_NAME_MAX, RANK_NAME_MAX,
    type PositionBar, type PositionRequirement,
} from '../structure/requirements.js';
import { parseAdvertise, parseWant } from '../vacancies.js';
import { POSITION_ADVERTISE, type PositionAdvertise } from '../peopleOps.js';
import type {
    ConsoleBlock, PositionRequirementsPreview, StructureClearanceRow, StructurePositionRow, StructureRankRow, StructureReads,
    StructureSubset, StructureUnitRow,
} from '../../types.js';

const log = baseLog.child({ module: 'db.structure' });

/** An org's units, ranks, positions (lib/db.ts ORG_CONFIG_CAP: the boot bundle's own cap). */
export const STRUCTURE_LIST_CAP = 1_000;
/** Every requirement row of an org (20 a position, under the position cap). */
const REQUIREMENT_ROWS_CAP = 20_000;
/** History rows read to tell "never filled" from "filled before": past that, `filledOnRecord` is unknown. */
const HISTORY_ROWS_CAP = 5_000;
/** How many levels' reports are counted at once. */
const REPORT_COUNTS_AT_ONCE = 6;
/** The most rank or unit ids one reorder takes. */
export const STRUCTURE_REORDER_MAX = 500;
/** What a ranks or units reorder refusal names, in the caller's words (lib/db/reorder.ts OrderNoun). */
export const RANKS_NOUN: OrderNoun = { one: 'rank', many: 'ranks' };
export const UNITS_NOUN: OrderNoun = { one: 'unit', many: 'units' };
/** The most holders a preview names. */
export const PREVIEW_NAMED_MAX = 50;

export const STRUCTURE_UNREADABLE = "This couldn't be checked. Try again.";
export const STRUCTURE_STALE_WORDS = 'The order changed while you were moving it. Reload and try again.';
export const REQUIREMENTS_STALE_WORDS = 'The requirements changed while you were editing them. Reload and try again.';
export const REQUIREMENTS_BASE_WORDS = 'Reload the position and try again.';

const ok = <T>(data: T): ConsoleBlock<T> => ({ state: 'ok', data });
const UNAVAILABLE = { state: 'unavailable' } as const;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const advertiseRead = (v: unknown): PositionAdvertise =>
    typeof v === 'string' && (POSITION_ADVERTISE as readonly string[]).includes(v) ? v as PositionAdvertise : 'none';

// ── Small shared reads ────────────────────────────────────────────────────────────────────────────────

type MemberRow = LiveMemberRow;

type RankRow = { id: number; name: string; abbreviation: string | null; icon_url: string | null; sort_order: number | null };
type UnitRow = { id: number; name: string; parent_unit_id: number | null; sort_order: number | null; leader_id: number | null; description: string | null; is_restricted: boolean | null };
type PositionRow = { id: number; name: string; description: string | null; icon: string | null; unit_id: number | null; min_rank_id: number | null; want: number | null; advertise: string | null };
type RequirementRow = { id: number; position_id: number; kind: string; certification_id: number | null; specialisation_id: number | null; tenure_days: number | null };

const RANK_COLS = 'id, name, abbreviation, icon_url, sort_order';
const UNIT_COLS = 'id, name, parent_unit_id, sort_order, leader_id, description, is_restricted';
const POSITION_COLS = 'id, name, description, icon, unit_id, min_rank_id, want, advertise';
const REQUIREMENT_COLS = 'id, position_id, kind, certification_id, specialisation_id, tenure_days';

/**
 * Reads and deletes through the client UNTYPED, for every query here whose table is named at run time (a union of tables)
 * and for the reads the review fixes added. The typed client parses every select string against every table of a union at
 * the type level — the heaviest work in the frontend typecheck, a program that sits at the build's 3072 MB ceiling — and
 * these rows are cast by their readers anyway. Explicit columns, as every read.
 */
interface UntypedRead extends PromiseLike<{ data: unknown; error: { code?: string } | null; count: number | null }> {
    eq(col: string, val: unknown): UntypedRead;
    in(col: string, vals: readonly unknown[]): UntypedRead;
    gt(col: string, val: unknown): UntypedRead;
    order(col: string, opts?: { ascending?: boolean }): UntypedRead;
    range(from: number, to: number): UntypedRead;
    limit(n: number): UntypedRead;
    maybeSingle(): PromiseLike<{ data: unknown; error: { code?: string } | null }>;
}
interface UntypedDelete extends PromiseLike<{ error: { code?: string } | null }> {
    eq(col: string, val: unknown): UntypedDelete;
    in(col: string, vals: readonly unknown[]): UntypedDelete;
}
interface UntypedTable {
    select(c: string, o?: { count: 'exact'; head?: true }): UntypedRead;
    delete(): UntypedDelete;
}
const untypedTable = (table: string): UntypedTable => (supabase as unknown as { from: (t: string) => UntypedTable }).from(table);
const untypedSelect = (table: string, cols: string, opts?: { count: 'exact'; head?: true }): UntypedRead => untypedTable(table).select(cols, opts);

/** One whole list of the org's, by a keyset on the id: its count rides the first page, so a list of a page is one statement. */
const readOrgList = <T extends { id: number }>(what: string, table: 'ranks' | 'units' | 'personnel_positions' | 'security_clearances', cols: string, organizationId: string): Promise<T[]> =>
    readExactlyAfter<T>(what, STRUCTURE_LIST_CAP, (r) => r.id,
        (after, take) => {
            const q = untypedSelect(table, cols, after === null ? { count: 'exact' } : undefined).eq('organization_id', organizationId)
                .order('id', { ascending: true }).limit(take);
            return after === null ? q : q.gt('id', after.id);
        },
        () => untypedSelect(table, 'id', { count: 'exact', head: true }).eq('organization_id', organizationId));

export const readRanks = (organizationId: string) => readOrgList<RankRow>("the org's ranks", 'ranks', RANK_COLS, organizationId);
const readUnits = (organizationId: string) => readOrgList<UnitRow>("the org's units", 'units', UNIT_COLS, organizationId);
const readPositions = (organizationId: string) => readOrgList<PositionRow>("the org's positions", 'personnel_positions', POSITION_COLS, organizationId);

const readRequirements = (organizationId: string, positionId?: number): Promise<RequirementRow[]> =>
    readExactlyAfter<RequirementRow>("the positions' requirements", REQUIREMENT_ROWS_CAP, (r) => r.id,
        (after, take) => {
            // The page bound sits on the chain itself (a filter may follow it), so the cap is visible where the read starts.
            let q = untypedSelect('position_requirements', REQUIREMENT_COLS, after === null ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId).order('id', { ascending: true }).limit(take);
            if (positionId !== undefined) q = q.eq('position_id', positionId);
            return after === null ? q : q.gt('id', after.id);
        },
        () => {
            const q = untypedSelect('position_requirements', 'id', { count: 'exact', head: true }).eq('organization_id', organizationId);
            return positionId === undefined ? q : q.eq('position_id', positionId);
        });

/** A stored row as the checker reads it. A row of a kind this build does not know is skipped (and logged). */
export function toRequirement(row: Pick<RequirementRow, 'kind' | 'certification_id' | 'specialisation_id' | 'tenure_days'>): PositionRequirement | null {
    if (row.kind === 'certification' && isId(row.certification_id)) return { kind: 'certification', certificationId: row.certification_id };
    if (row.kind === 'specialisation' && isId(row.specialisation_id)) return { kind: 'specialisation', specialisationId: row.specialisation_id };
    if (row.kind === 'tenure_days' && typeof row.tenure_days === 'number') return { kind: 'tenure_days', days: row.tenure_days };
    return null;
}

const requirementsByPosition = (rows: readonly RequirementRow[]): Map<number, PositionRequirement[]> => {
    const out = new Map<number, PositionRequirement[]>();
    for (const row of rows) {
        const r = toRequirement(row);
        if (!r) { log.warn('structure: a requirement row of an unknown shape was skipped', { id: row.id }); continue; }
        const list = out.get(row.position_id);
        if (list) list.push(r); else out.set(row.position_id, [r]);
    }
    return out;
};

/**
 * The bar each of these positions sets, with its name (the unit page's lead view: who in the unit falls short of the
 * seat they hold). Read exactly, as the console reads them; a position not in the org is simply absent.
 */
export async function readPositionBars(organizationId: string, positionIds: readonly number[]): Promise<Map<number, { name: string; bar: PositionBar }>> {
    if (!organizationId) throw new Error('readPositionBars: organizationId is required');
    const wanted = new Set(positionIds.filter(isId));
    const out = new Map<number, { name: string; bar: PositionBar }>();
    if (wanted.size === 0) return out;
    const [positions, requirements] = await Promise.all([readPositions(organizationId), readRequirements(organizationId)]);
    const byPosition = requirementsByPosition(requirements.filter((r) => wanted.has(r.position_id)));
    for (const p of positions) {
        if (!wanted.has(p.id)) continue;
        out.set(p.id, { name: p.name, bar: { unitId: p.unit_id ?? null, minRankId: p.min_rank_id ?? null, requirements: byPosition.get(p.id) ?? [] } });
    }
    return out;
}

const FAILED = Symbol('failed');
const settle = async <T>(what: string, organizationId: string, p: Promise<T>): Promise<T | typeof FAILED> => {
    try {
        return await p;
    } catch (err) {
        log.warn('structure: a read failed', { organizationId, what, err });
        return FAILED;
    }
};

// ── The `structure` subset ────────────────────────────────────────────────────────────────────────────

/** The viewer as the query handler resolves it: their resolved permission set. */
export interface StructureViewer { permissions?: readonly string[] | null }

/**
 * The console's org chart (2a – 2d). Each block is computed from the reads it needs and is `unavailable` when one of
 * them failed — a count is never shown from a partial read. "Listed in HR" rides the position rows only for a viewer
 * who may see HR's openings (hr:view) while the HR module is on.
 */
export async function getStructure(organizationId: string, viewer: StructureViewer): Promise<StructureSubset> {
    if (!organizationId) throw new Error('getStructure: organizationId is required');
    // Nothing here waits for a read it does not need: the clearance block follows the members alone.
    const hrOn = permissionSatisfied(viewer?.permissions, 'hr:view') ? isModuleOn(organizationId, 'hr') : Promise.resolve(false);
    const membersRead = settle('members', organizationId, readLiveMembers(organizationId));
    const classification = holdsPagePermission(viewer?.permissions, 'structure.classification')
        ? membersRead.then((m) => (m === FAILED ? UNAVAILABLE : classificationBlock(organizationId, viewer, m)))
        : null;

    const [showHr, members, ranks, units, positions, requirements, openings, holdings] = await Promise.all([
        hrOn,
        membersRead,
        settle('ranks', organizationId, readRanks(organizationId)),
        settle('units', organizationId, readUnits(organizationId)),
        settle('positions', organizationId, readPositions(organizationId)),
        settle('requirements', organizationId, readRequirements(organizationId)),
        hrOn.then((on) => (on ? settle('openings', organizationId, readOpenListings(organizationId)) : null)),
        settle('holdings', organizationId, readOpenHoldings(organizationId)),
    ]);

    const countBy = (rows: readonly MemberRow[], pick: (m: MemberRow) => Array<number | null>): Map<number, number> => {
        const out = new Map<number, number>();
        for (const m of rows) for (const id of new Set(pick(m))) if (isId(id)) out.set(id, (out.get(id) ?? 0) + 1);
        return out;
    };

    let unitsBlock: ConsoleBlock<StructureUnitRow[]> = UNAVAILABLE;
    let unassigned: ConsoleBlock<number> = UNAVAILABLE;
    if (members !== FAILED) {
        unassigned = ok(members.filter((m) => m.unit_id === null).length);
        if (units !== FAILED && positions !== FAILED) {
            const posted = countBy(members, (m) => [m.unit_id]);
            const bound = new Map<number, number>();
            for (const p of positions) if (isId(p.unit_id)) bound.set(p.unit_id, (bound.get(p.unit_id) ?? 0) + 1);
            unitsBlock = ok(units.map((u) => ({
                id: u.id,
                name: u.name,
                parentUnitId: u.parent_unit_id ?? null,
                sortOrder: u.sort_order ?? 0,
                leaderId: u.leader_id ?? null,
                description: u.description ?? null,
                isRestricted: u.is_restricted === true,
                members: posted.get(u.id) ?? 0,
                positions: bound.get(u.id) ?? 0,
            })));
        }
    }

    let ranksBlock: ConsoleBlock<StructureRankRow[]> = UNAVAILABLE;
    if (members !== FAILED && ranks !== FAILED && positions !== FAILED) {
        const held = countBy(members, (m) => [m.rank_id]);
        const advises = new Map<number, number>();
        for (const p of positions) if (isId(p.min_rank_id)) advises.set(p.min_rank_id, (advises.get(p.min_rank_id) ?? 0) + 1);
        ranksBlock = ok(ranks.map((r) => ({
            id: r.id,
            name: r.name,
            abbreviation: r.abbreviation ?? null,
            iconUrl: r.icon_url ?? null,
            sortOrder: r.sort_order ?? 0,
            holders: held.get(r.id) ?? 0,
            advises: advises.get(r.id) ?? 0,
        })));
    }

    let positionsBlock: ConsoleBlock<StructurePositionRow[]> = UNAVAILABLE;
    if (members !== FAILED && positions !== FAILED && requirements !== FAILED && openings !== FAILED && holdings !== FAILED) {
        // A position's holders are the live members (Clients aside) with an OPEN holding of it.
        const holders = countBy(members, (m) => holdings.get(m.id) ?? []);
        const reqs = requirementsByPosition(requirements);
        const vacant = positions.filter((p) => (holders.get(p.id) ?? 0) === 0).map((p) => p.id);
        const history = await settle('position history', organizationId, positionsWithHistory(organizationId, vacant));
        const listed = openings === null ? null : new Set(openings);
        positionsBlock = ok(positions.map((p) => {
            const holding = holders.get(p.id) ?? 0;
            const row: StructurePositionRow = {
                id: p.id,
                name: p.name,
                description: p.description ?? null,
                icon: p.icon ?? null,
                unitId: p.unit_id ?? null,
                minRankId: p.min_rank_id ?? null,
                want: p.want ?? null,
                advertise: advertiseRead(p.advertise),
                requirements: reqs.get(p.id) ?? [],
                holders: holding,
                filledOnRecord: holding > 0 ? true : history === FAILED ? null : history.has(p.id),
            };
            if (listed !== null) row.listedInHr = listed.has(p.id);
            return row;
        }));
    }

    const out: StructureSubset = { units: unitsBlock, ranks: ranksBlock, positions: positionsBlock, unassigned, hrListings: showHr ? 'shown' : 'withheld' };
    // 2e's "holders · live reports" per clearance level, for the people who open Classification & vetting.
    if (classification) out.classification = await classification;
    return out;
}

/** Who reads every classification level in Intelligence: the intel reads' own bypass, intel:manage alone (lib/intelAccess.ts). */
const readsEveryLevel = (perms: readonly string[] | null | undefined): boolean => bypassesIntelClearance(perms);

/**
 * The clearance levels with, for each, the live members (Clients aside) cleared AT OR ABOVE it — who can read a report
 * at that level by clearance, a member with none reading as level 0 the way Intelligence reads them — and, only for a
 * viewer who reads every level while Intelligence is on, how many reports are filed at it: Intelligence never tells a
 * reader how many reports it withholds from them, so neither does this page. Counted on the server, exactly.
 */
export async function classificationBlock(organizationId: string, viewer: StructureViewer, members: readonly MemberRow[]): Promise<ConsoleBlock<StructureClearanceRow[]>> {
    try {
        const [levels, withReports] = await Promise.all([
            readOrgList<{ id: number; level: number; name: string }>("the org's clearance levels", 'security_clearances', 'id, level, name', organizationId)
                .then((rows) => rows.sort((a, b) => a.level - b.level || a.id - b.id)),
            readsEveryLevel(viewer?.permissions) ? isModuleOn(organizationId, 'intel') : false,
        ]);
        const levelOf = new Map(levels.map((l) => [l.id, l.level]));
        // Each member's clearance as it READS.
        const effective = await effectiveClearanceLevels(organizationId, members.map((m) => ({
            level: m.clearance_level_id !== null ? levelOf.get(m.clearance_level_id) ?? 0 : 0, reviewedAt: m.clearance_reviewed_at ?? null,
        })));
        const rows: StructureClearanceRow[] = levels.map((l) => ({ id: l.id, level: l.level, name: l.name, holders: effective.filter((e) => e >= l.level).length }));
        // Counted together, a few at a time.
        if (withReports) {
            for (const some of chunksOf(rows, REPORT_COUNTS_AT_ONCE)) {
                await Promise.all(some.map(async (row) => {
                    row.reports = await countExactly('the reports at a level', () => untypedSelect('intel_reports', 'id', { count: 'exact', head: true })
                        .eq('organization_id', organizationId).eq('classification_level', row.level));
                }));
            }
        }
        return ok(rows);
    } catch (err) {
        log.warn('structure: the classification counts could not be read', { organizationId, err });
        return UNAVAILABLE;
    }
}

/** The positions an OPEN job posting names (HR's "listed"). */
async function readOpenListings(organizationId: string): Promise<number[]> {
    const rows = await readExactly<{ position_id: number | null }>("the org's open listings", STRUCTURE_LIST_CAP,
        () => supabase.from('hr_job_postings').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('status', 'Open').not('position_id', 'is', null),
        (from, to) => supabase.from('hr_job_postings').select('position_id')
            .eq('organization_id', organizationId).eq('status', 'Open').not('position_id', 'is', null)
            .order('id', { ascending: true }).range(from, to));
    return rows.map((r) => r.position_id).filter(isId);
}

/** Of `positionIds`, those with any row in the position history (since it began). */
async function positionsWithHistory(organizationId: string, positionIds: readonly number[]): Promise<Set<number>> {
    const out = new Set<number>();
    for (const chunk of chunksOf([...positionIds])) {
        const rows = await readExactly<{ position_id: number }>('the position history', HISTORY_ROWS_CAP,
            () => supabase.from('user_hr_position_history').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('position_id', chunk),
            (from, to) => supabase.from('user_hr_position_history').select('position_id')
                .eq('organization_id', organizationId).in('position_id', chunk)
                .order('id', { ascending: true }).range(from, to));
        for (const r of rows) out.add(r.position_id);
    }
    return out;
}

// ── What reads one object ─────────────────────────────────────────────────────────────────────

export type StructureReadsKind = StructureReads['kind'];
const TARGET_OF_KIND: Readonly<Record<StructureReadsKind, StructureTarget>> = Object.freeze({
    unit: 'units', rank: 'ranks', position: 'personnel_positions', certification: 'certifications', specialisation: 'specialization_tags',
});
/** The page permission each kind's reads sit on (the page that object is edited on). */
export const READS_PERMISSION: Readonly<Record<StructureReadsKind, readonly string[]>> = Object.freeze({
    unit: ['admin:config:units'],
    rank: ['admin:config:ranks'],
    position: ['hr:manage:positions'],
    certification: ['admin:config:certifications'],
    specialisation: ['admin:config:specializations'],
});

/** `structure?reads=` — "unit:12". Null when it is not one. */
export function parseReadsParam(raw: unknown): { kind: StructureReadsKind; id: number } | null {
    if (typeof raw !== 'string') return null;
    const m = /^(unit|rank|position|certification|specialisation):([1-9][0-9]{0,9})$/.exec(raw);
    if (!m) return null;
    const id = Number(m[2]);
    return isId(id) ? { kind: m[1] as StructureReadsKind, id } : null;
}

/** Is `id` a row of `table` in this org? A read error throws (never a guessed "no"). */
async function existsInOrg(table: StructureTarget, id: number, organizationId: string): Promise<{ name: string } | null> {
    const { data, error } = await untypedSelect(table, 'id, name').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error) {
        log.warn('structure: an in-org read failed', { organizationId, table, code: error.code });
        throw new Error(STRUCTURE_UNREADABLE);
    }
    return data ? { name: String((data as { name?: unknown }).name ?? '') } : null;
}

/** A head count over a reader table named at run time (the typed client wants a literal table name). */
interface CountQuery extends PromiseLike<{ count: number | null; error: { code?: string } | null }> {
    eq: (col: string, val: unknown) => CountQuery;
    is: (col: string, val: null) => CountQuery;
    or: (filters: string) => CountQuery;
}
const headCountOf = (table: string, column: string): CountQuery =>
    (supabase as unknown as { from: (t: string) => { select: (sel: string, opts: { count: 'exact'; head: true }) => CountQuery } })
        .from(table).select(column, { count: 'exact', head: true });

/** The column a head count selects on a reader table: its key (three have no `id`). */
const KEY_COLUMN: Readonly<Record<string, string>> = Object.freeze({
    user_certifications: 'user_id', user_specializations: 'user_id', rank_mappings: 'discord_role_id',
});

/** The award tables, by the column that names the award: their holders are counted as the delete counts them. */
const AWARD_READERS: Readonly<Record<string, string>> = Object.freeze({
    user_certifications: 'certification_id', user_specializations: 'specialization_id',
});

/**
 * Rows of one reader pointing at `id`. MEMBERS count exactly as the delete counts them: live and not on the Client role
 * — the departed and Clients are unlinked (or their award rows removed) by the delete, so a row of theirs never reads as
 * "blocks". The Client role id is resolved by the caller, once; it throws when unplaceable.
 */
async function readerCount(reader: StructureReader, id: number, organizationId: string, clientRoleId: () => Promise<number>): Promise<number> {
    const awardColumn = AWARD_READERS[reader.table];
    if (awardColumn && reader.column === awardColumn) {
        return (await awardHolders(organizationId, reader.table as 'user_certifications' | 'user_specializations', awardColumn, id)).live;
    }
    // An order IN FORCE or in DRAFT blocks a unit delete; a settled one's row is unlinked. The delete counts and
    // unlinks exactly as this reads.
    if (reader.table === 'government_order_scopes') {
        const scopes = await orderScopesOfUnit(organizationId, id);
        return scopes.inForce.length + scopes.drafts.length;
    }
    // The two retired slots count nothing (028 nulled them; their rows stay while the keys exist). The members holding
    // a position are its live members (Clients aside) with an OPEN holding, as the delete counts them, and they are
    // shown on the slot's "members holding it" row; the history row is every holding, kept unlinked by the delete.
    if (reader.table === 'users' && reader.column === 'secondary_position_id') return 0;
    if (reader.table === 'users' && reader.column === 'position_id') return (await liveHoldersOf(organizationId, id, await clientRoleId())).length;
    const notClient = reader.table === 'users' ? notClientFilter(await clientRoleId()) : null;
    return countExactly(reader.words, () => {
        // An org-pair key links by its own column (its org half is the orgScoped filter below).
        const column = reader.column.split(',').filter((c) => c !== 'organization_id').pop() ?? reader.column;
        let q = headCountOf(reader.table, KEY_COLUMN[reader.table] ?? 'id').eq(column, id);
        if (reader.orgScoped) q = q.eq('organization_id', organizationId);
        if (notClient !== null) q = q.is('deleted_at', null).or(notClient);
        // Only an OPEN listing blocks the delete: a draft, closed or filled posting is unlinked by it.
        if (reader.table === 'hr_job_postings') q = q.eq('status', 'Open');
        return q;
    });
}

/** What reads one object, counted. Null when the object is not this org's (one 404). */
export async function getStructureReads(organizationId: string, kind: StructureReadsKind, id: number): Promise<StructureReads | null> {
    if (!organizationId) throw new Error('getStructureReads: organizationId is required');
    const target = TARGET_OF_KIND[kind];
    if (!(await existsInOrg(target, id, organizationId))) return null;
    let clientRole: Promise<number> | null = null;
    const clientRoleId = () => (clientRole ??= clientRoleIdOf(organizationId));
    const readers = await Promise.all(STRUCTURE_READERS[target].map(async (reader) => {
        let count: number | null;
        try {
            count = await readerCount(reader, id, organizationId, clientRoleId);
        } catch (err) {
            log.warn('structure: a reader count failed', { organizationId, table: reader.table, err });
            count = null;
        }
        return { table: reader.table, column: reader.column, effect: reader.effect, words: reader.words, count };
    }));
    return { kind, id, readers };
}

// ── In-org asserts ───────────────────────────

const crossOrg = (organizationId: string, field: string, id: unknown, message: string) =>
    new SecurityDenial(message, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, [field]: isId(id) ? id : null } });

/** A unit, rank, certification or specialisation id the caller sends: refused unless it is this org's. */
async function assertRowInOrg(table: StructureTarget, id: unknown, organizationId: string, field: string, message: string): Promise<number> {
    if (!isId(id)) throw crossOrg(organizationId, field, id, message);
    const { data, error } = await untypedSelect(table, 'id').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (error) {
        log.warn('structure: an in-org check failed', { organizationId, table, code: error.code });
        throw new Error(STRUCTURE_UNREADABLE);
    }
    if (!data) throw crossOrg(organizationId, field, id, message);
    return id;
}

/** The words a foreign id gets — and a malformed one. */
export const UNIT_NOT_IN_ORG = 'That unit is not in this organization.';
export const RANK_NOT_IN_ORG = 'That rank is not in this organization.';
export const POSITION_NOT_IN_ORG = 'That position is not in this organization.';
export const CERTIFICATION_NOT_IN_ORG = 'That certification is not in this organization.';
export const SPECIALISATION_NOT_IN_ORG = 'That specialisation is not in this organization.';

export const assertStructureUnitInOrg = (organizationId: string, id: unknown) =>
    assertRowInOrg('units', id, organizationId, 'unitId', UNIT_NOT_IN_ORG);
export const assertStructureRankInOrg = (organizationId: string, id: unknown) =>
    assertRowInOrg('ranks', id, organizationId, 'rankId', RANK_NOT_IN_ORG);
export const assertPositionInOrg = (organizationId: string, id: unknown) =>
    assertRowInOrg('personnel_positions', id, organizationId, 'positionId', POSITION_NOT_IN_ORG);

/** Every certification and specialisation a requirement list names, asserted this org's (all of them, before any write). */
async function assertRequirementTargetsInOrg(organizationId: string, reqs: readonly PositionRequirement[]): Promise<void> {
    for (const r of reqs) {
        if (r.kind === 'certification') await assertRowInOrg('certifications', r.certificationId, organizationId, 'certificationId', CERTIFICATION_NOT_IN_ORG);
        else if (r.kind === 'specialisation') await assertRowInOrg('specialization_tags', r.specialisationId, organizationId, 'specialisationId', SPECIALISATION_NOT_IN_ORG);
    }
}

/** A unit or rank binding as sent: undefined = not sent, null = clear, else an id asserted in-org. */
async function bindingOf(organizationId: string, raw: unknown, assert: (o: string, id: unknown) => Promise<number>): Promise<number | null | undefined> {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    return assert(organizationId, raw);
}

// ── Position writers (admin:create_position / update / delete) ─────────────────────

export interface PositionInput {
    name?: unknown;
    description?: unknown;
    icon?: unknown;
    unitId?: unknown;
    minRankId?: unknown;
    requirements?: unknown;
    /** Null = No cap. */
    want?: unknown;
    /** none, internal, external or both. */
    advertise?: unknown;
    /** update_position: the requirement list the editor LOADED, required with `requirements` (409 STALE_LIST if it moved). */
    baseRequirements?: unknown;
}

const nameOf = (raw: unknown, max: number, what: string): string => {
    const v = stripHtmlSingleLine(raw, 100_000);
    if (v.length === 0) throw new Error(`${what} needs a name.`);
    if (Array.from(v).length > max) throw new Error(`A name is at most ${max} characters.`);
    return v;
};
const descriptionOf = (raw: unknown): string | null => {
    if (raw === null) return null;
    const v = stripHtml(raw, 100_000);
    if (Array.from(v).length > POSITION_DESCRIPTION_MAX) throw new Error(`A description is at most ${POSITION_DESCRIPTION_MAX.toLocaleString('en-GB')} characters.`);
    return v.length > 0 ? v : null;
};
const iconOf = (raw: unknown): string | null => {
    if (raw === null) return null;
    const v = stripHtmlSingleLine(raw, 100_000);
    if (Array.from(v).length > POSITION_ICON_MAX) throw new Error(`An icon is at most ${POSITION_ICON_MAX} characters.`);
    return v.length > 0 ? v : null;
};

const requirementInsertRow = (organizationId: string, positionId: number, r: PositionRequirement) => ({
    organization_id: organizationId,
    position_id: positionId,
    kind: r.kind,
    certification_id: r.kind === 'certification' ? r.certificationId : null,
    specialisation_id: r.kind === 'specialisation' ? r.specialisationId : null,
    tenure_days: r.kind === 'tenure_days' ? r.days : null,
});

function broadcastPositionChange(organizationId: string, positionId: number, deleted = false): void {
    broadcastToOrg(organizationId, 'reference_update', {});
    broadcastToOrg(organizationId, 'hr_update', deleted ? { positionId, deleted: true } : { positionId });
}

/**
 * admin:create_position — a position with its bindings. Every id is asserted this org's first; the requirement rows
 * go in after the position, and if they fail the position is taken back out (never a position silently missing its
 * requirements).
 */
export async function createPosition(organizationId: string, input: PositionInput): Promise<{ id: number }> {
    if (!organizationId) throw new Error('createPosition: organizationId is required');
    const name = nameOf(input.name, POSITION_NAME_MAX, 'A position');
    const description = input.description === undefined ? null : descriptionOf(input.description);
    const icon = input.icon === undefined ? null : iconOf(input.icon);
    const requirements = input.requirements === undefined ? [] : parseRequirements(input.requirements);
    const want = parseWant(input.want);
    const advertise = parseAdvertise(input.advertise);
    const unitId = await bindingOf(organizationId, input.unitId, assertStructureUnitInOrg);
    const minRankId = await bindingOf(organizationId, input.minRankId, assertStructureRankInOrg);
    await assertRequirementTargetsInOrg(organizationId, requirements);

    const row: Record<string, unknown> = { organization_id: organizationId, name, description, icon };
    if (unitId !== undefined) row.unit_id = unitId;
    if (minRankId !== undefined) row.min_rank_id = minRankId;
    if (want !== undefined) row.want = want;
    if (advertise !== undefined) row.advertise = advertise;
    const { data, error } = await supabase.from('personnel_positions').insert(row).select('id').single();
    handleSupabaseError({ error, message: 'Failed to create the position' });
    const id = (data as { id?: unknown } | null)?.id;
    if (!isId(id)) throw new Error('Failed to create the position');

    if (requirements.length > 0) {
        const { error: reqError } = await supabase.from('position_requirements').insert(requirements.map((r) => requirementInsertRow(organizationId, id, r)));
        if (reqError) {
            log.error('createPosition: requirements not written; taking the position back out', { organizationId, positionId: id, code: reqError.code });
            await supabase.from('personnel_positions').delete().eq('id', id).eq('organization_id', organizationId);
            throw new Error("The position's requirements could not be saved, so it was not created. Try again.");
        }
    }
    broadcastPositionChange(organizationId, id);
    return { id };
}

/** A requirement with its value: a service time's days are part of it (two lists with different days differ). */
const requirementValueKey = (r: PositionRequirement): string => (r.kind === 'tenure_days' ? `tenure_days:${r.days}` : requirementKey(r));
const sameRequirements = (a: readonly PositionRequirement[], b: readonly PositionRequirement[]): boolean => {
    const x = new Set(a.map(requirementValueKey));
    const y = new Set(b.map(requirementValueKey));
    return x.size === y.size && [...x].every((k) => y.has(k));
};

function staleRequirements(organizationId: string, positionId: number): RenderableDenial {
    return new RenderableDenial(REQUIREMENTS_STALE_WORDS, {
        auditEvent: 'structure.position.requirements_stale_refused',
        outcome: 'refused',
        clientCode: 'STALE_LIST',
        httpStatus: 409,
        fields: { organizationId, positionId },
    });
}

/**
 * admin:update_position — only the fields sent change. `requirements`, when sent, is the WHOLE new list, and it is a
 * compare-and-set on `baseRequirements`, the list the editor loaded: when the stored list moved since, the save is
 * refused 409 STALE_LIST before anything is written — two editors saving at once never merge into a union neither of
 * them previewed. The requirement rows go first (added before dropped, so a failure half way leaves the list longer,
 * never silently shorter) and the position's own fields after them; a service time another save wrote in between
 * (017's one-per-position index, 23505) is the same stale refusal, never a 500.
 */
export async function updatePosition(organizationId: string, rawPositionId: unknown, input: PositionInput): Promise<{ id: number }> {
    if (!organizationId) throw new Error('updatePosition: organizationId is required');
    const positionId = await assertPositionInOrg(organizationId, rawPositionId);
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = nameOf(input.name, POSITION_NAME_MAX, 'A position');
    if (input.description !== undefined) patch.description = descriptionOf(input.description);
    if (input.icon !== undefined) patch.icon = iconOf(input.icon);
    const want = parseWant(input.want);
    if (want !== undefined) patch.want = want;
    const advertise = parseAdvertise(input.advertise);
    if (advertise !== undefined) patch.advertise = advertise;
    const requirements = input.requirements === undefined ? undefined : parseRequirements(input.requirements);
    const unitId = await bindingOf(organizationId, input.unitId, assertStructureUnitInOrg);
    const minRankId = await bindingOf(organizationId, input.minRankId, assertStructureRankInOrg);
    if (requirements) await assertRequirementTargetsInOrg(organizationId, requirements);
    // After the in-org asserts (a foreign id is audited whatever else is wrong with the request).
    let base: PositionRequirement[] = [];
    if (requirements !== undefined) {
        if (input.baseRequirements === undefined) throw new Error(REQUIREMENTS_BASE_WORDS);
        base = parseRequirements(input.baseRequirements);
    }
    if (unitId !== undefined) patch.unit_id = unitId;
    if (minRankId !== undefined) patch.min_rank_id = minRankId;
    if (Object.keys(patch).length === 0 && requirements === undefined) throw new Error('Nothing to change.');

    if (requirements !== undefined) {
        const current = await readRequirements(organizationId, positionId);
        const stored = current.map(toRequirement).filter((r): r is PositionRequirement => r !== null);
        if (!sameRequirements(stored, base)) throw staleRequirements(organizationId, positionId);
        const wanted = new Map(requirements.map((r) => [requirementKey(r), r]));
        const have = new Map<string, RequirementRow>();
        for (const row of current) {
            const r = toRequirement(row);
            if (r) have.set(requirementKey(r), row);
        }
        // A changed service time is a different row (its value moved), not the same key kept.
        const added = requirements.filter((r) => {
            const row = have.get(requirementKey(r));
            return !row || (r.kind === 'tenure_days' && row.tenure_days !== r.days);
        });
        const removed = current.filter((row) => {
            const r = toRequirement(row);
            if (!r) return true;
            const want = wanted.get(requirementKey(r));
            return !want || (want.kind === 'tenure_days' && r.kind === 'tenure_days' && want.days !== r.days);
        });
        // A changed service time is deleted BEFORE its replacement goes in: one service time per position (017's
        // unique index). Every other row is added first and dropped after.
        const tenureSwap = removed.filter((row) => row.kind === 'tenure_days');
        if (tenureSwap.length > 0) await deleteRequirementRows(organizationId, positionId, tenureSwap.map((row) => row.id));
        if (added.length > 0) {
            const { error } = await supabase.from('position_requirements').insert(added.map((r) => requirementInsertRow(organizationId, positionId, r)));
            // Another save got a row in after the compare: refused in words like the compare, never a raw 23505.
            if (error && error.code === '23505') throw staleRequirements(organizationId, positionId);
            handleSupabaseError({ error, message: "Failed to save the position's requirements" });
        }
        const rest = removed.filter((row) => row.kind !== 'tenure_days');
        if (rest.length > 0) await deleteRequirementRows(organizationId, positionId, rest.map((row) => row.id));
    }
    if (Object.keys(patch).length > 0) {
        patch.updated_at = new Date().toISOString();
        const { error } = await supabase.from('personnel_positions').update(patch).eq('id', positionId).eq('organization_id', organizationId);
        handleSupabaseError({ error, message: 'Failed to update the position' });
    }
    broadcastPositionChange(organizationId, positionId);
    return { id: positionId };
}

async function deleteRequirementRows(organizationId: string, positionId: number, ids: readonly number[]): Promise<void> {
    const { error } = await supabase.from('position_requirements').delete()
        .eq('organization_id', organizationId).eq('position_id', positionId).in('id', [...ids]);
    handleSupabaseError({ error, message: "Failed to save the position's requirements" });
}

// ── Guarded deletes ────────────────────────────────────────────────────────────────────

/** A count, or a refusal in words: a count that did not come back is never read as nobody. */
async function mustCount(what: string, count: () => PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
    try {
        return await countExactly(what, count);
    } catch (err) {
        log.warn('structure: a delete check failed', { what, err });
        throw new Error(STRUCTURE_UNREADABLE, { cause: err });
    }
}

const people = (n: number): string => (n === 1 ? '1 member' : `${n} members`);
const things = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** What a certificate's refusal asks to be changed: the positions, the courses, or both. */
const requirersOf = (positions: number, courses: number): string =>
    courses > 0 && positions > 0 ? 'positions and courses' : courses > 0 ? 'courses' : 'positions';

function inUse(organizationId: string, code: string, message: string, fields: Record<string, number>): RenderableDenial {
    return new RenderableDenial(message, {
        auditEvent: 'structure.delete.in_use_refused',
        outcome: 'refused',
        clientCode: code,
        httpStatus: 409,
        fields: { organizationId, ...fields },
        data: { ...fields },
    });
}

/**
 * The Client ROLE ID a delete counts members by: every Structure figure leaves Clients out, so the delete's "N members
 * hold it" must too. A role that cannot be placed refuses the delete in words — never a guess.
 */
async function deleteClientRoleId(organizationId: string): Promise<number> {
    try {
        return await clientRoleIdOf(organizationId);
    } catch (err) {
        log.warn('structure: the Client role could not be placed for a delete check', { organizationId, err });
        throw new Error(STRUCTURE_UNREADABLE, { cause: err });
    }
}

/**
 * Accounts that are not members keep pointing at an old unit, rank or position — members who have LEFT, and members
 * demoted to Client (whose rank, unit and position stay on their record, and who are on no roster the console shows):
 * unlinked before the delete, or their row would block a delete nobody could clear.
 */
async function unlinkNonMembers(organizationId: string, column: 'unit_id' | 'rank_id', id: number, clientRoleId: number): Promise<void> {
    const { error } = await supabase.from('users').update({ [column]: null })
        .eq('organization_id', organizationId).eq(column, id).or(`deleted_at.not.is.null,role_id.eq.${clientRoleId}`);
    handleSupabaseError({ error, message: 'Failed to delete it' });
}

/**
 * Who holds a position now, split the way a delete splits them: the LIVE members (Clients aside, by the system Client
 * ROLE ID), who block it, and everyone else with an open holding (the departed, Clients), whose holdings the delete
 * closes. Exact, or it throws (a count is never shown from a partial read).
 */
async function holdersSplit(organizationId: string, positionId: number, clientRoleId: number): Promise<{ live: number[]; others: number[] }> {
    const holders = await holdersOfPosition(organizationId, positionId);
    if (holders.length === 0) return { live: [], others: [] };
    const live = new Set<number>();
    for (const chunk of chunksOf(holders)) {
        const rows = await readExactly<{ id: number }>('the members holding the position', STRUCTURE_LIST_CAP,
            () => supabase.from('users').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('id', chunk).is('deleted_at', null).or(notClientFilter(clientRoleId)),
            (from, to) => supabase.from('users').select('id')
                .eq('organization_id', organizationId).in('id', chunk).is('deleted_at', null).or(notClientFilter(clientRoleId))
                .order('id', { ascending: true }).range(from, to));
        for (const r of rows) live.add(r.id);
    }
    return { live: holders.filter((u) => live.has(u)), others: holders.filter((u) => !live.has(u)) };
}

const liveHoldersOf = async (organizationId: string, positionId: number, clientRoleId: number): Promise<number[]> =>
    (await holdersSplit(organizationId, positionId, clientRoleId)).live;

/** The delete itself; a key the checks did not see (a row written in between) still refuses in words. */
async function deleteRow(table: StructureTarget, id: number, organizationId: string, name: string): Promise<void> {
    const { error } = await untypedTable(table).delete().eq('id', id).eq('organization_id', organizationId);
    if (error && (error.code === '23503' || error.code === '23001')) {
        log.warn('structure: a delete was refused by a key the checks did not see', { organizationId, table, id, code: error.code });
        throw new Error(`${name || 'It'} is still in use somewhere. Reload and try again.`);
    }
    handleSupabaseError({ error, message: 'Failed to delete it' });
}

/** How many order-scope rows one unit delete reads at most; more refuses in words (it never deletes on a partial read). */
const ORDER_SCOPE_ROWS_CAP = 1_000;

/**
 * The orders that name a unit in their scope, sorted three ways: IN FORCE, a DRAFT (it can still be published, so its
 * unit must stay), and SETTLED (revoked, expired, or active past its expiry: terminal, an order never comes back into
 * force). In force and drafts block the unit's delete; only settled orders' rows are unlinked by it, so no order is
 * ever published, or left in force, with a unit it can no longer name. Exact, org-scoped; a read that fails throws.
 */
async function orderScopesOfUnit(organizationId: string, unitId: number): Promise<{ inForce: string[]; drafts: string[]; settled: string[] }> {
    if (!organizationId) throw new Error('orderScopesOfUnit: organizationId is required');
    const rows = await readExactly<{ order_id: string }>('the orders naming the unit', ORDER_SCOPE_ROWS_CAP,
        () => supabase.from('government_order_scopes').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('unit_id', unitId),
        (from, to) => supabase.from('government_order_scopes').select('order_id')
            .eq('organization_id', organizationId).eq('unit_id', unitId)
            .order('id', { ascending: true }).range(from, to));
    const orderIds = [...new Set(rows.map((r) => r.order_id))];
    const inForce: string[] = [];
    const drafts: string[] = [];
    const settled: string[] = [];
    const nowMs = Date.now();
    for (const chunk of chunksOf(orderIds)) {
        const orders = await readExactly<{ id: string; status: string | null; expires_at: string | null }>('the orders naming the unit', ORDER_SCOPE_ROWS_CAP,
            () => supabase.from('government_orders').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('id', chunk),
            (from, to) => supabase.from('government_orders').select('id, status, expires_at')
                .eq('organization_id', organizationId).in('id', chunk)
                .order('id', { ascending: true }).range(from, to));
        for (const o of orders) {
            const expiresMs = o.expires_at ? Date.parse(o.expires_at) : null;
            if (o.status === 'draft') drafts.push(o.id);
            else if (o.status === 'active' && (expiresMs === null || Number.isNaN(expiresMs) || expiresMs > nowMs)) inForce.push(o.id);
            else if (o.status === 'revoked' || o.status === 'expired' || o.status === 'active') settled.push(o.id);
            // Any other status is not one this code knows: it blocks, as a draft does (never unlinked on a guess).
            else drafts.push(o.id);
        }
    }
    return { inForce, drafts, settled };
}

/** admin:delete_unit — refused while live members are posted there, units sit under it or an order in force names it. */
export async function deleteUnitChecked(organizationId: string, rawUnitId: unknown): Promise<void> {
    if (!organizationId) throw new Error('deleteUnit: organizationId is required');
    const unitId = await assertStructureUnitInOrg(organizationId, rawUnitId);
    const unit = await existsInOrg('units', unitId, organizationId);
    const name = unit?.name ?? 'This unit';
    const clientRoleId = await deleteClientRoleId(organizationId);
    const [members, children, scopes] = await Promise.all([
        mustCount('members posted to the unit', () => supabase.from('users').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('unit_id', unitId).is('deleted_at', null).or(notClientFilter(clientRoleId))),
        mustCount('units under the unit', () => supabase.from('units').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('parent_unit_id', unitId)),
        orderScopesOfUnit(organizationId, unitId).catch((err: unknown) => {
            log.warn('structure: a delete check failed', { what: 'the orders naming the unit', err });
            throw new Error(STRUCTURE_UNREADABLE, { cause: err });
        }),
    ]);
    const inForce = scopes.inForce.length;
    const drafts = scopes.drafts.length;
    if (members > 0 || children > 0 || inForce > 0 || drafts > 0) {
        const parts = [members > 0 ? `${people(members)} ${members === 1 ? 'is' : 'are'} posted here` : null,
            children > 0 ? `${things(children, 'unit sits', 'units sit')} under it` : null,
            inForce > 0 ? `${things(inForce, 'order in force applies', 'orders in force apply')} to it` : null,
            drafts > 0 ? `${things(drafts, 'draft order names', 'draft orders name')} it` : null]
            .filter((p): p is string => p !== null);
        const held = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
        const ways = [members + children > 0 ? 'move them' : null,
            inForce > 0 ? 'revoke the order or let it expire' : null,
            drafts > 0 ? 'take the unit off the draft' : null].filter((w): w is string => w !== null);
        const wayOut = ways.length > 1 ? `${ways.slice(0, -1).join(', ')} and ${ways[ways.length - 1]}` : ways[0];
        throw inUse(organizationId, 'UNIT_IN_USE', `${name} can't be deleted while ${held}. ${wayOut.charAt(0).toUpperCase()}${wayOut.slice(1)} first.`,
            { unitId, members, childUnits: children, ordersInForce: inForce, draftOrders: drafts });
    }
    await unlinkNonMembers(organizationId, 'unit_id', unitId, clientRoleId);
    // The key's CASCADE takes its asks, so their owed rows resolve first (a failure stops the delete, in words).
    await closeUnitAsksOfUnit(organizationId, unitId).catch((err: unknown) => {
        log.warn('structure: a unit delete could not close its kit asks', { err });
        throw new Error(STRUCTURE_UNREADABLE, { cause: err });
    });
    // Only the scope rows of SETTLED orders (revoked, expired) lose the unit and keep its label: a settled order never
    // comes back into force. A row the read did not see (an order scoped to it since) still holds the key, and the
    // delete below refuses in words.
    for (const chunk of chunksOf(scopes.settled)) {
        const { error } = await supabase.from('government_order_scopes').update({ unit_id: null })
            .eq('organization_id', organizationId).eq('unit_id', unitId).in('order_id', chunk);
        handleSupabaseError({ error, message: 'Failed to delete it' });
    }
    await deleteRow('units', unitId, organizationId, name);
    // A unit gone takes its net with it, at once.
    signalRoomCheck(organizationId, roomForUnit(unitId), 'unit_deleted');
    broadcastToOrg(organizationId, 'reference_update', {});
}

/** admin:delete_rank — refused while live members hold it, a position names it or a Discord role maps to it. */
export async function deleteRankChecked(organizationId: string, rawRankId: unknown): Promise<void> {
    if (!organizationId) throw new Error('deleteRank: organizationId is required');
    const rankId = await assertStructureRankInOrg(organizationId, rawRankId);
    const rank = await existsInOrg('ranks', rankId, organizationId);
    const name = rank?.name ?? 'This rank';
    const clientRoleId = await deleteClientRoleId(organizationId);
    const [holders, positions, mappings, courses] = await Promise.all([
        mustCount('members holding the rank', () => supabase.from('users').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('rank_id', rankId).is('deleted_at', null).or(notClientFilter(clientRoleId))),
        mustCount('positions naming the rank', () => supabase.from('personnel_positions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('min_rank_id', rankId)),
        mustCount('Discord roles mapped to the rank', () => supabase.from('rank_mappings').select('rank_id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('rank_id', rankId)),
        // A course naming it as its minimum blocks too (RESTRICT), counted so the refusal says so.
        mustCount('courses naming the rank', () => supabase.from('academy_courses').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('min_rank_id', rankId)),
    ]);
    if (holders > 0 || positions > 0 || mappings > 0 || courses > 0) {
        const parts = [holders > 0 ? `${people(holders)} ${holders === 1 ? 'holds' : 'hold'} it` : null,
            positions > 0 ? `${things(positions, 'position names', 'positions name')} it as the minimum` : null,
            mappings > 0 ? `${things(mappings, 'Discord role maps', 'Discord roles map')} to it` : null,
            courses > 0 ? `${things(courses, 'course names', 'courses name')} it as the minimum` : null].filter(Boolean).join(', ');
        throw inUse(organizationId, 'RANK_IN_USE', `Blocked. ${name}: ${parts}. Move them to another rank first.`, { rankId, holders, positions, mappings, courses });
    }
    await unlinkNonMembers(organizationId, 'rank_id', rankId, clientRoleId);
    await deleteRow('ranks', rankId, organizationId, name);
    broadcastToOrg(organizationId, 'reference_update', {});
}

/** The HR postings no longer live: they keep their row and lose the position a delete takes away. */
const SETTLED_POSTING_STATUSES = ['Draft', 'Closed', 'Filled'] as const;

/**
 * admin:delete_position — refused while live members hold it or an OPEN listing names it (the one kind of opening
 * HR's page shows: the page and the delete agree). A draft, closed or filled posting is unlinked first, as departed
 * members are — with People Ops off nothing can edit one, so it must never block.
 */
export async function deletePositionChecked(organizationId: string, rawPositionId: unknown): Promise<void> {
    if (!organizationId) throw new Error('deletePosition: organizationId is required');
    const positionId = await assertPositionInOrg(organizationId, rawPositionId);
    const position = await existsInOrg('personnel_positions', positionId, organizationId);
    const name = position?.name ?? 'This position';
    const clientRoleId = await deleteClientRoleId(organizationId);
    // The members holding it are the live members (Clients aside) with an OPEN holding (POSITION_IN_USE).
    const readHolders = async () => {
        try {
            return await holdersSplit(organizationId, positionId, clientRoleId);
        } catch (err) {
            log.warn('structure: a delete check failed', { what: 'members holding the position', err });
            throw new Error(STRUCTURE_UNREADABLE, { cause: err });
        }
    };
    const [split, openings] = await Promise.all([
        readHolders(),
        mustCount('open listings for the position', () => supabase.from('hr_job_postings').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('position_id', positionId).eq('status', 'Open')),
    ]);
    const holders = split.live.length;
    if (holders > 0 || openings > 0) {
        const parts = [holders > 0 ? `${people(holders)} ${holders === 1 ? 'holds' : 'hold'} it` : null,
            openings > 0 ? `${things(openings, 'open listing names', 'open listings name')} it` : null].filter(Boolean).join(' and ');
        let wayOut = 'Move them first.';
        if (openings > 0) {
            const close = (await isModuleOn(organizationId, 'hr'))
                ? `close ${openings === 1 ? 'the listing' : 'the listings'} in People Ops`
                : `switch People Ops on in Modules and close ${openings === 1 ? 'the listing' : 'the listings'}`;
            wayOut = holders > 0 ? `Move them, and ${close}, first.` : `${close.charAt(0).toUpperCase()}${close.slice(1)} first.`;
        }
        throw inUse(organizationId, 'POSITION_IN_USE', `${name} can't be deleted while ${parts}. ${wayOut}`, { positionId, holders, openings });
    }
    // The departed and Clients still holding it: their holdings end. Every holding then stays on the record, unlinked
    // with its label; nothing here deletes a history row.
    await closeHoldingsOf(organizationId, positionId, split.others, 'position deleted');
    {
        const { error } = await supabase.from('hr_job_postings').update({ position_id: null })
            .eq('organization_id', organizationId).eq('position_id', positionId).in('status', [...SETTLED_POSTING_STATUSES]);
        handleSupabaseError({ error, message: 'Failed to delete it' });
    }
    await deleteRow('personnel_positions', positionId, organizationId, name);
    // A holding opened between the holders read and the delete lost its position to 028's SET NULL: open with no position, it
    // would count toward the member's cap and never close. Every open holding of the org with no position ends here (only a
    // raced delete leaves one). The delete has happened, so a failure is logged by its code, never thrown.
    {
        const { error } = await supabase.from('user_hr_position_history')
            .update({ ended_at: new Date().toISOString(), end_reason: 'position deleted' })
            .eq('organization_id', organizationId).is('position_id', null).is('ended_at', null);
        if (error) log.warn('structure: a holding opened during a position delete was not ended', { organizationId, positionId, code: error.code });
    }
    broadcastPositionChange(organizationId, positionId, true);
}

/**
 * Of the accounts holding an award, how many are MEMBERS — live and not on the Client role (the same members every
 * Structure figure counts); the others' award rows (members who left, members demoted to Client) are returned for
 * removal. Throws when the Client role cannot be placed.
 */
async function awardHolders(organizationId: string, table: 'user_certifications' | 'user_specializations', column: string, id: number): Promise<{ live: number; departed: number[] }> {
    const clientRoleId = await clientRoleIdOf(organizationId);
    const rows = await readExactly<{ user_id: number }>('the members holding it', STRUCTURE_MEMBER_CAP,
        () => untypedSelect(table, 'user_id', { count: 'exact', head: true }).eq(column, id),
        (from, to) => untypedSelect(table, 'user_id').eq(column, id).order('user_id', { ascending: true }).range(from, to));
    const ids = [...new Set(rows.map((r) => r.user_id).filter(isId))];
    let live = 0;
    const departed: number[] = [];
    for (const chunk of chunksOf(ids)) {
        const found = await readExactly<{ id: number; deleted_at: string | null; role_id: number | null }>('the members holding it', chunk.length,
            () => supabase.from('users').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('id', chunk),
            (from, to) => untypedSelect('users', 'id, deleted_at, role_id').eq('organization_id', organizationId).in('id', chunk)
                .order('id', { ascending: true }).range(from, to));
        for (const u of found) {
            if (u.deleted_at === null && u.role_id !== clientRoleId) live += 1; else departed.push(u.id);
        }
    }
    return { live, departed };
}

async function deleteAwardRows(table: 'user_certifications' | 'user_specializations', column: string, id: number, userIds: readonly number[]): Promise<void> {
    for (const chunk of chunksOf([...userIds])) {
        const { error } = await untypedTable(table).delete().eq(column, id).in('user_id', chunk);
        handleSupabaseError({ error, message: 'Failed to delete it' });
    }
}

/** admin:delete_certification — refused while a live member holds it or a position requires it. */
export async function deleteCertificationChecked(organizationId: string, rawId: unknown): Promise<void> {
    if (!organizationId) throw new Error('deleteCertification: organizationId is required');
    const certificationId = await assertRowInOrg('certifications', rawId, organizationId, 'certificationId', 'Certification does not belong to this organization.');
    const cert = await existsInOrg('certifications', certificationId, organizationId);
    const name = cert?.name ?? 'This certification';
    let holders: { live: number; departed: number[] };
    try {
        holders = await awardHolders(organizationId, 'user_certifications', 'certification_id', certificationId);
    } catch (err) {
        log.warn('structure: a delete check failed', { organizationId, certificationId, err });
        throw new Error(STRUCTURE_UNREADABLE, { cause: err });
    }
    const positions = await mustCount('positions requiring the certification', () => supabase.from('position_requirements').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('certification_id', certificationId));
    // A course asking for it blocks too (RESTRICT), counted so the refusal says so.
    const courses = await mustCount('courses requiring the certification', () => supabase.from('academy_course_requirements').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('certification_id', certificationId));
    if (holders.live > 0 || positions > 0 || courses > 0) {
        const parts = [holders.live > 0 ? `${people(holders.live)} ${holders.live === 1 ? 'holds' : 'hold'} it` : null,
            positions > 0 ? `${things(positions, 'position requires', 'positions require')} it` : null,
            courses > 0 ? `${things(courses, 'course asks', 'courses ask')} for it` : null].filter(Boolean).join(' and ');
        throw inUse(organizationId, 'CERTIFICATION_IN_USE', `${name} can't be deleted while ${parts}. Revoke it or change the ${requirersOf(positions, courses)} first.`,
            { certificationId, holders: holders.live, positions, courses });
    }
    // The awards still owed of it (completions NOT AWARDED on the courses awarding it) are read and closed
    // (`system:closed`) BEFORE the delete, while the courses still name it: once it goes, no finder by certificate reaches
    // them. A failed read, or a row that would not close, refuses the delete (a retry closes the rest; a row already
    // closed matches nothing).
    let owed: string[];
    try {
        owed = (await owedAwards(organizationId, { certificationId })).map((o) => o.id);
    } catch (err) {
        log.warn('structure: a delete check failed', { organizationId, certificationId, err });
        throw new Error(STRUCTURE_UNREADABLE, { cause: err });
    }
    if (owed.length > 0) {
        const { failed } = await resolveAwardOwedEach(organizationId, owed, { by: 'system', reason: 'closed' });
        if (failed.length > 0) throw new Error(STRUCTURE_UNREADABLE);
    }
    await deleteAwardRows('user_certifications', 'certification_id', certificationId, holders.departed);
    await deleteRow('certifications', certificationId, organizationId, name);
    broadcastToOrg(organizationId, 'reference_update', {});
}

/** admin:delete_specialization — refused while a live member holds it or a position requires it. */
export async function deleteSpecialisationChecked(organizationId: string, rawId: unknown): Promise<void> {
    if (!organizationId) throw new Error('deleteSpecializationTag: organizationId is required');
    const specialisationId = await assertRowInOrg('specialization_tags', rawId, organizationId, 'specialisationId', 'Specialisation does not belong to this organization.');
    const spec = await existsInOrg('specialization_tags', specialisationId, organizationId);
    const name = spec?.name ?? 'This specialisation';
    let holders: { live: number; departed: number[] };
    try {
        holders = await awardHolders(organizationId, 'user_specializations', 'specialization_id', specialisationId);
    } catch (err) {
        log.warn('structure: a delete check failed', { organizationId, specialisationId, err });
        throw new Error(STRUCTURE_UNREADABLE, { cause: err });
    }
    const positions = await mustCount('positions requiring the specialisation', () => supabase.from('position_requirements').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('specialisation_id', specialisationId));
    // A course asking for it blocks too (RESTRICT), counted so the refusal says so.
    const courses = await mustCount('courses requiring the specialisation', () => supabase.from('academy_course_requirements').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('specialisation_id', specialisationId));
    if (holders.live > 0 || positions > 0 || courses > 0) {
        const parts = [holders.live > 0 ? `${people(holders.live)} ${holders.live === 1 ? 'has' : 'have'} it` : null,
            positions > 0 ? `${things(positions, 'position requires', 'positions require')} it` : null,
            courses > 0 ? `${things(courses, 'course asks', 'courses ask')} for it` : null].filter(Boolean).join(' and ');
        throw inUse(organizationId, 'SPECIALISATION_IN_USE', `${name} can't be deleted while ${parts}. Remove it from them first.`,
            { specialisationId, holders: holders.live, positions, courses });
    }
    await deleteAwardRows('user_specializations', 'specialization_id', specialisationId, holders.departed);
    await deleteRow('specialization_tags', specialisationId, organizationId, name);
    broadcastToOrg(organizationId, 'reference_update', {});
}

// ── Rank writers (admin:add_rank / update_rank) ───────────────────────────────────────────────────────

export interface RankInput { id?: unknown; name?: unknown; abbreviation?: unknown; iconUrl?: unknown; sortOrder?: unknown }

const sortOrderOf = (raw: unknown): number => {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 1_000_000) throw new Error('An order is a whole number.');
    return raw;
};

/** The insignia's address as it is stored: empty clears it, and one that would not be kept is refused, never saved as none. */
function insigniaOf(raw: unknown): string | null {
    const refusal = imageAddressRefusal(raw);
    if (refusal !== null) throw new BadRequest(refusal);
    return sanitizeImageUrlOrLocalPath(raw);
}

/** admin:add_rank — a new rank at the bottom of the ladder (ten below the lowest) unless an order is sent. */
export async function addRankChecked(organizationId: string, input: RankInput): Promise<{ id: number }> {
    if (!organizationId) throw new Error('addRank: organizationId is required');
    const name = nameOf(input.name, RANK_NAME_MAX, 'A rank');
    const abbreviation = normaliseRankAbbreviation(input.abbreviation) ?? null;
    const iconUrl = insigniaOf(input.iconUrl);
    let sortOrder: number;
    if (input.sortOrder !== undefined && input.sortOrder !== null) sortOrder = sortOrderOf(input.sortOrder);
    else {
        // NULLS LAST: ranks.sort_order is nullable and Postgres puts NULLs FIRST in a descending order, so one
        // unordered rank made "the lowest" read as 0 and the new rank landed mid-ladder.
        const { data, error } = await supabase.from('ranks').select('sort_order').eq('organization_id', organizationId)
            .order('sort_order', { ascending: false, nullsFirst: false }).limit(1);
        handleSupabaseError({ error, message: 'Failed to add the rank' });
        const lowest = ((data ?? []) as Array<{ sort_order: number | null }>)[0]?.sort_order ?? 0;
        sortOrder = (lowest ?? 0) + 10;
    }
    const row: Record<string, unknown> = {
        organization_id: organizationId, name, icon_url: iconUrl, sort_order: sortOrder,
    };
    if (abbreviation !== null) row.abbreviation = abbreviation;
    const { data, error } = await supabase.from('ranks').insert(row).select('id').single();
    handleSupabaseError({ error, message: 'Failed to add the rank' });
    broadcastToOrg(organizationId, 'reference_update', {});
    const id = (data as { id?: unknown } | null)?.id;
    return { id: isId(id) ? id : 0 };
}

/** admin:update_rank — only the fields sent change; a rank of another org is refused, never a quiet no-op. */
export async function updateRankChecked(organizationId: string, input: RankInput): Promise<void> {
    if (!organizationId) throw new Error('updateRank: organizationId is required');
    if (!isId(input.id)) throw new Error('Invalid rank.');
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = nameOf(input.name, RANK_NAME_MAX, 'A rank');
    if (input.iconUrl !== undefined) patch.icon_url = insigniaOf(input.iconUrl);
    if (input.sortOrder !== undefined && input.sortOrder !== null) patch.sort_order = sortOrderOf(input.sortOrder);
    const abbreviation = normaliseRankAbbreviation(input.abbreviation);
    if (abbreviation !== undefined) patch.abbreviation = abbreviation;
    if (Object.keys(patch).length === 0) throw new Error('Nothing to change.');
    const { data, error } = await supabase.from('ranks').update(patch).eq('id', input.id).eq('organization_id', organizationId).select('id');
    handleSupabaseError({ error, message: 'Failed to update the rank' });
    const rows = Array.isArray(data) ? data : data ? [data] : [];
    if (rows.length === 0) throw crossOrg(organizationId, 'rankId', input.id, RANK_NOT_IN_ORG);
    broadcastToOrg(organizationId, 'reference_update', {});
}

// ── Reorders (admin:reorder_ranks / reorder_units) ────────────────────────

function staleOrder(organizationId: string, kind: 'ranks' | 'units'): RenderableDenial {
    return new RenderableDenial(STRUCTURE_STALE_WORDS, {
        auditEvent: 'structure.reorder.stale_refused',
        outcome: 'refused',
        clientCode: 'STALE_LIST',
        httpStatus: 409,
        fields: { organizationId, kind },
    });
}

/**
 * Every id a reorder sends must be this org's. Nothing is written either way (017's function refuses the set too).
 * Answers each row's stored place.
 */
async function assertReorderIdsInOrg(organizationId: string, kind: 'ranks' | 'units', ids: readonly number[]): Promise<Map<number, number>> {
    const { data, error } = await untypedSelect(kind, 'id, sort_order').eq('organization_id', organizationId).in('id', [...ids])
        .limit(STRUCTURE_REORDER_MAX);
    if (error) {
        log.warn('structure: a reorder in-org check failed', { organizationId, kind, code: error.code });
        throw new Error(STRUCTURE_UNREADABLE);
    }
    const held = new Map(((data ?? []) as Array<{ id: number; sort_order: number | null }>).map((r) => [r.id, r.sort_order ?? 0]));
    const notHeld = ids.filter((id) => !held.has(id));
    if (notHeld.length > 0) {
        throw new RenderableDenial(STRUCTURE_STALE_WORDS, {
            auditEvent: 'authz.cross_org.denied',
            clientCode: 'STALE_LIST',
            httpStatus: 409,
            fields: { organizationId, kind, [kind === 'ranks' ? 'rankId' : 'unitId']: notHeld[0], notInOrg: notHeld.length },
        });
    }
    return held;
}

/**
 * Whether the order a move was made from (`base`) is still the stored one: the same rows, by their place, then as the page
 * breaks a tie. Tied ranks go by id. Tied units go by name in the browser's own language, which the server cannot repeat, so
 * they pass in any order: a reorder gives every row its own place, so a tie is never somebody's order.
 */
function isStoredOrder(kind: 'ranks' | 'units', base: readonly number[], ids: readonly number[], stored: ReadonlyMap<number, number>): boolean {
    if (base.length !== ids.length || !base.every((id) => stored.has(id))) return false;
    return base.every((id, i) => {
        if (i === 0) return true;
        const step = (stored.get(id) as number) - (stored.get(base[i - 1]) as number);
        return step > 0 || (step === 0 && (kind === 'units' || id > base[i - 1]));
    });
}

/** The order the page worked a move out on, as an order; absent (an older page) = not compared. */
const baseOrderOf = (rawBase: unknown, noun: OrderNoun): number[] | null => (rawBase === undefined ? null : normalizeOrder(rawBase, noun, STRUCTURE_REORDER_MAX));

async function reorder(organizationId: string, kind: 'ranks' | 'units', ids: number[], base: number[] | null, parentId: number | null): Promise<{ count: number }> {
    const stored = await assertReorderIdsInOrg(organizationId, kind, ids);
    // Another admin's reorder since: 017's function compares the set alone and would write this one over it.
    if (base !== null && !isStoredOrder(kind, base, ids, stored)) throw staleOrder(organizationId, kind);
    const args: { p_org: string; p_kind: string; p_ids: number[]; p_parent?: number } = { p_org: organizationId, p_kind: kind, p_ids: ids };
    if (parentId !== null) args.p_parent = parentId;
    const { data, error } = await supabase.rpc('structure_reorder', args);
    if (error) {
        if (error.code === 'P0001' && /reorder_set_changed/.test(String(error.message ?? ''))) throw staleOrder(organizationId, kind);
        handleSupabaseError({ error, message: 'Failed to save the order' });
    }
    broadcastToOrg(organizationId, 'reference_update', {});
    return { count: typeof data === 'number' ? data : ids.length };
}

/** The whole ladder, most senior first: exactly the org's ranks, still in the order of `rawBase` where it is sent, or 409 STALE_LIST. */
export async function reorderRanks(organizationId: string, rawIds: unknown, rawBase?: unknown): Promise<{ count: number }> {
    if (!organizationId) throw new Error('reorderRanks: organizationId is required');
    const ids = normalizeOrder(rawIds, RANKS_NOUN, STRUCTURE_REORDER_MAX);
    return reorder(organizationId, 'ranks', ids, baseOrderOf(rawBase, RANKS_NOUN), null);
}

/** One set of siblings, top first: exactly the units under `parentId` (null = the top), still in the order of `rawBase` where it is sent, or 409 STALE_LIST. */
export async function reorderUnits(organizationId: string, rawIds: unknown, rawParentId: unknown, rawBase?: unknown): Promise<{ count: number }> {
    if (!organizationId) throw new Error('reorderUnits: organizationId is required');
    const ids = normalizeOrder(rawIds, UNITS_NOUN, STRUCTURE_REORDER_MAX);
    const base = baseOrderOf(rawBase, UNITS_NOUN);
    const parentId = rawParentId === undefined || rawParentId === null ? null : await assertStructureUnitInOrg(organizationId, rawParentId);
    return reorder(organizationId, 'units', ids, base, parentId);
}

// ── The requirement preview (what a changed bar advises, named before the save) ────────────────

export interface ProposedBar { unitId?: unknown; minRankId?: unknown; requirements?: unknown }

/**
 * admin:preview_position_requirements — the position's holders the PROPOSED bar would leave below it (named, at most
 * PREVIEW_NAMED_MAX, then a count), and how many live members meet the bar before and after. Advice only: nothing is
 * written, and a holder below the bar keeps the position.
 */
export async function previewPositionRequirements(organizationId: string, rawPositionId: unknown, proposed: ProposedBar | null | undefined, nowMs: number = Date.now()): Promise<PositionRequirementsPreview> {
    if (!organizationId) throw new Error('previewPositionRequirements: organizationId is required');
    const positionId = await assertPositionInOrg(organizationId, rawPositionId);
    const p = proposed ?? {};
    const proposedReqs = p.requirements === undefined ? undefined : parseRequirements(p.requirements);
    const unitId = await bindingOf(organizationId, p.unitId, assertStructureUnitInOrg);
    const minRankId = await bindingOf(organizationId, p.minRankId, assertStructureRankInOrg);
    if (proposedReqs) await assertRequirementTargetsInOrg(organizationId, proposedReqs);

    const { data: pos, error } = await supabase.from('personnel_positions').select('id, unit_id, min_rank_id')
        .eq('id', positionId).eq('organization_id', organizationId).maybeSingle();
    if (error || !pos) throw new Error(STRUCTURE_UNREADABLE);
    const currentReqs = (await readRequirements(organizationId, positionId)).map(toRequirement).filter((r): r is PositionRequirement => r !== null);
    const before: PositionBar = { unitId: pos.unit_id ?? null, minRankId: pos.min_rank_id ?? null, requirements: currentReqs };
    const after: PositionBar = {
        unitId: unitId === undefined ? before.unitId : unitId,
        minRankId: minRankId === undefined ? before.minRankId : minRankId,
        requirements: proposedReqs ?? before.requirements,
    };
    const awards = awardIdsOf([before, after]);
    const [members, ranks] = await Promise.all([
        readMemberFacts(organizationId, awards.certificationIds, awards.specialisationIds, nowMs),
        readRanks(organizationId),
    ]);
    const ladder = ladderOf(ranks.map((r) => ({ id: r.id, sortOrder: r.sort_order })));
    let meetingBefore = 0;
    let meetingAfter = 0;
    const below: Array<{ id: number; name: string }> = [];
    let holders = 0;
    for (const m of members) {
        if (meetsPosition(m, before, ladder, nowMs).meets) meetingBefore += 1;
        const meetsAfter = meetsPosition(m, after, ladder, nowMs).meets;
        if (meetsAfter) meetingAfter += 1;
        if (m.positionIds.includes(positionId)) {
            holders += 1;
            if (!meetsAfter) below.push({ id: m.userId, name: m.name });
        }
    }
    const named = below.slice(0, PREVIEW_NAMED_MAX);
    return {
        positionId,
        holders,
        belowAfter: { count: below.length, named, more: below.length - named.length },
        meeting: { before: meetingBefore, after: meetingAfter },
    };
}
