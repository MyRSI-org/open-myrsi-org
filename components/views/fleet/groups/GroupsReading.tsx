import React, { useMemo, useRef, useState } from 'react';
import type { FleetGroupView, FleetGroupsView, FleetHull } from '../../../../types';
import { ActionButton, Chip, MemberChip, MonoLabel, Pager, Popover, ScaleTile, StatusChip, WithheldRow, usePagedRows, type ScaleTileTone } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useNotification } from '../../../../contexts/NotificationContext';
import { HULL_SIZES, SIZE_WORDS } from '../../../../lib/fleet/sizes';
import { useFleetRead, type FleetRead } from '../useFleetRead';
import { landGroups } from '../fleetReads';
import { useFleetAct } from '../useFleetAct';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { hullTitle } from '../fleetModel';
import type { FleetShellApi } from '../shell/FleetShell';
import { hullTone, rowState, rowSub, rowTitle, type RowState } from '../fleetList/listModel';
import ClearMeter from '../fleetList/ClearMeter';
import { Fold } from '../shell/Fold';
import PageTop from '../../../shared/PageTop';
import {
    endOrder, groupDropAt, parentChoices, planGroupDrop, planGroupStep, planGroupUnder, planHullDrop, planHullStep, planHullToGroup, planPlace, siblingsOf,
    toMove, type GroupDrop, type HullDrag, type Op,
} from './groupMoves';
import { GroupFormDialog, PickGroupDialog, PlaceHullsDialog, type GroupFormValue } from './GroupDialogs';

/**
 * By group, the command reading; the org's chain of command as nested groups, each saying who commands it, what sits
 * under it and how many of its hulls are clear now, with its hulls in their order (a tile the size of the hull, its
 * state). A group with nothing in it says so. Private hulls placed in a group are a withheld line in it, counted, never
 * named. Hulls in no group are listed apart ("Not in a group"), at the side on a wide screen.
 *
 * Fleet staff (fleet:manage) edit it in place: every group and hull has a menu (Move up, Move down, Move under…, Move
 * to group…, Place in…), and every drag is the same call as its menu twin (groupMoves.ts). Without fleet:manage there
 * is no menu, no drag and no Create group (hidden, never greyed). Seats and crew are not drawn (test 4 is not assessed).
 */
const CLOSED_KEY = 'myrsi.fleet.groups.closed.v1';
const HULL_CAP = 12;
/** Hulls not in a group, a page on the rail's kit Pager. */
const LOOSE_PAGE = 8;

const TYPE_ICON: Readonly<Record<string, string>> = {
    Division: 'fa-shield-halved', Squadron: 'fa-jet-fighter', Wing: 'fa-feather-pointed', Taskforce: 'fa-crosshairs', Flight: 'fa-plane',
};
const typeIcon = (t: string) => TYPE_ICON[t] ?? 'fa-sitemap';

type Drag = { kind: 'group'; id: number } | { kind: 'hull'; drag: HullDrag } | { kind: 'loose'; hullId: number };
type DropMark = { key: string; pos: GroupDrop };
type Dialog =
    | { kind: 'create'; parentId: number | null }
    | { kind: 'edit'; group: FleetGroupView }
    | { kind: 'under'; group: FleetGroupView }
    | { kind: 'hullTo'; drag: HullDrag; name: string }
    | { kind: 'place'; group: FleetGroupView; looseOnly?: boolean }
    | { kind: 'placeLoose'; hull: FleetHull }
    | { kind: 'placeAll' };

