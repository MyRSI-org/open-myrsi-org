// eras.
//
// An era is one row of org_eras. Era 1 is the time before any row. A start is ONE claim-first SQL call,
// logistics_start_era: under a per-org advisory lock it locks what the wipe touches, counts again and refuses P0001
// era_stale when the confirm's figures moved — so two replicas, two tabs or two managers start at most ONE era, and only
// the winner tells anybody. An undo (logistics_undo_era) is the same shape: the org's newest live era, within 7 days of
// its start (checked at the call, no sweep), claimed first; a second undo is refused P0001 era_not_undoable.
//
// The figures the start re-counts are logistics_era_counts — the ONE predicate the confirm shows and the start checks.

import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { RenderableDenial } from '../errors.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { closeUnitAsksForEra } from './qmUnitAsks.js';
import { closeSupplyForEra } from './logisticsSupply.js';
import { log as baseLog } from '../log.js';
import { rowsOrThrow } from './search/text.js';
import {
    ERA_UNDO_DAYS, eraNameProblem, eraStartPhrase, eraUndoPhrase, phraseConfirms, landEraFigures,
    type EraFigureKey,
} from '../logistics/rules.js';
import type { LogisticsEraFigures, LogisticsEraState, LogisticsEraSummary, LogisticsRead } from '../../types.js';

const log = baseLog.child({ module: 'db.eras' });

/** The permission that starts or undoes an era: named in Admin, never office-grantable, never a Client's. */
export const ERA_PERMISSION = 'admin:data:era';

/** How many eras a read lists (an org starts one per game wipe — a handful a year). */
export const ERA_LIST_CAP = 100;

const DAY_MS = 86_400_000;

interface EraRow { id: number; number: number; name: string; started_at: string; reversed_at: string | null }

/** The eras list's columns: listEras and the week's leg read the same (read parity). */
const ERA_LIST_COLS = 'id, number, name, started_at, reversed_at';

function toSummary(r: EraRow, newestLiveId: number | null, now: number): LogisticsEraSummary {
    const until = Date.parse(r.started_at) + ERA_UNDO_DAYS * DAY_MS;
    return {
        id: Number(r.id),
        number: Number(r.number),
        name: r.name,
        startedAt: r.started_at,
        reversedAt: r.reversed_at,
        undoableUntil: r.id === newestLiveId && r.reversed_at === null && until > now ? new Date(until).toISOString() : null,
    };
}

/** The org's eras, newest first, at most ERA_LIST_CAP. Throws on a failed read. */
export async function listEras(organizationId: string): Promise<LogisticsEraSummary[]> {
    if (!organizationId) throw new Error('listEras: organizationId is required');
    const { data, error } = await supabase.from('org_eras')
        .select(ERA_LIST_COLS)
        .eq('organization_id', organizationId)
        .order('number', { ascending: false })
        .limit(ERA_LIST_CAP);
    handleSupabaseError({ error, message: 'Failed to load the eras' });
    const rows = (data ?? []) as EraRow[];
    const newestLive = rows.find((r) => r.reversed_at === null) ?? null;
    const now = Date.now();
    return rows.map((r) => toSummary(r, newestLive?.id ?? null, now));
}

/**
 * The org's newest live era, the eras list's columns, for Fleet's open claims (a claim opened before it says so). Null: no live era
 * (era 1). Throws on a failed read: the caller draws nothing off it rather than a guess.
 */
export async function readNewestLiveEra(organizationId: string): Promise<{ number: number; name: string; startedAt: string } | null> {
    if (!organizationId) throw new Error('readNewestLiveEra: organizationId is required');
    const { data, error } = await supabase.from('org_eras')
        .select(ERA_LIST_COLS)
        .eq('organization_id', organizationId)
        .is('reversed_at', null)
        .order('number', { ascending: false })
        .limit(1);
    handleSupabaseError({ error, message: 'Failed to load the eras' });
    const row = ((data ?? []) as EraRow[]).find((r) => r.reversed_at === null);
    return row ? { number: Number(row.number), name: row.name, startedAt: new Date(Date.parse(row.started_at)).toISOString() } : null;
}

