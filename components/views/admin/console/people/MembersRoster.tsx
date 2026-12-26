import React, { useCallback, useMemo, useRef, useState } from 'react';
import type { User } from '../../../../../types';
import { useAuth, useFormatDate } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useBulkSelection } from '../../../../../hooks/useBulkSelection';
import { isWireLive, wireShiftState } from '../../../../../lib/duty';
import { DEPARTED_RETURN_LINE } from '../../../../../lib/departureWords';
import { toChipData, positionNamesOf } from '../../../../../lib/memberChip';
import { formatUserTime } from '../../../../../lib/time';
import {
    ActionButton, Banner, Chip, FilterBar, LEASE_TICK_MS, MemberChip, MonoLabel, Pager, Panel, RowTable, Segmented, StatusChip,
    usePagedRows, usePageSize, type BarFacet, type Column,
} from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import BulkAssignUnitModal from '../../../../modals/BulkAssignUnitModal';
import BulkAssignRankModal from '../../../../modals/BulkAssignRankModal';
import BulkAssignPositionModal from '../../../../modals/BulkAssignPositionModal';
import BulkGrantCertificationModal from '../../../../modals/BulkGrantCertificationModal';
import BulkGrantCommendationModal from '../../../../modals/BulkGrantCommendationModal';
import BulkDemoteToClientModal from '../../../../modals/BulkDemoteToClientModal';
import BulkSetClearanceModal from '../../../../modals/BulkSetClearanceModal';
import BulkSetRoleModal from '../../../../modals/BulkSetRoleModal';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useNow } from '../shell/useNow';
import { grouped, membersWord } from '../shell/consoleNav';
import {
    NO_ROSTER_FILTER, matchesRoster, plural, rosterFiltered, rosterFlat, rosterGroups, splitPeople, unitTreeOrder,
    type RosterFilter, type RosterGroup,
} from './peopleModel';
import type { RosterGrouping, RosterScope, RosterState } from './rosterState';
import SelectMatching from './SelectMatching';

/**
 * People › Members — the roster. One component for the console page and HR's Manage Members (HR mounts it
 * under its own tab).
 *
 * As drawn: a strip that names the roster's own faults ("{n} members have no unit · Show them") beside the capacity fact, a sticky selection with a bulk bar that keeps
 * Demote to client apart, and 56 px rows under unit headers with Unassigned last. On the one filter bar and pager: the search first, Unit, Rank and Permission set as
 * round menus (each choice counted with the other filters applied), On duty now as the quick row, By unit / By name as the bar's view control, and the kit Pager at the
 * foot (25 a page by default); a unit's head repeats at the top of a page that starts inside it ("continued"). Canon over the drawing; a member on a permission-light set
 * stays here.
 *
 * Every control renders only under its own permission (hide, never grey): the bulk actions each on the permission
 * their RPC sits on, the checkboxes only when at least one action is the viewer's.
 */

type BulkKey = 'unit' | 'rank' | 'position' | 'cert' | 'commendation' | 'clearance' | 'set' | 'demote';

interface BulkAction { key: BulkKey; label: string; icon: string; permission: string }

/**
 * The five additive actions and Set clearance (owner concern 5: the record's grant for many, on its own permission), then,
 * apart, the two that change a member's permission set: Change permission set and Demote (1d "DEMOTE SITS APART").
 */
const ADDITIVE: readonly BulkAction[] = [
    { key: 'unit', label: 'Assign unit', icon: 'fa-people-group', permission: 'admin:user:update' },
    { key: 'rank', label: 'Assign rank', icon: 'fa-medal', permission: 'admin:user:update' },
    { key: 'position', label: 'Assign position', icon: 'fa-id-badge', permission: 'admin:user:update' },
    { key: 'cert', label: 'Grant certification', icon: 'fa-certificate', permission: 'admin:award:certification' },
    { key: 'commendation', label: 'Grant commendation', icon: 'fa-award', permission: 'admin:award:commendation' },
    { key: 'clearance', label: 'Set clearance', icon: 'fa-user-shield', permission: 'admin:user:manage_clearance' },
];
const DEMOTE: BulkAction = { key: 'demote', label: 'Demote to client', icon: 'fa-arrow-down', permission: 'admin:user:update_role' };
/** Another member set for every one selected, apart with Demote (both change what a member may do). */
const CHANGE_SET: BulkAction = { key: 'set', label: 'Change permission set', icon: 'fa-key', permission: 'admin:user:update_role' };

