import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ConsoleBlock, StructureReads, StructureSubset, User } from '../types';
import { subsetQuery, useConsoleRead, type ConsoleRead } from '../components/views/admin/console/shell/useConsoleRead';
import { keepBlocks, structureSaves } from '../components/views/admin/console/structure/structureSaves';
import type { QueueState } from '../components/views/admin/console/structure/saveQueue';
import { useMembers } from '../contexts/MembersContext';

/**
 * Every block is `ok` with its rows or `unavailable` (a block that failed is said, never drawn as an empty
 * tree); `classification` is present only for a viewer who opens Classification & vetting, `listedInHr` only
 * while `hrListings` is `shown`.
 *
 *   const { read, retry } = useStructure(refreshKey); const { chart, saves } = useStructureChart(); // a page
 *   that writes: its own saves drawn over the read const { read } = useStructureReads('unit', 12); // what
 *   reads one object, or null → nothing read
 *
 * `refreshKey`: `useStructureRefreshKey()` (the units, the ranks and the roster's digest) so a change made elsewhere
 * re-reads the chart without a new realtime path. The body lands only in its shape.
 */
const isBlock = (b: unknown, data: (d: unknown) => boolean): boolean => {
    if (!b || typeof b !== 'object') return false;
    const s = (b as { state?: unknown }).state;
    if (s === 'unavailable') return true;
    return s === 'ok' && data((b as { data?: unknown }).data);
};
const isRows = (d: unknown): boolean => Array.isArray(d) && d.every((r) => !!r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'number');
const isCount = (d: unknown): boolean => typeof d === 'number' && Number.isSafeInteger(d) && d >= 0;

export function landStructure(raw: unknown): StructureSubset | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!isBlock(r.units, isRows) || !isBlock(r.ranks, isRows) || !isBlock(r.positions, isRows)) return null;
    if (!isBlock(r.unassigned, isCount)) return null;
    if (r.hrListings !== 'shown' && r.hrListings !== 'withheld') return null;
    if (r.classification !== undefined && !isBlock(r.classification, isRows)) return null;
    return raw as StructureSubset;
}

/**
 * Per member, only what a `structure` figure counts (the role, for the Client aside; the unit, the rank, the positions, the
 * clearance, the specialisations and certifications). A member's name, picture, duty or away moving changes no figure, so
 * it re-reads no chart; a member joining, leaving or moving does. The pages still draw names from `members` itself.
 */
export function structureRosterDigest(members: readonly User[]): string {
    const ids = (rows: ReadonlyArray<{ id: number }> | undefined) => (rows ?? []).map((r) => r.id).join('.');
    return members.map((m) => [
        m.id, m.roleId, m.unit?.id ?? '', m.rank?.id ?? '', ids(m.positions), m.clearanceLevel?.id ?? '',
        ids(m.specializations), ids(m.certifications),
    ].join(':')).join('|');
}

/**
 * What the Structure pages key their chart read on (and, beside their own writes, the `reads` panel): the unit and rank
 * slices, the roster digest, and any further slice the page names (Classification: the clearance ladder). Each slice keeps
 * its identity while its data is equal (lib/keepEqual.ts), so a `main` that moved nothing the chart counts reads nothing.
 */
export function useStructureRefreshKey(extra: unknown = null): unknown {
    const { units, ranks, members } = useMembers();
    const roster = useMemo(() => structureRosterDigest(members), [members]);
    return useMemo(() => [units, ranks, roster, extra], [units, ranks, roster, extra]);
}

export function useStructure(refreshKey?: unknown, on = true): ConsoleRead<StructureSubset> {
    return useConsoleRead(on ? 'structure' : null, landStructure, refreshKey);
}