/** An era begun inside the week, as the week draws it: its number, its name, when it began. Never the live figures. */
export interface WeekEraRow { id: number; number: number; name: string; startedAt: string }

/**
 * The week's eras: the eras list (`logistics_era`, any member) filtered IN SQL to an era begun inside the week and not
 * reversed, earliest first, at cap + 1. Never the figures (admin:data:era's). The caller ran the gate (the Logistics
 * switch, never a Client). Strict: a failed read throws its PostgREST code alone, never the message.
 */
export async function readWeekEras(organizationId: string, ask: { from: string; to: string; cap: number }): Promise<{ rows: WeekEraRow[]; more: boolean }> {
    if (!organizationId) throw new Error('readWeekEras: organizationId is required');
    const instantOf = (v: unknown, what: string): string => {
        const ms = typeof v === 'string' ? Date.parse(v) : NaN;
        if (!Number.isFinite(ms)) throw new Error(`the week's ${what} is not an instant`);
        return new Date(ms).toISOString();
    };
    const from = instantOf(ask.from, 'start');
    const to = instantOf(ask.to, 'end');
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    const data = rowsOrThrow<EraRow>(await supabase.from('org_eras')
        .select(ERA_LIST_COLS)
        .eq('organization_id', organizationId)
        .is('reversed_at', null)
        .gte('started_at', from)
        .lt('started_at', to)
        .order('started_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(cap + 1), "the week's eras");
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    // Held again after SQL: a reversed era, or one begun outside the week, is never a row.
    const rows = data.filter((r) => r.reversed_at === null && Date.parse(r.started_at) >= fromMs && Date.parse(r.started_at) < toMs);
    return {
        rows: rows.slice(0, cap).map((r) => ({ id: Number(r.id), number: Number(r.number), name: r.name, startedAt: new Date(Date.parse(r.started_at)).toISOString() })),
        more: data.length > cap,
    };
}

/** The era the org is in: the newest live one, else era 1. */
export function currentEraOf(eras: readonly LogisticsEraSummary[]): LogisticsEraState['current'] {
    const live = eras.find((e) => e.reversedAt === null);
    return live ? { number: live.number, name: live.name, startedAt: live.startedAt } : { number: 1, name: null, startedAt: null };
}

/** The confirm's figures (logistics_era_counts), exactly the nine keys, or a throw. */
export async function readEraFigures(organizationId: string): Promise<LogisticsEraFigures> {
    if (!organizationId) throw new Error('readEraFigures: organizationId is required');
    const { data, error } = await supabase.rpc('logistics_era_counts', { p_org: organizationId });
    handleSupabaseError({ error, message: 'Failed to count what an era start would touch' });
    const figures = landEraFigures(data);
    if (!figures) throw new Error('readEraFigures: the counts came back in an unexpected shape');
    return figures;
}

/**
 * The `logistics_era` subset: the current era and the eras list for any member; the live figures (with the phrase
 * they must type) only for an `admin:data:era` holder. A failed figures read is `unavailable`, never zeros.
 */
export async function readEraState(organizationId: string, viewer: { permissions?: readonly string[] | null }): Promise<LogisticsEraState> {
    const eras = await listEras(organizationId);
    const out: LogisticsEraState = { current: currentEraOf(eras), eras };
    if (permissionSatisfied(viewer?.permissions, ERA_PERMISSION)) {
        let figures: LogisticsRead<{ figures: LogisticsEraFigures; phrase: string }>;
        try {
            const f = await readEraFigures(organizationId);
            // The figures exactly as the start takes them back, the phrase beside them (never merged in: a start
            // checks for exactly the nine keys).
            figures = { state: 'ok', data: { figures: f, phrase: eraStartPhrase(f.era) } };
        } catch (err) {
            log.warn('era figures unavailable', { organizationId, err });
            figures = { state: 'unavailable' };
        }
        out.figures = figures;
    }
    return out;
}

export interface EraStartResult {
    eraId: number;
    number: number;
    kitLines: number;
    stockLines: number;
    issuancesWiped: number;
    listingsPaused: number;
    /** Members whose active kit the wipe closed (told, bell only). */
    holders: number[];
    /** The withdrawals the era denied (their owed-work rows are resolved by the handler). */
    withdrawalsDenied: string[];
    requesters: number[];
    /** The unit asks the era closed as wiped (their owed rows resolved here), and who filed them (told by the handler). */
    unitAsksWiped: number;
    unitAskers: number[];
    /** The supply asks the era closed (their offers with them, owed rows resolved here), and who had offered (told by the handler). */
    supplyAsksClosed: number;
    supplyOfferers: number[];
}

const intsOf = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x) => Number.isSafeInteger(x)).map(Number) : []);
const stringsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') as string[] : []);