function readClosed(): Set<number> {
    try {
        const v = JSON.parse(window.localStorage.getItem(CLOSED_KEY) ?? '[]');
        return new Set(Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number') : []);
    } catch {
        return new Set();
    }
}

export default function GroupsReading({ shell, read: given, hulls, booked, onRetryHulls }: {
    shell: FleetShellApi;
    /** The page's own `fleet_groups` read when it already holds one (Setup's badge counts from it); absent: read here. */
    read?: FleetRead<FleetGroupsView>;
    /** The register's listed hulls (never a private one); null when they could not be read. */
    hulls: FleetHull[] | null;
    booked: ReadonlySet<number> | null;
    onRetryHulls?: () => void;
}) {
    const own = useFleetRead(given ? null : 'fleet_groups', landGroups);
    const read = given ?? own;
    const staff = shell.has('fleet:manage');
    const { act, busy } = useFleetAct();
    const { confirm } = useNotification();
    const [closed, setClosed] = useState<Set<number>>(readClosed);
    // Each group's hulls on the kit Pager, HULL_CAP a page (the group's own list, held whole): the page each group is on.
    const [hullPage, setHullPage] = useState<ReadonlyMap<number, number>>(() => new Map());
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [placing, setPlacing] = useState<number | null>(null);
    const dragRef = useRef<Drag | null>(null);
    const [mark, setMark] = useState<DropMark | null>(null);

    const view: FleetGroupsView | null = read.state.status === 'ok' ? read.state.data : null;
    const rows = useMemo(() => (view && view.groups.status === 'ok' ? view.groups.rows : null), [view]);
    // A new page of a group's hulls takes the focus at the top of its list, and brings it into view (PageTop, the kit
    // Pager's focusRef): one ref a group.
    const hullListRefs = useMemo(() => new Map((rows ?? []).map((g): [number, React.RefObject<HTMLHeadingElement | null>] => [g.id, { current: null }])), [rows]);
    const moves = useMemo(() => (rows ?? []).map(toMove), [rows]);
    const byId = useMemo(() => new Map((rows ?? []).map((g) => [g.id, g] as const)), [rows]);
    const kids = useMemo(() => {
        const m = new Map<number | null, FleetGroupView[]>();
        for (const s of moves) {
            const g = byId.get(s.id);
            if (!g) continue;
            const pid = g.parentId !== null && byId.has(g.parentId) ? g.parentId : null;
            m.set(pid, [...(m.get(pid) ?? []), g]);
        }
        for (const list of m.values()) list.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
        return m;
    }, [moves, byId]);
    const placedIds = useMemo(() => new Set((rows ?? []).flatMap((g) => g.hulls.map((x) => x.hull.id))), [rows]);
    const loose = useMemo(() => (hulls ?? []).filter((h) => !placedIds.has(h.id)), [hulls, placedIds]);
    // Each group's whole subtree: hulls (shown and withheld), and how many shown ones are clear now.
    const totals = useMemo(() => {
        type Total = { hulls: number; shown: number; withheld: number; clear: number | null; groups: number };
        const out = new Map<number, Total>();
        const walk = (g: FleetGroupView): Total => {
            const known = out.get(g.id);
            if (known) return known;
            let shown = g.hulls.length;
            let withheld = g.withheld;
            let c: number | null = booked === null ? null : g.hulls.filter((x) => rowState(x.hull, booked, null).clear).length;
            let n = 0;
            for (const k of kids.get(g.id) ?? []) {
                const t = walk(k);
                shown += t.shown;
                withheld += t.withheld;
                n += 1 + t.groups;
                c = c === null || t.clear === null ? null : c + t.clear;
            }
            const r = { hulls: shown + withheld, shown, withheld, clear: c, groups: n };
            out.set(g.id, r);
            return r;
        };
        for (const g of rows ?? []) walk(g);
        return out;
    }, [rows, kids, booked]);

    /** The writes in order; true only when every one landed (a refusal stops the rest and keeps the dialog open). */
    const run = async (ops: Op[] | null, done: string): Promise<boolean> => {
        if (!ops) return false;
        let ok = true;
        for (let i = 0; i < ops.length; i++) {
            const res = await act(`op-${i}`, ops[i].action, ops[i].payload, i === ops.length - 1 ? done : undefined);
            if (res === null) { ok = false; break; }
        }
        read.reload();
        return ok;
    };
    const closeIf = (ok: boolean) => { if (ok) setDialog(null); };

    const toggle = (id: number) => setClosed((s) => {
        const next = new Set(s);
        if (next.has(id)) next.delete(id); else next.add(id);
        try { window.localStorage.setItem(CLOSED_KEY, JSON.stringify([...next])); } catch { /* lasts this visit */ }
        return next;
    });

    // ── drag: the same planners the menus use ──
    const startDrag = (d: Drag, key: string) => (e: React.DragEvent) => {
        dragRef.current = d;
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', key); } catch { /* some browsers refuse custom data on drag start */ }
    };
    const endDrag = () => { dragRef.current = null; setMark(null); };
    const overGroup = (g: FleetGroupView) => (e: React.DragEvent) => {
        const d = dragRef.current;
        if (!d) return;
        e.preventDefault();
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const pos = d.kind === 'group' ? groupDropAt(e.clientY - rect.top, rect.height) : 'inside';
        if (mark?.key !== `g-${g.id}` || mark.pos !== pos) setMark({ key: `g-${g.id}`, pos });
    };
    const dropGroup = (g: FleetGroupView) => (e: React.DragEvent) => {
        const d = dragRef.current;
        e.preventDefault();
        const pos = mark?.key === `g-${g.id}` ? mark.pos : 'inside';
        endDrag();
        if (!d) return;
        if (d.kind === 'group') void run(planGroupDrop(moves, d.id, g.id, pos), 'Moved.');
        else if (d.kind === 'hull') void run(planHullToGroup(moves, d.drag, g.id), `Moved to ${g.name}.`);
        else void run(planPlace(moves, d.hullId, g.id), `Placed in ${g.name}.`);
    };
    const overHull = (groupId: number, assignmentId: number) => (e: React.DragEvent) => {
        const d = dragRef.current;
        if (!d || d.kind === 'group') return;
        e.preventDefault();
        e.stopPropagation();
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const pos: GroupDrop = rect.height > 0 && e.clientY - rect.top > rect.height / 2 ? 'after' : 'before';
        const key = `h-${groupId}-${assignmentId}`;
        if (mark?.key !== key || mark.pos !== pos) setMark({ key, pos });
    };
    const dropHull = (groupId: number, assignmentId: number) => (e: React.DragEvent) => {
        const d = dragRef.current;
        e.preventDefault();
        e.stopPropagation();
        const key = `h-${groupId}-${assignmentId}`;
        const pos = mark?.key === key && mark.pos !== 'inside' ? mark.pos : 'before';
        endDrag();
        if (!d || d.kind === 'group') return;
        if (d.kind === 'loose') void run(planPlace(moves, d.hullId, groupId), 'Placed.');
        else void run(planHullDrop(moves, d.drag, { kind: 'hull', groupId, assignmentId, position: pos }), 'Moved.');
    };

    if (read.state.status === 'loading') return <BlockSkeleton rows={6} label="Loading the groups" className="rounded-xl border border-line bg-panel p-5" />;
    if (!view || !rows) {
        return <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="groups-unavailable"><Unavailable what="the groups" onRetry={read.reload} /></div>;
    }

    const roots = kids.get(null) ?? [];
    const placedCount = rows.reduce((s, g) => s + g.hulls.length + g.withheld, 0);
    const createButton = staff ? (
        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} onClick={() => setDialog({ kind: 'create', parentId: null })} data-testid="group-create">
            Create group
        </ActionButton>
    ) : null;

    const groupMenu = (g: FleetGroupView): MenuItem[] => {
        const sibs = siblingsOf(moves, g.parentId !== null && byId.has(g.parentId) ? g.parentId : null);
        const at = sibs.findIndex((s) => s.id === g.id);
        return [
            { key: 'place', label: 'Place hulls here…', onSelect: () => setDialog({ kind: 'place', group: g }) },
            { key: 'sub', label: 'Add a group under', onSelect: () => setDialog({ kind: 'create', parentId: g.id }) },
            { key: 'edit', label: 'Edit', onSelect: () => setDialog({ kind: 'edit', group: g }) },
            ...(at > 0 ? [{ key: 'up', label: 'Move up', onSelect: () => void run(planGroupStep(moves, g.id, 'up'), `${g.name} moved up.`) }] : []),
            ...(at >= 0 && at < sibs.length - 1 ? [{ key: 'down', label: 'Move down', onSelect: () => void run(planGroupStep(moves, g.id, 'down'), `${g.name} moved down.`) }] : []),
            ...(parentChoices(moves, g.id).length > 0 || g.parentId !== null ? [{ key: 'under', label: 'Move under…', onSelect: () => setDialog({ kind: 'under', group: g }) }] : []),
            {
                key: 'delete', label: 'Delete', danger: true, onSelect: () => {
                    const children = kids.get(g.id)?.length ?? 0;
                    const own = g.hulls.length + g.withheld;
                    // "Leave {group}": a hull may sit in another group as well, so it does not always leave the structure.
                    const said = [
                        own > 0 ? `${own} ${own === 1 ? 'hull leaves' : 'hulls leave'} ${g.name}.` : null,
                        children > 0 ? `${children} ${children === 1 ? 'group moves' : 'groups move'} up a level.` : null,
                    ].filter(Boolean).join(' ');
                    void confirm({ title: `Delete ${g.name}?`, message: said || 'It holds nothing.', confirmText: 'Delete', variant: 'danger' })
                        .then((ok) => { if (ok) void run([{ action: 'fleet:delete_group', payload: { groupId: g.id } }], `${g.name} deleted.`); });
                },
            },
        ];
    };

    const hullMenu = (g: FleetGroupView, i: number, hull: FleetHull, assignmentId: number): MenuItem[] => {
        const drag: HullDrag = { groupId: g.id, assignmentId, hullId: hull.id };
        return [
            { key: 'open', label: 'Open the record', onSelect: () => shell.open(null, hull.id) },
            ...(i > 0 ? [{ key: 'up', label: 'Move up', onSelect: () => void run(planHullStep(moves, g.id, assignmentId, 'up'), `${hullTitle(hull)} moved up.`) }] : []),
            ...(i < g.hulls.length - 1 ? [{ key: 'down', label: 'Move down', onSelect: () => void run(planHullStep(moves, g.id, assignmentId, 'down'), `${hullTitle(hull)} moved down.`) }] : []),
            ...(rows.length > 1 ? [{ key: 'to', label: 'Move to group…', onSelect: () => setDialog({ kind: 'hullTo', drag, name: hullTitle(hull) }) }] : []),
            { key: 'remove', label: 'Remove from group', danger: true, onSelect: () => void run([{ action: 'fleet:unassign_ship', payload: { fleetGroupId: g.id, userShipId: hull.id } }], `${hullTitle(hull)} left ${g.name}.`) },
        ];
    };

    const renderGroup = (g: FleetGroupView, depth: number): React.ReactNode => {
        const open = !closed.has(g.id);
        const t = totals.get(g.id) ?? { hulls: 0, shown: 0, withheld: 0, clear: null, groups: 0 };
        const children = kids.get(g.id) ?? [];
        const empty = t.hulls === 0;
        const hasBody = g.hulls.length > 0 || g.withheld > 0 || children.length > 0;
        const hullPages = Math.max(1, Math.ceil(g.hulls.length / HULL_CAP));
        const hullAt = Math.min(Math.max(1, hullPage.get(g.id) ?? 1), hullPages);
        const from = (hullAt - 1) * HULL_CAP;
        const shown = g.hulls.slice(from, from + HULL_CAP);
        const headId = `cmd-group-${g.id}`;
        const hullListRef = hullListRefs.get(g.id);
        const m = mark?.key === `g-${g.id}` ? mark.pos : null;
        const commander = g.commanderId
            ? <><MemberChip userId={g.commanderId} density="inline" link="none" /> commanding</>
            : <span className="text-faint">No commander set</span>;
        const facts = [
            children.length > 0 ? `${t.groups} ${t.groups === 1 ? 'group' : 'groups'}` : null,
            t.hulls > 0 ? `${t.hulls} ${t.hulls === 1 ? 'hull' : 'hulls'}` : null,
        ].filter(Boolean).join(' · ');
        return (
            <section key={g.id} role="group" aria-labelledby={headId} data-group-id={g.id} data-depth={depth}
                className={cx(
                    'sf-enter relative rounded-xl border',
                    depth === 0 ? 'border-accent-line bg-linear-to-br from-accent-soft to-panel to-40%' : 'border-line bg-panel',
                    empty && depth > 0 && 'border-dashed bg-transparent',
                    m === 'inside' && 'outline-solid outline-2 outline-offset-2 outline-accent',
                )}>
                {m === 'before' && <span aria-hidden="true" className="absolute inset-x-3 -top-2 h-0.5 rounded-full bg-accent" />}
                {m === 'after' && <span aria-hidden="true" className="absolute inset-x-3 -bottom-2 h-0.5 rounded-full bg-accent" />}
                <header
                    className={cx('flex items-center gap-2.5 @2xl:gap-3 px-2.5 @2xl:px-4 py-2.5 @2xl:py-3', staff && 'cursor-grab active:cursor-grabbing')}
                    draggable={staff || undefined}
                    onDragStart={staff ? startDrag({ kind: 'group', id: g.id }, `group-${g.id}`) : undefined}
                    onDragEnd={staff ? endDrag : undefined}
                    onDragOver={staff ? overGroup(g) : undefined}
                    onDragLeave={staff ? () => setMark((x) => (x?.key === `g-${g.id}` ? null : x)) : undefined}
                    onDrop={staff ? dropGroup(g) : undefined}
                >
                    <span aria-hidden="true" className={cx('flex shrink-0 items-center justify-center rounded-lg', depth === 0 ? 'size-9 @2xl:size-11 bg-accent text-on-accent' : 'size-8 bg-accent-soft text-accent', empty && depth > 0 && 'bg-well text-faint')}>
                        <i className={cx('fa-solid', typeIcon(g.type), depth === 0 ? 'text-[15px]' : 'text-[12px]')} />
                    </span>
                    <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2">
                            <h3 id={headId} className={cx('min-w-0 font-bold tracking-[-0.01em] text-ink', depth === 0 ? 'text-[16px] @2xl:text-[17px] uppercase' : 'text-[15px]')}>
                                {hasBody ? (
                                    <button type="button" aria-expanded={open} aria-controls={`${headId}-body`} onClick={() => toggle(g.id)} draggable={false}
                                        className="flex max-w-full items-center gap-2 rounded-md text-left [text-transform:inherit] hover:text-accent transition-colors max-md:min-h-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                                        <span className="truncate">{g.name}</span>
                                        <i className={cx('fa-solid fa-chevron-down shrink-0 text-[9px] text-faint transition-transform duration-200', !open && '-rotate-90')} aria-hidden="true" />
                                    </button>
                                ) : <span className="block truncate">{g.name}</span>}
                            </h3>
                            <span className="hidden @md:inline-flex shrink-0"><Chip size="sm" boxed>{g.type}</Chip></span>
                        </div>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-dim">
                            {commander}
                            {facts && <><span aria-hidden="true" className="text-faint">·</span><span className="tabular-nums">{facts}</span></>}
                        </p>
                    </div>
                    {empty ? (
                        <span className="shrink-0 inline-flex items-center gap-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-warn" data-group-state="empty">
                            <i className="fa-solid fa-circle-exclamation text-[10px]" aria-hidden="true" />No hulls
                        </span>
                    ) : (
                        <ClearMeter label={g.name} clear={t.clear} shown={t.shown} withheld={t.withheld} data-group-state="clear" />
                    )}
                    {staff && <RowMenu label={`${g.name} actions`} items={groupMenu(g)} testId={`group-menu-${g.id}`} />}
                </header>
                {hasBody && (
                    <Fold open={open} id={`${headId}-body`}>
                        {hullListRef && <PageTop headRef={hullListRef} shown={hullPages > 1} level={4}>{`Hulls in ${g.name}, page ${hullAt}`}</PageTop>}
                        {(g.hulls.length > 0 || g.withheld > 0) && (
                            <ul className="border-t border-line-2" aria-label={`Hulls in ${g.name}`}>
                                {shown.map(({ hull, assignmentId }, i) => {
                                    const state = rowState(hull, booked, null);
                                    const hm = mark?.key === `h-${g.id}-${assignmentId}` ? mark.pos : null;
                                    return (
                                        <HullLine key={assignmentId} hull={hull} state={state} index={i} mark={hm} staff={staff}
                                            onOpen={() => shell.open(null, hull.id)}
                                            menu={staff ? <RowMenu label={`${hullTitle(hull)} actions`} items={hullMenu(g, from + i, hull, assignmentId)} testId={`hull-menu-${hull.id}`} /> : null}
                                            onDragStart={staff ? startDrag({ kind: 'hull', drag: { groupId: g.id, assignmentId, hullId: hull.id } }, `hull-${assignmentId}`) : undefined}
                                            onDragEnd={staff ? endDrag : undefined}
                                            onDragOver={staff ? overHull(g.id, assignmentId) : undefined}
                                            onDrop={staff ? dropHull(g.id, assignmentId) : undefined}
                                        />
                                    );
                                })}
                                {hullPages > 1 && (
                                    <li data-group-pager={g.id}>
                                        <Pager docked page={hullAt} pages={hullPages} total={g.hulls.length} noun="hulls" nounOne="hull" label={`${g.name} hull pages`} focusRef={hullListRef}
                                            onPage={(p) => setHullPage((s) => new Map(s).set(g.id, p))} />
                                    </li>
                                )}
                                {g.withheld > 0 && (
                                    <li className="border-t border-line-2" data-withheld={g.withheld}>
                                        <WithheldRow variant="quiet" density="compact" info={{ reason: `${g.withheld} ${g.withheld === 1 ? 'hull' : 'hulls'} kept private · counted in the ${t.hulls}` }} />
                                    </li>
                                )}
                            </ul>
                        )}
                        {children.length > 0 && (
                            // Nesting is a rail line, kept narrow in a narrow container so a sub-group's rows keep their width.
                            <div className="ml-1 @2xl:ml-[30px] mr-1.5 @2xl:mr-3 mb-2.5 @2xl:mb-3 mt-1 pl-2 @2xl:pl-4 border-l border-line-2 flex flex-col gap-2.5 @2xl:gap-3 pt-2">
                                {children.map((k) => renderGroup(k, depth + 1))}
                            </div>
                        )}
                    </Fold>
                )}
            </section>
        );
    };

    const depthOf = (id: number): number => { let d = 0; let p = byId.get(id)?.parentId ?? null; while (p !== null && d < 50) { d++; p = byId.get(p)?.parentId ?? null; } return d; };
    const ordered: Array<{ id: number; name: string; depth: number }> = [];
    const flatten = (pid: number | null) => { for (const g of kids.get(pid) ?? []) { ordered.push({ id: g.id, name: g.name, depth: depthOf(g.id) }); flatten(g.id); } };
    flatten(null);

    return (
        <div className="@container" data-testid="groups-reading">
            <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Chain of command</MonoLabel>
                <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-faint tabular-nums">
                    {rows.length} {rows.length === 1 ? 'group' : 'groups'} · {placedCount} {placedCount === 1 ? 'hull' : 'hulls'} placed
                </span>
                <span className="ml-auto">{rows.length > 0 && createButton}</span>
            </div>
            <div className="grid gap-5 @5xl:grid-cols-[minmax(0,1fr)_320px] @5xl:items-start">
                <div className="flex flex-col gap-3 min-w-0" data-testid="groups-tree">
                    {roots.length === 0 ? (
                        <div className="sf-enter rounded-xl border border-dashed border-line-strong bg-panel px-6 py-10" data-testid="groups-empty">
                            <p className="flex items-center gap-2.5 text-[15px] font-semibold text-ink"><i className="fa-solid fa-sitemap text-[13px] text-accent" aria-hidden="true" />No groups yet.</p>
                            {createButton && <div className="mt-4">{createButton}</div>}
                        </div>
                    ) : roots.map((g) => renderGroup(g, 0))}
                </div>
                <Loose
                    count={view.unplaced.status === 'ok' ? view.unplaced.count : null}
                    hulls={hulls === null ? null : loose}
                    staff={staff && rows.length > 0}
                    booked={booked}
                    onRetry={onRetryHulls}
                    onOpen={(id) => shell.open(null, id)}
                    onPlace={(h) => setDialog({ kind: 'placeLoose', hull: h })}
                    onPlaceAll={() => setDialog({ kind: 'placeAll' })}
                    onDragStart={(h) => startDrag({ kind: 'loose', hullId: h.id }, `loose-${h.id}`)}
                    onDragEnd={endDrag}
                />
            </div>

            {dialog?.kind === 'create' || dialog?.kind === 'edit' ? (
                <GroupFormDialog
                    group={dialog.kind === 'edit' ? dialog.group : null}
                    parentId={dialog.kind === 'create' ? dialog.parentId : null}
                    groups={rows}
                    busy={busy !== null}
                    onClose={() => setDialog(null)}
                    onSave={(v: GroupFormValue) => {
                        const payload = { name: v.name, type: v.type, parentId: v.parentId, commanderId: v.commanderId, description: v.description || null };
                        const op: Op = dialog.kind === 'edit'
                            ? { action: 'fleet:update_group', payload: { groupId: dialog.group.id, updates: payload } }
                            : { action: 'fleet:create_group', payload: { groupData: { ...payload, sortOrder: endOrder(moves, v.parentId) } } };
                        void run([op], dialog.kind === 'edit' ? 'Saved.' : `${v.name} created.`).then(closeIf);
                    }}
                />
            ) : null}
            {dialog?.kind === 'under' && (
                <PickGroupDialog
                    title={`Move ${dialog.group.name} under`}
                    top={dialog.group.parentId !== null}
                    choices={ordered.filter((o) => parentChoices(moves, dialog.group.id).some((c) => c.id === o.id))}
                    busy={busy !== null}
                    onClose={() => setDialog(null)}
                    onPick={(pid) => { void run(planGroupUnder(moves, dialog.group.id, pid), 'Moved.').then(closeIf); }}
                />
            )}
            {dialog?.kind === 'hullTo' && (
                <PickGroupDialog
                    title={`Move ${dialog.name} to`}
                    choices={ordered.filter((o) => o.id !== dialog.drag.groupId && !(byId.get(o.id)?.hulls.some((x) => x.hull.id === dialog.drag.hullId)))}
                    busy={busy !== null}
                    onClose={() => setDialog(null)}
                    onPick={(gid) => { if (gid !== null) void run(planHullToGroup(moves, dialog.drag, gid), 'Moved.').then(closeIf); }}
                />
            )}
            {dialog?.kind === 'placeLoose' && (
                <PickGroupDialog
                    title={`Place ${hullTitle(dialog.hull)} in`}
                    choices={ordered}
                    busy={busy !== null}
                    submitLabel="Place"
                    onClose={() => setDialog(null)}
                    onPick={(gid) => { if (gid !== null) void run(planPlace(moves, dialog.hull.id, gid), 'Placed.').then(closeIf); }}
                />
            )}
            {dialog?.kind === 'placeAll' && (
                <PickGroupDialog
                    title="Place hulls in"
                    choices={ordered}
                    busy={false}
                    submitLabel="Next"
                    onClose={() => setDialog(null)}
                    onPick={(gid) => { const g = gid === null ? null : byId.get(gid); if (g) setDialog({ kind: 'place', group: g, looseOnly: true }); }}
                />
            )}
            {dialog?.kind === 'place' && (
                <PlaceHullsDialog
                    group={dialog.group}
                    hulls={hulls === null ? null : dialog.looseOnly ? loose : hulls}
                    placedIds={new Set((byId.get(dialog.group.id)?.hulls ?? []).map((x) => x.hull.id))}
                    busy={placing}
                    onRetry={onRetryHulls}
                    onClose={() => setDialog(null)}
                    onPlace={(hullId) => { setPlacing(hullId); void run(planPlace(moves, hullId, dialog.group.id), 'Placed.').then(() => setPlacing(null)); }}
                />
            )}
        </div>
    );
}

