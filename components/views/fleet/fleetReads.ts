import type { FleetBerthView, FleetBerthsView, FleetBlock, FleetCalendarView, FleetGroupsView, FleetHangarView, FleetHullModel, FleetHullRecordView, FleetLoansView, FleetMaintenanceView, FleetReadinessView, FleetRegisterView, FleetRepairsView, ListMeta } from '../../../types';
import { placeLine } from '../../shared/ui/surface/logisticsMeasure';
import { useCallback, useMemo, useState } from 'react';
import { calendarFroms, mergeBookings, weekStartOf } from './bookings/bookingsModel';
import { fleetQuery, isBlock, useFleetRead, type FleetRead } from './useFleetRead';

/**
 * What the member pages accept from the Fleet reads (api/query.ts `fleet_hangar`, `fleet_berths`, `fleet_catalog`,
 * `fleet_hull`). A body that is not the shape is refused whole (null → "Couldn't read"), never patched into an empty
 * list; each block keeps its own `ok | unavailable` so one failed part never blanks the page.
 */
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const okRows = (b: unknown): boolean => isBlock(b) && (b.status !== 'ok' || Array.isArray((b as { rows?: unknown }).rows));

export function landHangar(raw: unknown): FleetHangarView | null {
    if (!obj(raw) || !okRows(raw.hulls) || !okRows(raw.ahead) || !isBlock(raw.summary)) return null;
    return raw as unknown as FleetHangarView;
}

export function landBerths(raw: unknown): FleetBerthsView | null {
    if (!obj(raw) || !okRows(raw.berths) || !isBlock(raw.unplaced)) return null;
    return raw as unknown as FleetBerthsView;
}

export type FleetCatalogView = FleetBlock<{ rows: FleetHullModel[]; catalogMeta: ListMeta }>;
export function landCatalog(raw: unknown): FleetCatalogView | null {
    if (!okRows(raw)) return null;
    return raw as FleetCatalogView;
}

export function landHull(raw: unknown): FleetHullRecordView | null {
    if (!obj(raw) || !obj(raw.hull) || typeof (raw.hull as { id?: unknown }).id !== 'number' || !obj(raw.can)) return null;
    if (!isBlock(raw.berth) || !okRows(raw.committed) || !okRows(raw.history) || !isBlock(raw.flownOn)) return null;
    return raw as unknown as FleetHullRecordView;
}

/**
 * A berth as a person reads it: its catalogue site, then the org's own name ("Area18 · Hangar A"), said once when they
 * are the same; a berth with no site is its name alone.
 */
export function berthLabel(b: Pick<FleetBerthView, 'name'> & { site?: FleetBerthView['site'] }): string {
    return placeLine(b.name, b.site ? (b.site.path ?? b.site.name) : null);
}

/** Berth labels by id, from an ok berths read (null: the read failed, so a name is "not known", never "Somewhere else"). */
export function berthNames(view: FleetBerthsView | null): Map<number, string> | null {
    if (!view || view.berths.status !== 'ok') return null;
    return new Map(view.berths.rows.map((b) => [b.id, berthLabel(b)] as const));
}

/** The register (the funnel, the shown hulls, private counts per capability), each block checked. */
export function landRegister(raw: unknown): FleetRegisterView | null {
    if (!obj(raw) || !okRows(raw.hulls) || !isBlock(raw.funnel) || !isBlock(raw.privateByCapability)) return null;
    const f = raw.funnel as { status: string; bookedNowIds?: unknown };
    if (f.status === 'ok' && !Array.isArray(f.bookedNowIds)) return null;
    return raw as unknown as FleetRegisterView;
}

/** The group tree with its placements, each block checked. */
export function landGroups(raw: unknown): FleetGroupsView | null {
    if (!obj(raw) || !okRows(raw.groups) || !isBlock(raw.unplaced)) return null;
    return raw as unknown as FleetGroupsView;
}

/** The officer's three reads (`fleet_readiness`, `fleet_calendar`, `fleet_maintenance`), each block kept apart. */
const windowOf = (v: unknown): boolean => obj(v) && typeof v.startsAt === 'string' && typeof v.endsAt === 'string';

export function landReadiness(raw: unknown): FleetReadinessView | null {
    if (!obj(raw) || !windowOf(raw.window) || !okRows(raw.rows)) return null;
    const rows = raw.rows as { status: string; assessed?: unknown; clear?: unknown; privateCount?: unknown };
    if (rows.status === 'ok' && (typeof rows.assessed !== 'number' || typeof rows.clear !== 'number' || typeof rows.privateCount !== 'number')) return null;
    return raw as unknown as FleetReadinessView;
}