function staleCount(organizationId: string, figures: LogisticsEraFigures | null): RenderableDenial {
    return new RenderableDenial('The stores changed since you looked. Check the new figures and confirm again.', {
        auditEvent: 'logistics.era.stale',
        clientCode: 'STALE_COUNT',
        httpStatus: 409,
        fields: { organizationId },
        data: figures ? { figures, phrase: eraStartPhrase(figures.era) } : {},
    });
}

/**
 * `logistics:start_era` {name, phrase, expected}. The name is said in words first; the figures must be exactly the nine
 * keys; the phrase must be START ERA {n} for the era those figures number. Then ONE call to logistics_start_era, which
 * re-counts under its locks: era_stale → 409 STALE_COUNT carrying the new figures (read again, after the refusal).
 */
export async function startEra(
    organizationId: string,
    actorUserId: number,
    input: { name?: unknown; phrase?: unknown; expected?: unknown },
): Promise<EraStartResult> {
    if (!organizationId) throw new Error('startEra: organizationId is required');
    const nameProblem = eraNameProblem(input.name);
    if (nameProblem) throw new Error(nameProblem);
    // Figures that are not the nine keys are a malformed call (400), never "the stores changed".
    const expected = landEraFigures(input.expected);
    if (!expected) throw new Error('Send back the figures you were shown, as they are.');
    if (!phraseConfirms(input.phrase, eraStartPhrase(expected.era))) {
        throw new Error(`Type ${eraStartPhrase(expected.era)} to confirm.`);
    }
    const payload: Record<EraFigureKey, number> = expected;
    const { data, error } = await supabase.rpc('logistics_start_era', {
        p_org: organizationId,
        p_actor: actorUserId,
        p_name: input.name as string,
        p_expected: payload,
    });
    if (error && error.code === 'P0001' && /era_stale/.test(error.message ?? '')) {
        throw staleCount(organizationId, await readEraFigures(organizationId).catch(() => null));
    }
    handleSupabaseError({ error, message: 'Failed to start the era' });
    const r = (data ?? {}) as Record<string, unknown>;
    const result: EraStartResult = {
        eraId: Number(r.era_id),
        number: Number(r.number),
        kitLines: Number(r.kit_lines ?? 0),
        stockLines: Number(r.stock_lines ?? 0),
        issuancesWiped: Number(r.issuances_wiped ?? 0),
        listingsPaused: Number(r.listings_paused ?? 0),
        holders: intsOf(r.holders),
        withdrawalsDenied: stringsOf(r.withdrawals_denied),
        requesters: intsOf(r.requesters),
        unitAsksWiped: 0,
        unitAskers: [],
        supplyAsksClosed: 0,
        supplyOfferers: [],
    };
    // What an open ask names has just been zeroed. Never fails the era: a close that failed leaves the ask for a quartermaster to
    // decline (a press on it finds the shelf empty) and its owed row with it.
    try {
        const wiped = await closeUnitAsksForEra(organizationId, actorUserId);
        result.unitAsksWiped = wiped.closed.length;
        result.unitAskers = wiped.askers;
    } catch (err) {
        log.error('the era did not close the open unit asks', { organizationId, err });
    }
    // The same for what the org asked members to bring: the list starts again. A close that failed leaves the ask open with its
    // offers still live, each one a manager can close or decline.
    try {
        const closed = await closeSupplyForEra(organizationId, actorUserId);
        result.supplyAsksClosed = closed.asks.length;
        result.supplyOfferers = closed.members;
    } catch (err) {
        log.error('the era did not close the open supply asks', { organizationId, err });
    }
    broadcastToOrg(organizationId, 'qm:inventory_update', {});
    broadcastToOrg(organizationId, 'qm:issuance_update', {});
    broadcastToOrg(organizationId, 'warehouse:stock_update', {});
    broadcastToOrg(organizationId, 'warehouse:request_update', {});
    return result;
}