/** A row of the page: a unit's head (`continued` when the page starts inside it) or a member. */
type Item = { kind: 'group'; group: RosterGroup; continued: boolean } | { kind: 'member'; user: User };

const CHECK = 'size-4 accent-accent cursor-pointer';

interface MembersRosterProps {
    state: RosterState;
    onOpen: (member: User) => void;
    /** The capacity fact's door to Platform › Member capacity, given only when the viewer can open it. */
    onOpenCapacity?: () => void;
    /** Manage › People's people filter (rosterState.ts RosterScope); absent on the console's own page. */
    scope?: RosterScope;
}

export default function MembersRoster({ state, onOpen, onOpenCapacity, scope }: MembersRosterProps) {
    const { currentUser, hasPermission } = useAuth();
    const fmt = useFormatDate();
    const { orgMeta } = useData();
    const {
        allUsers, units, ranks, roles, clientRoleId, rosterState, usersMeta, dutyMode, shiftFor, dutyUnknown, shiftsWithheld, refreshRoster,
    } = useMembers();
    const now = useNow(LEASE_TICK_MS);
    const { filter, setFilter } = state;
    const [pageSize, setPageSize] = usePageSize('console.members');
    const headRef = useRef<HTMLHeadingElement>(null);

    const split = useMemo(() => splitPeople(allUsers, clientRoleId), [allUsers, clientRoleId]);
    const keepScope = scope?.keep;
    const everyMember = useMemo(() => split?.members ?? [], [split]);
    const members = useMemo(() => (keepScope ? everyMember.filter(keepScope) : everyMember), [everyMember, keepScope]);
    const full = !scope || scope.full;
    // A departed member is neither a member nor a client; they are listed under the roster, marked, and the search
    // narrows them as it narrows the roster.
    const departed = useMemo(() => (!full ? [] : split?.departed ?? []).filter((u) => matchesRoster(u, { ...NO_ROSTER_FILTER, search: filter.search }, () => false)), [split, filter.search, full]);

    // An org that runs no duty shows no duty at all; a board this viewer is not sent, or one that could not be read,
    // is not a reading — no column, no "on duty" count, no filter (never "0 on duty" for "we can't tell").
    const dutyShown = dutyMode !== 'off' && !dutyUnknown && !shiftsWithheld;
    const onDuty = useCallback((id: number) => dutyShown && isWireLive(shiftFor(id), now), [dutyShown, shiftFor, now]);

    // Under a people scope the roster is a narrowed list: no empty units drawn (rosterGroups' no-filter rule).
    const filtered = rosterFiltered(filter) || !full;
    const keep = useCallback((u: User) => matchesRoster(u, filter, onDuty), [filter, onDuty]);
    // A unit's head counts the unit's whole ("3 of 28 members"): the groups are cut from every member, the people scope
    // narrowing only the rows shown, never the unit's size.
    const keepShown = useCallback((u: User) => (!keepScope || keepScope(u)) && keep(u), [keepScope, keep]);
    const groups = useMemo(() => rosterGroups(everyMember, units, keepShown, filtered), [everyMember, units, keepShown, filtered]);
    const flat = useMemo(() => (state.grouping === 'name' ? rosterFlat(members, keep) : []), [state.grouping, members, keep]);
    // The rows in the order shown (By unit: each unit's in turn, Unassigned last), and each member's unit head.
    const ordered = useMemo(() => (state.grouping === 'name' ? flat : groups.flatMap((g) => g.shown)), [state.grouping, flat, groups]);
    const groupOf = useMemo(() => {
        const m = new Map<number, RosterGroup>();
        for (const g of groups) for (const u of g.shown) m.set(u.id, g);
        return m;
    }, [groups]);
    const shownCount = ordered.length;
    const noUnit = useMemo(() => members.filter((m) => !m.unit).length, [members]);
    const pageKey = [state.grouping, filter.unit, filter.rank, filter.set, filter.onDuty, filter.search.trim()].join('|');
    // The member sets: never the Client set, whose holders are not on the roster.
    const memberSets = useMemo(
        () => (typeof clientRoleId === 'number' ? roles.filter((r) => r.id !== clientRoleId) : []).sort((a, b) => a.name.localeCompare(b.name)),
        [roles, clientRoleId],
    );
    const paged = usePagedRows(ordered, pageSize, pageKey);

    const bulk = useMemo(() => ADDITIVE.filter((a) => hasPermission(a.permission)), [hasPermission]);
    const canDemote = hasPermission(DEMOTE.permission);
    const selecting = bulk.length > 0 || canDemote;
    const selection = useBulkSelection<number>();
    const selectable = useCallback((u: User) => selecting && u.id !== currentUser?.id, [selecting, currentUser?.id]);
    const [open, setOpen] = useState<BulkKey | null>(null);

    // This page's rows. By unit, a unit's head before its first row on the page; "continued" when the page starts inside it.
    // An empty unit (no members at all) keeps its head where it falls, so "no members" is still said (1d).
    // Units with nobody in them (drawn only with no filter on, rosterGroups' rule) sit where the tree puts them: each
    // before the next unit that has rows, the ones after the last such unit on the last page.
    const emptiesBefore = useMemo(() => {
        const before = new Map<string, RosterGroup[]>();
        let waiting: RosterGroup[] = [];
        for (const g of groups) {
            if (g.shown.length === 0) waiting.push(g);
            else { before.set(g.key, waiting); waiting = []; }
        }
        return { before, after: waiting };
    }, [groups]);
    const items = useMemo<Item[]>(() => {
        if (state.grouping === 'name') return paged.rows.map((user) => ({ kind: 'member', user }));
        const out: Item[] = [];
        paged.rows.forEach((user, i) => {
            const g = groupOf.get(user.id);
            const prev = i > 0 ? paged.rows[i - 1] : paged.from > 1 ? ordered[paged.from - 2] : undefined;
            const continued = prev !== undefined && groupOf.get(prev.id)?.key === g?.key;
            if (g && !continued) {
                for (const e of emptiesBefore.before.get(g.key) ?? []) out.push({ kind: 'group', group: e, continued: false });
                out.push({ kind: 'group', group: g, continued: false });
            } else if (g && i === 0) out.push({ kind: 'group', group: g, continued: true });
            out.push({ kind: 'member', user });
        });
        if (paged.page === paged.pages) for (const e of emptiesBefore.after) out.push({ kind: 'group', group: e, continued: false });
        return out;
    }, [state.grouping, paged.rows, paged.from, paged.page, paged.pages, groupOf, ordered, emptiesBefore]);

    // Each facet's choices counted with every OTHER filter applied (what choosing it would leave), in ONE pass over the
    // roster per filter or duty tick: never a pass per choice (the roster re-renders on the lease clock).
    const facetCounts = useMemo(() => {
        const unit = new Map<number | 'none', number>();
        const rank = new Map<number, number>();
        const set = new Map<number, number>();
        let anyUnit = 0;
        let anyRank = 0;
        let anySet = 0;
        let everyone = 0;
        let onDutyNow = 0;
        for (const u of members) {
            if (matchesRoster(u, { ...filter, unit: 'all' }, onDuty)) {
                anyUnit += 1;
                const k = u.unit ? u.unit.id : 'none';
                unit.set(k, (unit.get(k) ?? 0) + 1);
            }
            if (matchesRoster(u, { ...filter, rank: 'all' }, onDuty)) {
                anyRank += 1;
                if (u.rank) rank.set(u.rank.id, (rank.get(u.rank.id) ?? 0) + 1);
            }
            if (matchesRoster(u, { ...filter, set: 'all' }, onDuty)) {
                anySet += 1;
                set.set(u.roleId, (set.get(u.roleId) ?? 0) + 1);
            }
            if (matchesRoster(u, { ...filter, onDuty: false }, onDuty)) {
                everyone += 1;
                if (onDuty(u.id)) onDutyNow += 1;
            }
        }
        return { unit, rank, set, anyUnit, anyRank, anySet, everyone, onDutyNow };
    }, [members, filter, onDuty]);

    const visibleIds = useMemo(() => items.flatMap((i) => (i.kind === 'member' && selectable(i.user) ? [i.user.id] : [])), [items, selectable]);
    const allVisible = visibleIds.length > 0 && visibleIds.every((id) => selection.isSelected(id));
    // Every member a box can tick that the filters leave, on every page, in the order shown.
    const matchIds = useMemo(() => ordered.flatMap((u) => (selectable(u) ? [u.id] : [])), [ordered, selectable]);
    const selectedUsers = useMemo(() => members.filter((m) => selection.isSelected(m.id) && m.id !== currentUser?.id), [members, selection, currentUser?.id]);

    const closeBulk = () => {
        setOpen(null);
        selection.clear();
    };
    // Select unit checks the unit's members on THIS page: the ones on screen to be seen and unchecked (1d).
    const pageIds = new Set(paged.rows.map((u) => u.id));
    const selectableHereOf = (g: RosterGroup) => g.shown.filter((u) => pageIds.has(u.id) && selectable(u));
    const selectGroup = (g: RosterGroup) => selection.setMany([...new Set([...selection.selected, ...selectableHereOf(g).map((u) => u.id)])]);
    // "Assign all to a unit" means all of them, on every page: the banner's every member with no unit, the Unassigned
    // head's every one the filters leave (its count says how many). Never only the page on screen.
    const canAssignUnit = bulk.some((a) => a.key === 'unit');
    const noUnitSelectable = useMemo(() => members.filter((m) => !m.unit && selectable(m)), [members, selectable]);
    const assignAll = (people: readonly User[]) => { selection.setMany(people.map((u) => u.id)); setOpen('unit'); };

    if (split === null || rosterState === 'missing') {
        // A roster that could not be read — or one whose Client role cannot be placed, so nobody can be told from
        // a client — is never drawn as an empty org.
        return <ConsoleUnavailable onRetry={refreshRoster} />;
    }
    if (rosterState === 'pending') return <ConsoleSkeleton rows={8} />;

    const memberCount = orgMeta?.memberCount;
    const limit = orgMeta?.memberLimit;
    const capPct = typeof memberCount === 'number' && typeof limit === 'number' && limit > 0 ? Math.min(100, Math.round((memberCount / limit) * 100)) : null;

    const shiftCell = (u: User) => {
        if (!dutyShown) return null;
        const shift = shiftFor(u.id);
        // No shift renders nothing: off duty is the absence of a lease, not a word.
        if (!shift) return null;
        const word = wireShiftState(shift, now);
        const at = word === 'lapsed' ? (shift.endedAt ?? shift.endsAt) : shift.endsAt;
        return (
            <span className="inline-flex flex-col gap-0.5 min-w-0" data-testid="member-shift">
                <StatusChip word={word === 'lapsed' ? 'Lapsed' : word === 'tasked' ? 'Tasked' : 'Available'} dot size="sm" />
                <MonoLabel size="xs" tone="mute" className="tabular-nums truncate">{`${word === 'lapsed' ? 'ended' : 'ends'} ${formatUserTime(at, fmt.prefs)}`}</MonoLabel>
            </span>
        );
    };

    // Every position the member holds, one line.
    const positionCell = (u: User) => (positionNamesOf(u).length > 0
        ? <span className="truncate text-ink-2">{positionNamesOf(u).join(', ')}</span>
        : (
            // An empty position is a marker, not a blank (1d "POSITION IS A COLUMN NOW").
            <span className="inline-flex items-center gap-2 text-dim">
                <span aria-hidden="true">·</span>
                <Chip size="sm" tone="warn">No position</Chip>
            </span>
        ));

    const columns: Column<Item>[] = [
        ...(selecting ? [{
            key: 'select',
            header: (
                <input
                    type="checkbox"
                    className={CHECK}
                    aria-label="Select every member shown"
                    checked={allVisible}
                    disabled={visibleIds.length === 0}
                    // Unticked, it takes this page's rows out: the other pages keep theirs.
                    onChange={() => (allVisible ? selection.removeMany(visibleIds) : selection.addMany(visibleIds))}
                />
            ),
            width: '20px',
            render: (i: Item) => (i.kind === 'member' && selectable(i.user) ? (
                <input type="checkbox" className={CHECK} aria-label={`Select ${i.user.name}`} checked={selection.isSelected(i.user.id)} onChange={() => selection.toggle(i.user.id)} />
            ) : null),
        } satisfies Column<Item>] : []),
        {
            key: 'member',
            header: 'Member',
            width: 'minmax(0,2.4fr)',
            phone: true,
            render: (i) => (i.kind === 'member' ? (
                // The row opens the member's panel: the chip carries no link and no peek; the handle is its second line.
                <MemberChip
                    userId={i.user.id}
                    person={toChipData(i.user)}
                    density="row"
                    link="none"
                    peek={false}
                    shift={dutyShown ? shiftFor(i.user.id) : null}
                    now={now}
                    meta={i.user.rsiHandle || null}
                />
            ) : null),
        },
        {
            key: 'rank',
            header: 'Rank',
            width: 'minmax(0,1fr)',
            phone: true,
            render: (i) => (i.kind === 'member' ? (
                <span className="flex items-center gap-1.5 min-w-0 text-ink-2">
                    <span className="truncate">{i.user.rank?.name ?? <span className="text-dim">No rank</span>}</span>
                    {/* The phone's second line carries the position too (the row is two lines there). */}
                    <span className="sm:hidden truncate text-dim">{` · ${positionNamesOf(i.user).join(', ') || 'No position'}`}</span>
                </span>
            ) : null),
        },
        { key: 'position', header: 'Position', width: 'minmax(0,1.25fr)', render: (i) => (i.kind === 'member' ? positionCell(i.user) : null) },
        ...(dutyShown ? [{ key: 'duty', header: 'Duty', width: '150px', render: (i: Item) => (i.kind === 'member' ? shiftCell(i.user) : null) } satisfies Column<Item>] : []),
        { key: 'open', header: <span className="sr-only">Open</span>, width: '16px', render: (i) => (i.kind === 'member' ? <i className="fa-solid fa-chevron-right text-[11px] text-dim" aria-hidden="true" /> : null) },
    ];

    const groupRow = (i: Item) => {
        if (i.kind !== 'group') return null;
        const g = i.group;
        const unassigned = g.unit === null;
        const onDutyHere = dutyShown ? g.shown.filter((u) => onDuty(u.id)).length : null;
        const count = g.total === 0 ? 'no members' : filtered ? `${grouped(g.shown.length)} of ${membersWord(g.total)}` : membersWord(g.total);
        const selectableHere = selectableHereOf(g);
        const assignable = unassigned && canAssignUnit ? g.shown.filter(selectable) : [];
        return (
            <div className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 px-[18px] py-[7px] min-h-9', unassigned && 'bg-warn/6')} data-testid="roster-unit-header" data-continued={i.continued || undefined}>
                <h3 className="inline-flex items-center gap-2.5 min-w-0" style={{ paddingLeft: `${Math.min(g.depth, 3) * 14}px` }}>
                    <i className={cx('fa-solid fa-people-group text-[10px]', unassigned ? 'text-warn' : 'text-accent')} aria-hidden="true" />
                    <MonoLabel size="sm" weight="bold" tone={unassigned ? 'warn' : 'accent'} className="tracking-[0.14em] truncate">{unassigned ? 'Unassigned personnel' : g.unit?.name}</MonoLabel>
                </h3>
                {/* 1d writes the counts in quiet lower-case mono beside the unit's capitals. */}
                <span className="font-mono text-[11px] text-faint tabular-nums">
                    {onDutyHere !== null && !unassigned && g.total > 0 ? `${count} · ${grouped(onDutyHere)} on duty` : count}
                    {i.continued && ' · continued'}
                </span>
                <span className="ml-auto flex items-center gap-3">
                    {assignable.length > 0 && (
                        <ActionButton variant="link" size="sm" className="text-warn max-md:min-h-11" onClick={() => assignAll(assignable)}>
                            Assign all to a unit
                        </ActionButton>
                    )}
                    {/* 1d: the members it checks are on screen to be seen and unchecked (this page's), and, like the boxes,
                        from 640 px (on a phone each act is on the member's record). */}
                    {!unassigned && selecting && selectableHere.length > 0 && (
                        <ActionButton variant="link" size="sm" className="max-sm:hidden max-md:min-h-11" onClick={() => selectGroup(g)}>Select unit</ActionButton>
                    )}
                </span>
            </div>
        );
    };

    const setUnit = (unit: RosterFilter['unit']) => setFilter((f) => ({ ...f, unit }));
    const unitFacet: BarFacet = {
        key: 'unit',
        name: 'Unit',
        icon: 'fa-sitemap',
        value: filter.unit === 'all' ? null : filter.unit,
        anyCount: facetCounts.anyUnit,
        options: [
            { value: 'none', label: 'No unit', count: facetCounts.unit.get('none') ?? 0 },
            ...unitTreeOrder(units).map(({ unit, depth }) => ({
                value: unit.id,
                label: `${depth > 0 ? `${'› '.repeat(Math.min(depth, 3))}` : ''}${unit.name}`,
                count: facetCounts.unit.get(unit.id) ?? 0,
            })),
        ],
        onChange: (v) => setUnit(v === null ? 'all' : v === 'none' ? 'none' : Number(v)),
    };
    const rankFacet: BarFacet = {
        key: 'rank',
        name: 'Rank',
        icon: 'fa-award',
        value: filter.rank === 'all' ? null : filter.rank,
        anyCount: facetCounts.anyRank,
        options: [...ranks].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
            .map((r) => ({ value: r.id, label: r.name, count: facetCounts.rank.get(r.id) ?? 0 })),
        onChange: (v) => setFilter((f) => ({ ...f, rank: v === null ? 'all' : Number(v) })),
    };
    const setFacet: BarFacet = {
        key: 'set',
        name: 'Permission set',
        icon: 'fa-key',
        value: filter.set === 'all' ? null : filter.set,
        anyCount: facetCounts.anySet,
        options: memberSets.map((r) => ({ value: r.id, label: r.name, count: facetCounts.set.get(r.id) ?? 0 })),
        onChange: (v) => setFilter((f) => ({ ...f, set: v === null ? 'all' : Number(v) })),
    };


    return (
        <div className="flex flex-col gap-4" data-testid="members-roster">
            {/* The strip: the roster's own fault as a filter you can apply, and capacity as a fact. */}
            {full && (noUnit > 0 || typeof memberCount === 'number') && (
                <div className="grid gap-3 lg:grid-cols-2">
                    {noUnit > 0 ? (
                        <Banner
                            variant="boxed"
                            tone="warn"
                            icon={<i className="fa-solid fa-user-slash" />}
                            title={`${plural(noUnit, 'member has', 'members have')} no unit`}
                            action={(
                                <span className="flex flex-wrap items-center gap-2">
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setUnit('none')}>Show them</ActionButton>
                                    {/* All of them, on every page (the Unassigned head's own lands on page 17 of a big roster). */}
                                    {canAssignUnit && noUnitSelectable.length > 0 && (
                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => assignAll(noUnitSelectable)} data-testid="roster-assign-all">
                                            Assign all to a unit
                                        </ActionButton>
                                    )}
                                </span>
                            )}
                            data-testid="roster-no-unit"
                        >
                            They&apos;re skipped by unit announcements and unit-scoped ops.
                        </Banner>
                    ) : <div className="hidden lg:block" />}
                    {typeof memberCount === 'number' && (
                        <Panel padding="sm" className="flex flex-col justify-center" data-testid="roster-capacity">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                <i className="fa-solid fa-users-viewfinder text-[14px] text-info" aria-hidden="true" />
                                <span className="text-[13.5px] font-semibold text-ink tabular-nums">
                                    {typeof limit === 'number' && limit > 0 ? `${grouped(memberCount)} of ${grouped(limit)} members` : membersWord(memberCount)}
                                </span>
                                {onOpenCapacity && (
                                    <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" onClick={onOpenCapacity}>Member capacity</ActionButton>
                                )}
                            </div>
                            {/* A fact, not a meter: one quiet colour at every fill. */}
                            {capPct !== null && (
                                <div aria-hidden="true" className="mt-2.5 h-1.5 rounded-full bg-well overflow-hidden">
                                    <div className="h-full rounded-full bg-info/70 origin-left transition-transform duration-700 starting:scale-x-0" style={{ width: `${capPct}%` }} />
                                </div>
                            )}
                        </Panel>
                    )}
                </div>
            )}

            {/* The one filter bar: search, Unit and Rank, On duty now as the quick row, By unit / By name as the view. */}
            <div data-testid="roster-filter">
                <FilterBar
                    label="Filter members"
                    search={{ value: filter.search, onChange: (search) => setFilter((f) => ({ ...f, search })), placeholder: 'Name, handle or callsign', label: 'Search members' }}
                    facets={memberSets.length > 0 ? [unitFacet, rankFacet, setFacet] : [unitFacet, rankFacet]}
                    quick={dutyShown ? {
                        label: 'Filter by duty',
                        options: [
                            { key: 'all', label: 'Everyone', count: facetCounts.everyone },
                            { key: 'on', label: 'On duty now', count: facetCounts.onDutyNow },
                        ],
                        value: filter.onDuty ? 'on' : 'all',
                        onChange: (k) => setFilter((f) => ({ ...f, onDuty: k === 'on' })),
                        defaultValue: 'all',
                    } : undefined}
                    count={{ shown: shownCount, total: members.length, noun: 'members', nounOne: 'member', order: state.grouping === 'unit' ? 'by unit, then rank' : 'by name', narrowedOnly: true }}
                    viewLabel="Arrange"
                    view={(
                        <Segmented
                            label="Arrange"
                            size="sm"
                            value={state.grouping}
                            onChange={(v) => state.setGrouping(v as RosterGrouping)}
                            options={[{ value: 'unit', label: 'By unit' }, { value: 'name', label: 'By name' }]}
                        />
                    )}
                    onClearAll={() => {
                        setFilter(NO_ROSTER_FILTER);
                    }}
                />
                {dutyMode !== 'off' && dutyUnknown && (
                    <p className="mt-2 text-[12px] text-mute">Duty couldn&apos;t be read.</p>
                )}
            </div>

            {usersMeta?.saturated === true && (
                <p role="status" className="text-[12.5px] text-warn">
                    {`The roster stops at ${grouped(usersMeta.cap)} members. The first ${grouped(usersMeta.returned)} are shown.`}
                </p>
            )}

            <div className="flex flex-col">
                {selectedUsers.length > 0 && (
                    // The bulk bar: how many people each action will touch — the selected who are still members (one made a
                    // client meanwhile is not) — the five additive actions, then, apart, Demote.
                    <div className="flex flex-wrap items-center gap-2 rounded-t-[12px] border border-b-0 border-accent-line bg-accent-soft px-[18px] py-2.5" role="toolbar" aria-label="Selected members" data-testid="roster-bulk-bar">
                        <span className="text-[13px] font-semibold text-accent tabular-nums mr-2">{`${grouped(selectedUsers.length)} selected`}</span>
                        {bulk.map((a) => (
                            <ActionButton key={a.key} variant="ghost" size="sm" icon={<i className={cx('fa-solid text-[11px]', a.icon)} />} className="max-md:min-h-11" onClick={() => setOpen(a.key)}>
                                {a.label}
                            </ActionButton>
                        ))}
                        {canDemote && (
                            // The two that change a member's permission set, apart from the additive acts (1d).
                            <span className="flex flex-wrap items-center gap-2 sm:ml-3">
                                {memberSets.length > 1 && (
                                    <ActionButton variant="ghost" size="sm" icon={<i className={cx('fa-solid text-[11px]', CHANGE_SET.icon)} />} className="max-md:min-h-11" onClick={() => setOpen('set')}>
                                        {CHANGE_SET.label}
                                    </ActionButton>
                                )}
                                <ActionButton variant="danger" size="sm" icon={<i className={cx('fa-solid text-[11px]', DEMOTE.icon)} />} className="max-md:min-h-11" onClick={() => setOpen('demote')}>
                                    {DEMOTE.label}
                                </ActionButton>
                            </span>
                        )}
                        <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" onClick={selection.clear}>Clear</ActionButton>
                        <SelectMatching pageIds={visibleIds} matchIds={matchIds} isSelected={selection.isSelected} onSelectAll={() => selection.addMany(matchIds)} onClear={selection.clear} />
                    </div>
                )}
                <h2 ref={headRef} tabIndex={-1} className="sr-only">
                    {paged.total > 0 ? `Members ${grouped(paged.from)} to ${grouped(paged.to)} of ${grouped(paged.total)}` : 'Members'}
                </h2>
                {/* A new page rises in (keyed on the page; folded under reduced motion), so a move is seen. */}
                <div key={paged.page} className="animate-rise" data-roster-page={paged.page}>
                    <RowTable<Item>
                        columns={columns}
                        rows={items}
                        rowKey={(i) => (i.kind === 'group' ? `g-${i.group.key}` : `m-${i.user.id}`)}
                        caption="Members"
                        groupRow={groupRow}
                        onRowClick={(i) => { if (i.kind === 'member') onOpen(i.user); }}
                        rowClassName={(i) => (i.kind === 'member' && selection.isSelected(i.user.id) ? 'bg-accent-soft/60' : undefined)}
                        className={selectedUsers.length > 0 ? 'rounded-t-none' : undefined}
                        emptyState={filtered ? 'Nobody matches. Clear the filters to see everyone.' : 'Nobody is on the roster yet.'}
                    />
                </div>
                {shownCount > 0 && (
                    <Pager
                        page={paged.page}
                        pages={paged.pages}
                        total={paged.total}
                        noun="members"
                        nounOne="member"
                        onPage={paged.setPage}
                        size={pageSize}
                        onSize={setPageSize}
                        focusRef={headRef}
                        label="Member pages"
                        className="mt-3"
                    />
                )}
            </div>

            {departed.length > 0 && (
                <section aria-labelledby="roster-departed-head" data-testid="roster-departed" className="flex flex-col gap-2">
                    <MonoLabel as="h3" id="roster-departed-head" size="xs" tone="accent" weight="bold">{`Departed · ${grouped(departed.length)}`}</MonoLabel>
                    {/* What a return is, said where the departed are listed. */}
                    <p className="text-[12.5px] leading-[1.5] text-mute" data-testid="roster-departed-return">{DEPARTED_RETURN_LINE}</p>
                    <ul className="flex flex-col divide-y divide-line-2 rounded-[12px] border border-line bg-panel">
                        {departed.map((u) => (
                            <li key={u.id}>
                                <button
                                    type="button"
                                    onClick={() => onOpen(u)}
                                    className="flex min-h-11 w-full items-center gap-3 px-[18px] py-2 text-left hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                    data-departed={u.id}
                                >
                                    <MemberChip userId={u.id} person={toChipData(u)} density="row" meta={null} link="none" peek={false} shift={null} away={false} className="flex-1" />
                                    <StatusChip word="Departed" size="sm" />
                                    {u.departedAt && <span className="font-mono text-[11px] tabular-nums text-faint max-sm:hidden">{`Left ${fmt(u.departedAt)}`}</span>}
                                </button>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {open === 'unit' && <BulkAssignUnitModal selectedUsers={selectedUsers} onClose={closeBulk} />}
            {open === 'rank' && <BulkAssignRankModal selectedUsers={selectedUsers} onClose={closeBulk} />}
            {open === 'position' && <BulkAssignPositionModal selectedUsers={selectedUsers} onClose={closeBulk} />}
            {open === 'cert' && <BulkGrantCertificationModal selectedUsers={selectedUsers} onClose={closeBulk} />}
            {open === 'commendation' && <BulkGrantCommendationModal selectedUsers={selectedUsers} onClose={closeBulk} />}
            {open === 'clearance' && <BulkSetClearanceModal selectedUsers={selectedUsers} onClose={closeBulk} />}
            {open === 'set' && <BulkSetRoleModal selectedUsers={selectedUsers} sets={memberSets} onClose={closeBulk} />}
            {open === 'demote' && <BulkDemoteToClientModal selectedUsers={selectedUsers} onClose={closeBulk} />}
        </div>
    );
}