// ── parts ────────────────────────────────────────────────────────────────────────────────────────────────

interface MenuItem { key: string; label: string; onSelect: () => void; danger?: boolean }

function RowMenu({ label, items, testId }: { label: string; items: MenuItem[]; testId?: string }) {
    const [open, setOpen] = useState(false);
    return (
        <Popover
            role="menu"
            label={label}
            placement="bottom-end"
            open={open}
            onOpenChange={setOpen}
            trigger={(p) => (
                <button type="button" {...p} aria-label={label} data-testid={testId}
                    className="shrink-0 inline-flex size-8 max-md:size-11 items-center justify-center rounded-md text-faint transition-colors hover:bg-ghost hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                    <i className="fa-solid fa-ellipsis text-[13px]" aria-hidden="true" />
                </button>
            )}
        >
            {items.map((it) => (
                <button key={it.key} type="button" role="menuitem" onClick={() => { setOpen(false); it.onSelect(); }}
                    className={cx('w-full rounded-md px-2.5 min-h-10 max-md:min-h-11 text-left text-[13px] hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line', it.danger ? 'text-risk' : 'text-ink')}>
                    {it.label}
                </button>
            ))}
        </Popover>
    );
}

/** The tile carries the chip's own status hue (hullTone), so tile, chip and every place line agree; clear stays quiet. */
const tileTone = (state: RowState): ScaleTileTone => {
    const t = hullTone(state.chip);
    return t === 'ok' ? 'neutral' : t;
};