export interface EraUndoResult { eraId: number; number: number; kitLines: number; stockLines: number; issuancesReopened: number; holders: number[] }

/** The one refusal for an era that cannot be undone: missing, another org's, reversed, not the newest, or too old. */
function notUndoable(organizationId: string, eraId: unknown): RenderableDenial {
    return new RenderableDenial(`Only the newest era can be undone, within ${ERA_UNDO_DAYS} days of its start.`, {
        auditEvent: 'logistics.era.not_undoable',
        clientCode: 'ERA_NOT_UNDOABLE',
        httpStatus: 409,
        fields: { organizationId, eraId: Number.isSafeInteger(eraId) ? eraId : null },
    });
}

/**
 * The undo would put stock or kit back at a place, or on a kit line, archived since the era began (stock goes only
 * to a live place). Nothing was written; restoring the place or the line lets the undo run.
 */
function linesArchived(organizationId: string, eraId: number): RenderableDenial {
    return new RenderableDenial('A place or kit line this era emptied has been archived since. Restore it, then undo the era.', {
        auditEvent: 'logistics.era.lines_archived',
        clientCode: 'ERA_LINES_ARCHIVED',
        httpStatus: 409,
        fields: { organizationId, eraId },
    });
}

/** `logistics:undo_era` {eraId, phrase}: UNDO ERA {n}, then ONE claim-first call to logistics_undo_era. */
export async function undoEra(
    organizationId: string,
    actorUserId: number,
    input: { eraId?: unknown; phrase?: unknown },
): Promise<EraUndoResult> {
    if (!organizationId) throw new Error('undoEra: organizationId is required');
    const eraId = input.eraId;
    if (typeof eraId !== 'number' || !Number.isSafeInteger(eraId) || eraId <= 0) throw notUndoable(organizationId, eraId);
    const { data: era, error: readErr } = await supabase.from('org_eras')
        .select('id, number')
        .eq('id', eraId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to load the era' });
    if (!era) throw notUndoable(organizationId, eraId);
    if (!phraseConfirms(input.phrase, eraUndoPhrase(Number(era.number)))) {
        throw new Error(`Type ${eraUndoPhrase(Number(era.number))} to confirm.`);
    }
    const { data, error } = await supabase.rpc('logistics_undo_era', { p_org: organizationId, p_actor: actorUserId, p_era: eraId });
    if (error && error.code === 'P0001' && /era_not_undoable/.test(error.message ?? '')) throw notUndoable(organizationId, eraId);
    if (error && error.code === 'P0001' && /era_lines_archived/.test(error.message ?? '')) throw linesArchived(organizationId, eraId);
    handleSupabaseError({ error, message: 'Failed to undo the era' });
    const r = (data ?? {}) as Record<string, unknown>;
    broadcastToOrg(organizationId, 'qm:inventory_update', {});
    broadcastToOrg(organizationId, 'qm:issuance_update', {});
    broadcastToOrg(organizationId, 'warehouse:stock_update', {});
    return {
        eraId,
        number: Number(r.number),
        kitLines: Number(r.kit_lines ?? 0),
        stockLines: Number(r.stock_lines ?? 0),
        issuancesReopened: Number(r.issuances_reopened ?? 0),
        holders: intsOf(r.holders),
    };
}