export interface StructureChart extends ConsoleRead<StructureSubset> {
    /** What to draw: the last read with every act of this tab that it cannot know yet over it; null until one is read. */
    chart: StructureSubset | null;
    /** The same without this tab's deletes: a row being deleted is still in it, so what is open on it stays open. */
    undeleted: StructureSubset | null;
    /** The last re-read, or a part of it, failed: what is drawn is what was last read (the page says so). */
    stale: boolean;
    /** The last read as the server answered it. */
    server: StructureSubset | null;
    saves: QueueState<StructureSubset>;
    /** The key the chart is read on, for the `reads` panel beside it. */
    readsKey: unknown;
}

/**
 * The chart for a page that writes to it (components/views/admin/console/structure/structureSaves.ts). While a run of saves
 * is going the page reads nothing (each landing would ask again); one re-read follows the run.
 */
export function useStructureChart(on = true): StructureChart {
    const slices = useStructureRefreshKey();
    const saves = useSyncExternalStore(structureSaves.subscribe, structureSaves.get);
    const [kept, setKept] = useState(() => ({ slices, epoch: saves.epoch }));
    if (kept.epoch !== saves.epoch || (!saves.held && kept.slices !== slices)) setKept({ slices, epoch: saves.epoch });
    const { read, retry } = useStructure(kept, on);
    // A re-read that failed, whole or in part, never takes the page (and what is being typed on it) away.
    const [last, setLast] = useState<{ raw: StructureSubset; server: StructureSubset; begun: number; whole: boolean } | null>(null);
    if (read.status === 'ok' && last?.raw !== read.data) {
        const { chart: held, whole } = keepBlocks(last?.server ?? null, read.data);
        // Part of it is older: the acts answered since that part was read are still drawn over it.
        setLast({ raw: read.data, server: held, begun: whole ? read.begun : last?.begun ?? 0, whole });
    }
    const server = last?.server ?? null;
    const begun = last?.begun ?? 0;
    const landed = read.status === 'ok' ? read.data : null;
    const landedAt = read.status === 'ok' ? read.begun : 0;
    // As it is drawn, not after: a press the moment it shows is worked out on it.
    useLayoutEffect(() => { if (landed) structureSaves.land(landed, landedAt); }, [landed, landedAt]);
    useEffect(() => { if (read.status === 'error') structureSaves.missed(); }, [read]);
    const chart = useMemo(() => (server ? structureSaves.over(saves, server, begun) : null), [saves, server, begun]);
    const undeleted = useMemo(() => {
        const entries = saves.entries.filter((e) => e.save.act !== 'delete');
        return server && entries.length < saves.entries.length ? structureSaves.over({ ...saves, entries }, server, begun) : chart;
    }, [saves, server, begun, chart]);
    return { read, retry, chart, undeleted, server, stale: last !== null && (read.status === 'error' || !last.whole), saves, readsKey: kept };
}

export type StructureReadsKind = StructureReads['kind'];

export function landStructureReads(raw: unknown): StructureReads | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.kind !== 'string' || typeof r.id !== 'number' || !Array.isArray(r.readers)) return null;
    const ok = r.readers.every((x) => !!x && typeof x === 'object'
        && typeof (x as { words?: unknown }).words === 'string'
        && ((x as { count?: unknown }).count === null || isCount((x as { count?: unknown }).count)));
    return ok ? raw as StructureReads : null;
}

/** What reads one unit, rank, position, certification or specialisation; null kind or id reads nothing. */
export function useStructureReads(kind: StructureReadsKind | null, id: number | null, refreshKey?: unknown): ConsoleRead<StructureReads> {
    const query = useMemo(
        () => (kind !== null && id !== null && Number.isSafeInteger(id) && id > 0 ? subsetQuery('structure', { reads: `${kind}:${id}` }) : null),
        [kind, id],
    );
    return useConsoleRead(query, landStructureReads, refreshKey);
}

/** Unwrap a block for a page: its rows, or null for `unavailable` (the page then says it could not read them). */
export const blockData = <T,>(b: ConsoleBlock<T> | undefined): T | null => (b && b.state === 'ok' ? b.data : null);