export function landCalendar(raw: unknown): FleetCalendarView | null {
    if (!obj(raw) || !windowOf(raw.window) || !okRows(raw.hulls) || !okRows(raw.bookings)) return null;
    return raw as unknown as FleetCalendarView;
}

export function landMaintenance(raw: unknown): FleetMaintenanceView | null {
    if (!obj(raw) || !isBlock(raw.conditions) || !okRows(raw.needsWork) || !isBlock(raw.cover)) return null;
    const cover = raw.cover as { status: string; lapsingSoon?: unknown; lapsed?: unknown };
    if (cover.status === 'ok' && (!Array.isArray(cover.lapsingSoon) || !Array.isArray(cover.lapsed))) return null;
    return raw as unknown as FleetMaintenanceView;
}

/**
 * The officers' loans (`fleet_loans`): open (with its exact counts and the withheld number) and returned in 30 days,
 * each block kept apart; a block whose counts are not numbers is refused whole (never a zero in their place).
 */
export function landLoans(raw: unknown): FleetLoansView | null {
    if (!obj(raw) || !okRows(raw.open) || !okRows(raw.returned)) return null;
    const open = raw.open as { status: string; counts?: unknown; withheld?: unknown };
    if (open.status === 'ok' && (!obj(open.counts) || typeof open.counts.out !== 'number' || typeof open.counts.overdue !== 'number' || typeof open.withheld !== 'number')) return null;
    const back = raw.returned as { status: string; withheld?: unknown };
    if (back.status === 'ok' && typeof back.withheld !== 'number') return null;
    return raw as unknown as FleetLoansView;
}

/**
 * The officers' repairs (`fleet_repairs`): open, in hand and closed in 30 days, each block kept apart; a block whose
 * withheld count is not a number is refused whole (never a zero in its place). `accounts` rides only while Finances is
 * on, to fleet staff (absent otherwise).
 */
export function landRepairs(raw: unknown): FleetRepairsView | null {
    if (!obj(raw) || !okRows(raw.open) || !okRows(raw.inHand) || !okRows(raw.closed)) return null;
    for (const b of [raw.open, raw.inHand, raw.closed] as Array<{ status: string; withheld?: unknown }>) {
        if (b.status === 'ok' && typeof b.withheld !== 'number') return null;
    }
    if (raw.accounts !== undefined && !okRows(raw.accounts)) return null;
    if (raw.financesOn !== true && raw.financesOn !== false && raw.financesOn !== null) return null;
    return raw as unknown as FleetRepairsView;
}

/**
 * This week as Bookings opens on it (the reader's Monday to Sunday; one calendar read, or two merged when the week
 * straddles two UTC reads; bookingsModel.calendarFroms), for fleet staff; the module header's Bookings count, the
 * Overview's "needs you" and Bookings' own "N waiting" all count the same requests. Off (no read) for everyone else. The
 * two reads land as one view: its window spans both, and a block either read failed is unavailable.
 */
export function useWeekAhead(on: boolean): FleetRead<FleetCalendarView> {
    const [froms] = useState(() => calendarFroms(weekStartOf(Date.now())));
    const a = useFleetRead(on ? fleetQuery('fleet_calendar', { from: froms[0], days: 7 }) : null, landCalendar);
    const b = useFleetRead(on && froms[1] ? fleetQuery('fleet_calendar', { from: froms[1], days: 7 }) : null, landCalendar);
    const reloadA = a.reload;
    const reloadB = b.reload;
    const reload = useCallback(() => { reloadA(); reloadB(); }, [reloadA, reloadB]);
    const state = useMemo((): FleetRead<FleetCalendarView>['state'] => {
        if (froms.length === 1) return a.state;
        if (a.state.status === 'loading' || b.state.status === 'loading') return { status: 'loading' };
        if (a.state.status !== 'ok' || b.state.status !== 'ok') return { status: 'unavailable' };
        const x = a.state.data;
        const y = b.state.data;
        return {
            status: 'ok',
            data: {
                window: { startsAt: x.window.startsAt, endsAt: y.window.endsAt },
                hulls: x.hulls,
                bookings: x.bookings.status === 'ok' && y.bookings.status === 'ok' ? { status: 'ok', rows: mergeBookings(x.bookings.rows, y.bookings.rows) } : { status: 'unavailable' },
            },
        };
    }, [froms.length, a.state, b.state]);
    return { state, reload };
}