function HullLine({ hull, state, index, mark, staff, menu, onOpen, onDragStart, onDragEnd, onDragOver, onDrop }: {
    hull: FleetHull; state: RowState; index: number; mark: GroupDrop | null; staff: boolean; menu: React.ReactNode; onOpen: () => void;
    onDragStart?: (e: React.DragEvent) => void; onDragEnd?: () => void; onDragOver?: (e: React.DragEvent) => void; onDrop?: (e: React.DragEvent) => void;
}) {
    const step = hull.size ? HULL_SIZES.indexOf(hull.size) : null;
    const title = rowTitle(hull);
    // The size is said in words here as well as drawn: the tile is never the only place it is said.
    const sub = [title.model, title.owner, hull.size ? SIZE_WORDS[hull.size] : null, rowSub(hull)].filter(Boolean).join(' · ');
    return (
        <li className={cx('sf-enter relative flex items-center gap-2 pr-1.5 @2xl:pr-3 border-t border-line-2 first:border-t-0', staff && 'cursor-grab active:cursor-grabbing')}
            style={{ '--sf-stagger': `${Math.min(index, 10) * 20}ms` } as React.CSSProperties}
            data-hull-line={hull.id} draggable={staff || undefined} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragOver={onDragOver} onDrop={onDrop}>
            {mark === 'before' && <span aria-hidden="true" className="absolute inset-x-3 -top-px h-0.5 rounded-full bg-accent" />}
            {mark === 'after' && <span aria-hidden="true" className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-accent" />}
            <button type="button" onClick={onOpen} draggable={false}
                className="group/hl flex min-w-0 flex-1 items-center gap-2.5 @2xl:gap-3 pl-2.5 @2xl:pl-4 py-2 min-h-[52px] text-left rounded-md transition-[background-color,transform] duration-150 hover:bg-panel-2 active:scale-[0.997] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line">
                <span className="flex w-11 shrink-0 justify-center">
                    <ScaleTile step={step !== null && step >= 0 ? step : null} label={hull.size ? SIZE_WORDS[hull.size] : 'Size not known'} tone={tileTone(state)} />
                </span>
                <span className="min-w-0">
                    <span className="block truncate text-[13.5px] font-bold uppercase tracking-[0.02em] text-ink group-hover/hl:text-accent transition-colors">{title.name}</span>
                    <span className="block truncate text-[11.5px] text-dim">{sub}</span>
                </span>
            </button>
            <StatusChip word={state.chip} size="sm" />
            {menu}
        </li>
    );
}

function Loose({ count, hulls, staff, booked, onRetry, onOpen, onPlace, onPlaceAll, onDragStart, onDragEnd }: {
    count: number | null;
    hulls: FleetHull[] | null;
    staff: boolean;
    booked: ReadonlySet<number> | null;
    onRetry?: () => void;
    onOpen: (id: number) => void;
    onPlace: (h: FleetHull) => void;
    onPlaceAll: () => void;
    onDragStart: (h: FleetHull) => (e: React.DragEvent) => void;
    onDragEnd: () => void;
}) {
    // A new page takes the focus at the top of the list, and brings it into view (PageTop, the kit Pager's focusRef).
    const topRef = useRef<HTMLHeadingElement>(null);
    // The head counts the rows listed under it, so the two always agree; the server's count stands in only while
    // the hulls are unread.
    const n = hulls !== null ? hulls.length : count;
    const list = hulls ?? [];
    // LOOSE_PAGE a page on the kit Pager: the rail stays short, every hull is a page away.
    const paged = usePagedRows(list, LOOSE_PAGE);
    const shown = paged.rows;
    return (
        <aside className="@5xl:sticky @5xl:top-4 rounded-xl border border-line bg-panel" aria-labelledby="loose-head" data-testid="groups-loose">
            <div className="flex items-center gap-3 px-4 py-3 border-b border-line-2">
                <i className="fa-solid fa-folder-open text-[13px] text-mute" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                    <h3 id="loose-head" className="text-[14px] font-semibold text-ink">
                        Not in a group{n !== null && <span className="text-mute font-normal"> · {n} {n === 1 ? 'hull' : 'hulls'}</span>}
                    </h3>
                    {n === null && <Unavailable what="the count" className="mt-1" />}
                </div>
                {staff && list.length > 0 && (
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11 shrink-0" onClick={onPlaceAll} data-testid="loose-place-all">Place them</ActionButton>
                )}
            </div>
            {hulls !== null && <PageTop headRef={topRef} shown={paged.pages > 1} level={4}>{`Hulls not in a group, page ${paged.page}`}</PageTop>}
            {hulls === null ? (
                n === 0 ? null : <div className="px-4 py-3" data-testid="loose-unavailable"><Unavailable what="the hulls" onRetry={onRetry} /></div>
            ) : list.length === 0 ? (
                (n === 0 ? <p className="px-4 py-3 text-[12.5px] text-mute">Every shared hull is in a group.</p> : null)
            ) : (
                <ul aria-label="Hulls not in a group">
                    {shown.map((h) => {
                        const t = rowTitle(h);
                        return (
                            // Place in… shows on the row's hover or focus, always on a screen that cannot hover (sf-reveal).
                            <li key={h.id} className={cx('sf-reveal-row flex items-center gap-2 pr-2 border-t border-line-2 first:border-t-0', staff && 'cursor-grab active:cursor-grabbing')}
                                draggable={staff || undefined} onDragStart={staff ? onDragStart(h) : undefined} onDragEnd={staff ? onDragEnd : undefined} data-loose-hull={h.id}>
                                <button type="button" onClick={() => onOpen(h.id)} draggable={false}
                                    className="min-w-0 flex-1 px-4 py-2 min-h-12 text-left transition-colors hover:bg-panel-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line">
                                    <span className="block truncate text-[13px] font-semibold text-ink">{t.name}</span>
                                    <span className="block truncate text-[11.5px] text-dim">{[t.model, t.owner, rowState(h, booked, null).chip].filter(Boolean).join(' · ')}</span>
                                </button>
                                {staff && (
                                    <ActionButton variant="ghost" size="sm" className="sf-reveal max-md:min-h-11" onClick={() => onPlace(h)} aria-label={`Place ${hullTitle(h)} in a group`} data-testid={`place-${h.id}`}>
                                        Place in…
                                    </ActionButton>
                                )}
                            </li>
                        );
                    })}
                    {paged.pages > 1 && (
                        <li data-loose-pager="">
                            <Pager docked page={paged.page} pages={paged.pages} total={paged.total} noun="hulls" nounOne="hull" label="Pages of hulls not in a group" focusRef={topRef} onPage={paged.setPage} />
                        </li>
                    )}
                </ul>
            )}
        </aside>
    );
}
