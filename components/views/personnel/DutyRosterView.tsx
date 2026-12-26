import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../../shared/ui/surface/useNow';
import { useMembers } from '../../../contexts/MembersContext';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import type { DutyElementWire, DutyShiftWire, OrganizationalUnit, Rank, User } from '../../../types';
import type { RosterTab } from '../../../lib/addressable';
import { useConfig } from '../../../contexts/ConfigContext';
import { buildUnitTree, type UnitNode } from '../../../lib/unitTree';
import { formatUserTime, type FormatPrefs } from '../../../lib/time';
import { capabilityOptions as dutyCapabilityWords, isWireLive, modeAtLeast, wireShiftState } from '../../../lib/duty';
import { canOpenView } from '../../../lib/viewGates';
import { viewIntent } from '../../../lib/screenPreload';
import { awayUntilWords, toChipData, positionNamesOf } from '../../../lib/memberChip';
import {
    ActionButton, FilterBar, MemberChip, MonoLabel, Pager, Provenance, Segmented, StatusChip, TabStrip,
    leaseRemaining, LEASE_TICK_MS, usePagedRows, usePageSize, type BarFacet, type FacetOption,
} from '../../shared/ui';
import type { CountedFilterTone } from '../../shared/ui/surface/CountedFilter';
import { cx } from '../../shared/ui/surface/cx';
import ModuleHeader from '../../shared/ui/surface/ModuleHeader';
import { RankCell } from '../../shared/ui/surface/RankInsignia';
import { MetaFacts } from '../../shared/nav/TabModuleNav';
import YourCrewCard from './duty/YourCrewCard';
import CoverTab from './duty/CoverTab';
import RotaTab from './duty/RotaTab';
import { coverOffsetOf, viewerZone, weekAddressOf } from './duty/coverModel';
import { useWeekCover } from './duty/useWeekCover';
import PageBody from '../../shared/ui/surface/PageBody';

/**
 * Personnel — the org's directory.
 *
 * ONE list of the org's members (MembersContext `members`, lib/directory.ts: the Client ROLE ID is
 * out), arranged By unit or as a List. Duty is read from the SHIFT board, never the roster's
 * dual-written `isDuty` flag, at this tab's own clock: a row whose `endsAt` passed reads Lapsed
 * before any sweep. The count line's "on duty" is THE one reading, the server's `onDutyCount`; the
 * pills count the rows of this list.
 *
 * The board says when it is not a reading: an org that runs no shifts, a board that could not be
 * read (`dutyUnknown` — never "nobody on duty"), and shift rows this viewer is not sent
 * (`shiftsWithheld`). In all three the duty columns, the pills and the Capability filter are
 * absent, and one line says which.
 *
 * Nobody sets another member's duty: an officer holding request:dispatch may CLEAR a live shift,
 * never their own, through a confirm that promises only what the member gets.
 *
 * Each row's person is the member chip: the link to their record, the only focusable thing in
 * the row besides Clear; a click anywhere else on the row is the same link for a mouse.
 *
 * One filter bar and one page footer: the kit FilterBar (the search top-left; Unit, Rank and Capability as round menus,
 * each choice counted with every other filter applied; the duty pills as the quick row, which wraps; Arrange as the
 * view control), and the kit Pager at the list's foot, 25 members a page by default. The page scrolls once: no inner
 * scroll box, no virtual list. By unit, a unit's head repeats at the top of a page that starts inside it ("continued"),
 * so every row still says where it belongs.
 *
 * What renders by mode: Off, none of duty; Availability, the roster's duty columns; Elements and above, a Crew column and
 * Your crew card while the viewer is crewed; Watches, the Cover tab (any member who may read the cover, and the keeper)
 * and the Rota tab (the keeper, request:dispatch, only), each at its own address (`?view=roster&tab=cover&week=<UTC
 * day>`). The cover is read only while one of those two tabs is on screen. A Client (by the Client ROLE ID) is drawn
 * nothing of crews or the cover, whatever the board carries.
 */

type DutyWord = 'available' | 'tasked' | 'lapsed' | 'off';
type StatusKey = 'all' | DutyWord;
type Arrangement = 'units' | 'list';
type SortKey = 'name' | 'state' | 'unit' | 'rank' | 'position';
type SortDir = 'asc' | 'desc';

const NO_UNIT = 'none';

const DUTY_ORDER: Record<DutyWord, number> = { available: 0, tasked: 1, lapsed: 2, off: 3 };

const STATUS_LABEL: Record<StatusKey, string> = {
    all: 'All',
    available: 'Available',
    tasked: 'Tasked',
    lapsed: 'Lapsed',
    off: 'Off duty',
};

const STATUS_TONE = (key: string): CountedFilterTone =>
    key === 'available' ? 'ok' : key === 'tasked' || key === 'lapsed' ? 'warn' : 'accent';

/** The member's duty word at `now` (the clock is read here). Off is the absence of a lease. */
const dutyOf = (shift: DutyShiftWire | null, now: number): DutyWord => (shift ? wireShiftState(shift, now) : 'off');

/** The clock ended it at `endsAt`. */
const endedAtOf = (shift: DutyShiftWire): string => shift.endedAt ?? shift.endsAt;

const grouped = (n: number): string => n.toLocaleString('en-GB');
const membersWord = (n: number): string => `${grouped(n)} ${n === 1 ? 'member' : 'members'}`;

const rankOrder = (u: User): number => u.rank?.sortOrder ?? 9999;

/** Every unit in tree order with its depth, so the Unit menu lists parents before their sub-units. */
function flattenTree(nodes: readonly UnitNode[], depth = 0, out: Array<{ unit: UnitNode; depth: number }> = []) {
    for (const n of nodes) {
        out.push({ unit: n, depth });
        flattenTree(n.children, depth + 1, out);
    }
    return out;
}

/** The unit and every unit under it (the tree is cycle-safe, so this ends). */
function subtreeIds(node: UnitNode, out: Set<number> = new Set()): Set<number> {
    out.add(node.id);
    node.children.forEach((c) => subtreeIds(c, out));
    return out;
}

/** A member in the By unit order, with the unit they are listed under. */
interface UnitRow { member: User; unitKey: number | null; label: string; depth: number }

/** The live capability a member declared, lower-cased; '' when none or not live. */
const liveCapability = (shift: DutyShiftWire | null, now: number): string => (shift && isWireLive(shift, now) ? (shift.capability ?? '').trim().toLowerCase() : '');

const DutyRosterView: React.FC = () => {
    const {
        members, units, ranks, usersMeta, rosterState,
        dutyMode, onDutyCount, shifts, shiftFor, dutyUnknown, shiftsWithheld,
        refreshDuty, refreshRoster,
        myShift, elements, elementsUnknown, elementsWithheld, myElement, specializationTags,
        refreshCover, addWatches, repeatWatchWeek, removeWatch,
    } = useMembers();
    const { confirm, addToast } = useNotification();
    const { viewMemberProfile, rosterTab, rosterWeek, openRoster, replaceRoster } = useNavigation();
    const { hasPermission, clearDuty, currentUser, leaveCrew, standDownCrew, standDownCrewAsOfficer } = useAuth();
    const { serviceTypes } = useConfig();
    const fmt = useFormatDate();
    const gate = useViewGateContext();
    const canOpenRecord = canOpenView('member-record', gate);

    // One clock for every row (react-hooks/purity: no Date.now() in render); the kit's own lease
    // tick, so the roster and the header's Lease never disagree by more than 30 s.
    const now = useNow(LEASE_TICK_MS);

    const [arrangement, setArrangement] = useState<Arrangement>('units');
    const [status, setStatus] = useState<StatusKey>('all');
    const [unitFilter, setUnitFilter] = useState<string | null>(null);
    const [rankFilter, setRankFilter] = useState<string | null>(null);
    const [capabilityFilter, setCapabilityFilter] = useState<string | null>(null);
    const [searchTerm, setSearchTerm] = useState('');
    const debouncedSearch = useDebouncedValue(searchTerm, 300);
    const [sortKey, setSortKey] = useState<SortKey>('state');
    const [sortDir, setSortDir] = useState<SortDir>('asc');
    const [clearingId, setClearingId] = useState<number | null>(null);
    const [pageSize, setPageSize] = usePageSize('personnel-roster');
    const listHeadRef = useRef<HTMLHeadingElement>(null);

    // Duty is a reading here only when the org runs shifts, the board was read, and its rows
    // were sent to this viewer. Otherwise nothing on this page claims a duty state.
    const shiftsOn = dutyMode !== 'off';
    const shiftsVisible = shiftsOn && !dutyUnknown && !shiftsWithheld;
    const shiftOf = useCallback(
        (member: User): DutyShiftWire | null => (shiftsVisible ? shiftFor(member.id) : null),
        [shiftsVisible, shiftFor],
    );
    const dutyOfMember = useCallback((m: User): DutyWord => dutyOf(shiftOf(m), now), [shiftOf, now]);

    // An officer may CLEAR a live shift (attributed; the member is told), never set one. The
    // officer's OWN row never offers it (the server refuses self; the header's Go off is their path).
    const canClearDuty = shiftsVisible && hasPermission('request:dispatch');
    const selfId = currentUser?.id ?? null;
    // The server omits `presence` for viewers outside the dispatch class, so the column exists
    // only when at least one row carries the field — an empty column would hint at it.
    const showPresence = useMemo(() => shiftsVisible && shifts.some((s) => s.presence !== undefined), [shiftsVisible, shifts]);

    // --- Crews (Elements and above) -------------------------------------------------------
    // Nothing of crews for a Client (by the Client ROLE ID: the gate's isClient), whatever the board carries, nor while the
    // board's elements are withheld or could not be read.
    const crewsOn = modeAtLeast(dutyMode, 'elements') && shiftsVisible && !gate.isClient && !elementsWithheld && !elementsUnknown;
    const crewByShift = useMemo(() => {
        const out = new Map<string, DutyElementWire>();
        if (!crewsOn) return out;
        for (const e of elements) if (e.kind === 'crew') e.members.forEach((m) => out.set(m.shiftId, e));
        return out;
    }, [crewsOn, elements]);
    const crewOf = useCallback((m: User): string | null => {
        const s = shiftOf(m);
        return s && isWireLive(s, now) ? crewByShift.get(s.id)?.callsign ?? null : null;
    }, [shiftOf, now, crewByShift]);
    const shiftById = useCallback((id: string): DutyShiftWire | null => shifts.find((s) => s.id === id) ?? null, [shifts]);
    const myCrew = crewsOn && myElement && myElement.kind === 'crew' && myShift && isWireLive(myShift, now) ? myElement : null;
    const iLead = myCrew !== null && myShift !== null && myCrew.members.some((m) => m.shiftId === myShift.id && m.isLead);
    const [crewBusy, setCrewBusy] = useState(false);
    const handleLeave = async () => {
        if (crewBusy) return;
        setCrewBusy(true);
        try {
            await (await leaveCrew())?.board;
        } catch (e: unknown) {
            addToast('You did not leave the crew', null, '', { variant: 'error', description: e instanceof Error ? e.message : 'Try again.' });
        } finally {
            setCrewBusy(false);
        }
    };
    const handleStandDown = async (as: 'lead' | 'officer') => {
        if (crewBusy || !myCrew) return;
        const ok = await confirm({
            title: `Stand down ${myCrew.callsign ?? 'the crew'}?`,
            message: as === 'lead' ? 'Everyone in it stays on duty.' : 'Everyone in it stays on duty and is told.',
            confirmText: 'Stand down',
            variant: 'danger',
        });
        if (!ok) return;
        setCrewBusy(true);
        try {
            await (await (as === 'lead' ? standDownCrew(myCrew.id) : standDownCrewAsOfficer(myCrew.id)))?.board;
        } catch (e: unknown) {
            addToast('The crew did not stand down', null, '', { variant: 'error', description: e instanceof Error ? e.message : 'Try again.' });
        } finally {
            setCrewBusy(false);
        }
    };

    // --- The Cover and the Rota (Watches) ------------------------------------------------
    const watchesOn = dutyMode === 'watches' && !gate.isClient;
    const canHoldShift = hasPermission('user:toggle_duty');
    const isKeeper = watchesOn && hasPermission('request:dispatch');
    const mayCover = watchesOn && (canHoldShift || isKeeper);
    const tab: RosterTab = rosterTab === 'cover' && mayCover ? 'cover' : rosterTab === 'rota' && isKeeper ? 'rota' : 'roster';
    // A tab this viewer may not open is corrected to the Roster in place, once the boot's reading has landed (before it the
    // mode and the permissions are not yet known, and a deep link must not be thrown away).
    useEffect(() => {
        if (rosterState !== 'pending' && rosterTab !== null && rosterTab !== 'roster' && tab === 'roster') replaceRoster(null);
    }, [rosterState, rosterTab, tab, replaceRoster]);
    const zone = viewerZone(fmt.prefs.timezone);
    const coverOn = tab === 'cover' || tab === 'rota';
    const weekOffset = coverOffsetOf(rosterWeek, zone, now);
    const weekKey = weekAddressOf(weekOffset, zone, now);
    const goWeek = (offset: number) => openRoster(tab, weekAddressOf(offset, zone, now));
    const onDutyNow = shiftsVisible && myShift !== null && isWireLive(myShift, now);
    // The week's cover, read only while the Cover or the Rota is on screen, and Take and Drop painted on it (duty/useWeekCover).
    const { read: coverRead, shown: coverShown, take: handleTake, drop: handleDrop } = useWeekCover({
        on: coverOn, week: weekKey, zone, now, selfId, onDuty: onDutyNow,
    });
    const capabilities = useMemo(() => dutyCapabilityWords(serviceTypes, specializationTags), [serviceTypes, specializationTags]);

    const handleClearDuty = async (member: User) => {
        if (clearingId !== null) return;
        const ok = await confirm({
            title: 'Clear their duty?',
            message: `${member.name} will be taken off duty and told.`,
            confirmText: 'Clear duty',
        });
        if (!ok) return;
        setClearingId(member.id);
        try {
            await (await clearDuty(member.id))?.board;
        } catch (e: unknown) {
            addToast('Duty was not cleared', null, '', { variant: 'error', description: e instanceof Error ? e.message : 'Try again.' });
        } finally {
            setClearingId(null);
        }
    };

    // --- units ------------------------------------------------------------------------------------
    const unitTree = useMemo(() => buildUnitTree(units), [units]);
    const unitRows = useMemo(() => flattenTree(unitTree), [unitTree]);
    const unitById = useMemo(() => new Map(unitRows.map((r) => [r.unit.id, r.unit] as const)), [unitRows]);
    const parentName = useMemo(() => {
        const byId = new Map(units.map((u) => [u.id, u] as const));
        return (u: OrganizationalUnit): string | null => {
            const p = typeof u.parentUnitId === 'number' ? byId.get(u.parentUnitId) : undefined;
            return p ? p.name : null;
        };
    }, [units]);
    /** A unit's name as the list and the Unit menu say it: a sub-unit names its parent ("Recovery Command › 2nd Wing"). */
    const unitLabel = useCallback((unit: OrganizationalUnit, depth: number): string => {
        const parent = depth > 0 ? parentName(unit) : null;
        return parent ? `${parent} › ${unit.name}` : unit.name;
    }, [parentName]);
    /** A member's unit only when it is a unit this org lists; anything else sits under No unit. */
    const unitIdOf = useCallback((m: User): number | null => {
        const id = m.unit?.id;
        return typeof id === 'number' && unitById.has(id) ? id : null;
    }, [unitById]);

    const unitFilterIds = useMemo<Set<number> | null>(() => {
        if (unitFilter === null || unitFilter === NO_UNIT) return null;
        const node = unitById.get(Number(unitFilter));
        return node ? subtreeIds(node) : new Set<number>();
    }, [unitFilter, unitById]);

    const sortedRanks = useMemo<Rank[]>(() => [...ranks].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)), [ranks]);

    // --- the filters ------------------------------------------------------------------------------
    // One predicate per filter, so each facet counts what choosing it would leave (every OTHER filter applied).
    const activeStatus: StatusKey = shiftsVisible ? status : 'all';
    const passUnit = useCallback((m: User): boolean => {
        if (unitFilter === NO_UNIT) return unitIdOf(m) === null;
        if (!unitFilterIds) return true;
        const uid = unitIdOf(m);
        return uid !== null && unitFilterIds.has(uid);
    }, [unitFilter, unitFilterIds, unitIdOf]);
    const passRank = useCallback((m: User): boolean => rankFilter === null || String(m.rank?.id ?? '') === rankFilter, [rankFilter]);
    const passCapability = useCallback((m: User): boolean => !shiftsVisible || capabilityFilter === null
        || liveCapability(shiftOf(m), now) === capabilityFilter.toLowerCase(), [shiftsVisible, capabilityFilter, shiftOf, now]);
    const passSearch = useCallback((m: User): boolean => {
        if (!debouncedSearch) return true;
        const q = debouncedSearch.toLowerCase();
        return m.name.toLowerCase().includes(q)
            || (m.rsiHandle ?? '').toLowerCase().includes(q)
            || (m.rank?.name ?? '').toLowerCase().includes(q)
            || (m.callsign ?? '').toLowerCase().includes(q);
    }, [debouncedSearch]);
    const passStatus = useCallback((m: User): boolean => activeStatus === 'all' || dutyOfMember(m) === activeStatus, [activeStatus, dutyOfMember]);

    /** Every filter but the status pill, so each pill counts what it would show. */
    const others = useMemo(() => members.filter((m) => passUnit(m) && passRank(m) && passCapability(m) && passSearch(m)), [members, passUnit, passRank, passCapability, passSearch]);

    const statusCounts = useMemo<Record<StatusKey, number>>(() => {
        const c: Record<StatusKey, number> = { all: others.length, available: 0, tasked: 0, lapsed: 0, off: 0 };
        for (const m of others) c[dutyOfMember(m)]++;
        return c;
    }, [others, dutyOfMember]);

    const visible = useMemo(() => (activeStatus === 'all' ? others : others.filter(passStatus)), [others, activeStatus, passStatus]);

    // The Unit menu: every unit in tree order, a sub-unit named with its parent, then No unit; a unit's count holds its
    // sub-units, as choosing it does.
    const unitOptions = useMemo<FacetOption<string>[]>(() => {
        const base = members.filter((m) => passRank(m) && passCapability(m) && passSearch(m) && passStatus(m));
        const direct = new Map<number | null, number>();
        for (const m of base) {
            const k = unitIdOf(m);
            direct.set(k, (direct.get(k) ?? 0) + 1);
        }
        const under = new Map<number, number>();
        const sum = (n: UnitNode): number => {
            const t = (direct.get(n.id) ?? 0) + n.children.reduce((s, c) => s + sum(c), 0);
            under.set(n.id, t);
            return t;
        };
        unitTree.forEach(sum);
        return [
            ...unitRows.map(({ unit, depth }) => ({ value: String(unit.id), label: unitLabel(unit, depth), count: under.get(unit.id) ?? 0 })),
            { value: NO_UNIT, label: 'No unit', count: direct.get(null) ?? 0 },
        ];
    }, [members, passRank, passCapability, passSearch, passStatus, unitIdOf, unitTree, unitRows, unitLabel]);
    const unitAny = useMemo(() => members.filter((m) => passRank(m) && passCapability(m) && passSearch(m) && passStatus(m)).length, [members, passRank, passCapability, passSearch, passStatus]);

    const rankBase = useMemo(() => members.filter((m) => passUnit(m) && passCapability(m) && passSearch(m) && passStatus(m)), [members, passUnit, passCapability, passSearch, passStatus]);
    const rankOptions = useMemo<FacetOption<string>[]>(() => {
        const by = new Map<string, number>();
        for (const m of rankBase) {
            const k = String(m.rank?.id ?? '');
            by.set(k, (by.get(k) ?? 0) + 1);
        }
        return sortedRanks.map((r) => ({ value: String(r.id), label: r.name, count: by.get(String(r.id)) ?? 0 }));
    }, [rankBase, sortedRanks]);

    // Capabilities on the board right now: an option always matches somebody (absent when there is no
    // reading). A picked capability whose last shift ended stays listed until cleared.
    const capBase = useMemo(() => (shiftsVisible ? members.filter((m) => passUnit(m) && passRank(m) && passSearch(m) && passStatus(m)) : []), [shiftsVisible, members, passUnit, passRank, passSearch, passStatus]);
    const capabilityOptions = useMemo<FacetOption<string>[]>(() => {
        if (!shiftsVisible) return [];
        const seen = new Map<string, string>();
        for (const m of members) {
            const s = shiftOf(m);
            const cap = s && isWireLive(s, now) ? s.capability?.trim() : '';
            if (cap) seen.set(cap.toLowerCase(), cap);
        }
        const counts = new Map<string, number>();
        for (const m of capBase) {
            const k = liveCapability(shiftOf(m), now);
            if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        const list = [...seen.values()].sort((a, b) => a.localeCompare(b));
        if (capabilityFilter !== null && !list.some((c) => c.toLowerCase() === capabilityFilter.toLowerCase())) list.push(capabilityFilter);
        return list.map((c) => ({ value: c, label: c, count: counts.get(c.toLowerCase()) ?? 0 }));
    }, [shiftsVisible, members, shiftOf, now, capabilityFilter, capBase]);

    // A unit or a rank that has gone since it was picked filters nothing any more: it is dropped, so no pill ever shows
    // its raw id.
    if (unitFilter !== null && unitFilter !== NO_UNIT && !unitById.has(Number(unitFilter))) setUnitFilter(null);
    if (rankFilter !== null && !ranks.some((r) => String(r.id) === rankFilter)) setRankFilter(null);

    const filtersActive = activeStatus !== 'all' || unitFilter !== null || rankFilter !== null
        || (shiftsVisible && capabilityFilter !== null) || searchTerm.trim() !== '';
    const clearFilters = () => {
        setStatus('all');
        setUnitFilter(null);
        setRankFilter(null);
        setCapabilityFilter(null);
        setSearchTerm('');
    };

    // --- order ------------------------------------------------------------------------------------
    /** Available first, then tasked, then lapsed, then rank, then name (both arrangements). */
    const byDefault = useCallback((a: User, b: User): number => {
        const d = DUTY_ORDER[dutyOfMember(a)] - DUTY_ORDER[dutyOfMember(b)];
        if (d !== 0) return d;
        const r = rankOrder(a) - rankOrder(b);
        if (r !== 0) return r;
        return a.name.localeCompare(b.name);
    }, [dutyOfMember]);

    const listRows = useMemo<User[]>(() => {
        if (arrangement !== 'list') return [];
        const dir = sortDir === 'asc' ? 1 : -1;
        const text = (s: string | null | undefined) => (s ?? '').trim();
        const cmp = (a: User, b: User): number => {
            switch (sortKey) {
                case 'name': return a.name.localeCompare(b.name) * dir || byDefault(a, b);
                case 'rank': return (rankOrder(a) - rankOrder(b)) * dir || a.name.localeCompare(b.name);
                case 'unit': return text(a.unit?.name).localeCompare(text(b.unit?.name)) * dir || byDefault(a, b);
                case 'position': return positionNamesOf(a).join(', ').localeCompare(positionNamesOf(b).join(', ')) * dir || byDefault(a, b);
                case 'state':
                default: {
                    const d = (DUTY_ORDER[dutyOfMember(a)] - DUTY_ORDER[dutyOfMember(b)]) * dir;
                    return d !== 0 ? d : (rankOrder(a) - rankOrder(b)) || a.name.localeCompare(b.name);
                }
            }
        };
        return [...visible].sort(cmp);
    }, [arrangement, visible, sortKey, sortDir, byDefault, dutyOfMember]);

    // By unit: the members in unit order, each with the unit they sit under; the heads are drawn per page (below). A
    // sub-unit names its parent, so two levels read at once without an indent per level. No unit is last.
    const unitOrdered = useMemo<UnitRow[]>(() => {
        if (arrangement !== 'units') return [];
        const byUnit = new Map<number | null, User[]>();
        for (const m of visible) {
            const key = unitIdOf(m);
            const list = byUnit.get(key);
            if (list) list.push(m); else byUnit.set(key, [m]);
        }
        const out: UnitRow[] = [];
        const push = (key: number | null, label: string, depth: number) => {
            const rows = byUnit.get(key);
            if (!rows || rows.length === 0) return;
            [...rows].sort(byDefault).forEach((m) => out.push({ member: m, unitKey: key, label, depth }));
        };
        for (const { unit, depth } of unitRows) push(unit.id, unitLabel(unit, depth), Math.min(depth, 1));
        push(null, 'No unit', 0);
        return out;
    }, [arrangement, visible, unitIdOf, unitRows, unitLabel, byDefault]);

    // A unit's head counts the unit's own members, not the filter's.
    const unitTotals = useMemo(() => {
        const totals = new Map<number | null, { total: number; onDuty: number }>();
        for (const m of members) {
            const key = unitIdOf(m);
            const t = totals.get(key) ?? { total: 0, onDuty: 0 };
            t.total++;
            if (shiftsVisible && isWireLive(shiftOf(m), now)) t.onDuty++;
            totals.set(key, t);
        }
        return totals;
    }, [members, unitIdOf, shiftsVisible, shiftOf, now]);

    const requestSort = (key: SortKey) => {
        if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        else { setSortKey(key); setSortDir('asc'); }
    };

    // --- pages ------------------------------------------------------------------------------------
    // Any change of what the list holds or its order goes back to page 1 (usePagedRows).
    const orderedList: readonly (User | UnitRow)[] = arrangement === 'list' ? listRows : unitOrdered;
    const pageKey = [arrangement, activeStatus, unitFilter, rankFilter, capabilityFilter, debouncedSearch, sortKey, sortDir].join('|');
    const paged = usePagedRows(orderedList, pageSize, pageKey);

    // --- words ------------------------------------------------------------------------------------
    const headline = [membersWord(members.length), shiftsOn && !dutyUnknown && `${grouped(onDutyCount)} on duty`];
    const loading = rosterState === 'pending' && members.length === 0;
    const rosterMissing = rosterState === 'missing';
    const shownCount = visible.length;

    const rowProps = {
        now,
        prefs: fmt.prefs,
        arrangement,
        shiftsVisible,
        showPresence,
        canClearDuty,
        selfId,
        clearingId,
        canOpenRecord,
        onOpen: (m: User) => viewMemberProfile(m),
        onClearDuty: (m: User) => { void handleClearDuty(m); },
        shiftOf,
        showCrew: crewsOn,
        crewOf,
    };

    const statusOptions = (['all', 'available', 'tasked', 'lapsed', 'off'] as const).map((key) => ({
        key, label: STATUS_LABEL[key], count: statusCounts[key],
    }));

    const facets: BarFacet[] = [
        { key: 'unit', name: 'Unit', icon: 'fa-sitemap', value: unitFilter, options: unitOptions, anyCount: unitAny, onChange: (v) => setUnitFilter(v === null ? null : String(v)) },
        { key: 'rank', name: 'Rank', value: rankFilter, options: rankOptions, anyCount: rankBase.length, onChange: (v) => setRankFilter(v === null ? null : String(v)) },
        ...(shiftsVisible ? [{ key: 'capability', name: 'Capability', value: capabilityFilter, options: capabilityOptions, anyCount: capBase.length, onChange: (v: string | number | null) => setCapabilityFilter(v === null ? null : String(v)) }] : []),
    ];
    const ordered = shiftsVisible && (arrangement === 'units' || sortKey === 'state') ? 'available first, then rank' : undefined;

    /** By unit: a unit's head before its first row on this page; "continued" when the page starts inside the unit. */
    const pageBody = () => {
        if (arrangement === 'list') {
            return (paged.rows as readonly User[]).map((member) => <MemberRow key={member.id} member={member} depth={0} {...rowProps} />);
        }
        const out: React.ReactNode[] = [];
        (paged.rows as readonly UnitRow[]).forEach((row, i) => {
            const prev = i > 0 ? (paged.rows[i - 1] as UnitRow) : paged.from > 1 ? (orderedList[paged.from - 2] as UnitRow) : null;
            if (i === 0 || prev?.unitKey !== row.unitKey) {
                const t = unitTotals.get(row.unitKey) ?? { total: 0, onDuty: 0 };
                out.push(
                    <UnitHeader
                        key={`unit-${row.unitKey ?? NO_UNIT}`}
                        label={row.label}
                        depth={row.depth}
                        total={t.total}
                        onDuty={t.onDuty}
                        continued={i === 0 && prev?.unitKey === row.unitKey}
                        shiftsVisible={shiftsVisible}
                    />,
                );
            }
            out.push(<MemberRow key={row.member.id} member={row.member} depth={row.depth} {...rowProps} />);
        });
        return out;
    };

    return (
        <div className="h-full overflow-y-auto overscroll-contain" data-testid="personnel-view">
            <ModuleHeader
                icon="fa-users"
                title="Personnel"
                sections={[]}
                sectionsLabel="Personnel"
                meta={<span data-testid="personnel-count"><MetaFacts parts={headline} /></span>}
            />
            <PageBody className="flex flex-col gap-3 pt-4 pb-6 md:pt-5">
                {mayCover && (
                    <TabStrip
                        aria-label="Personnel"
                        idPrefix="roster"
                        items={[
                            { key: 'roster', label: 'Roster' },
                            { key: 'cover', label: 'Cover' },
                            ...(isKeeper ? [{ key: 'rota', label: 'Rota' }] : []),
                        ]}
                        value={tab}
                        onChange={(k) => openRoster(k as RosterTab, k === 'roster' ? null : rosterWeek)}
                    />
                )}

                {tab === 'cover' && (
                    <div id="roster-panel" role="tabpanel" aria-labelledby="roster-tab-cover">
                        <CoverTab
                            offset={weekOffset}
                            zone={zone}
                            now={now}
                            prefs={fmt.prefs}
                            read={coverShown}
                            canClaim={canHoldShift}
                            onTake={(slot, day) => { void handleTake(slot, day); }}
                            onDrop={(slot, day) => { void handleDrop(slot, day); }}
                            onWeek={goWeek}
                            onRetry={() => { void refreshCover(); }}
                        />
                    </div>
                )}
                {tab === 'rota' && (
                    <div id="roster-panel" role="tabpanel" aria-labelledby="roster-tab-rota">
                        <RotaTab
                            offset={weekOffset}
                            zone={zone}
                            now={now}
                            prefs={fmt.prefs}
                            read={coverRead}
                            capabilities={capabilities}
                            onAdd={addWatches}
                            onRepeat={repeatWatchWeek}
                            onRemove={(slot) => removeWatch(slot.id)}
                            onWeek={goWeek}
                            onRetry={() => { void refreshCover(); }}
                        />
                    </div>
                )}

                {tab === 'roster' && (
                <div className="flex flex-col gap-3" {...(mayCover ? { id: 'roster-panel', role: 'tabpanel', 'aria-labelledby': 'roster-tab-roster' } : {})}>
                {myCrew && myShift && (
                    <YourCrewCard
                        crew={myCrew}
                        shiftById={shiftById}
                        myShiftId={myShift.id}
                        prefs={fmt.prefs}
                        now={now}
                        canHoldShift={canHoldShift}
                        isLead={iLead}
                        isOfficer={hasPermission('request:dispatch')}
                        busy={crewBusy}
                        onLeave={() => { void handleLeave(); }}
                        onStandDown={(as) => { void handleStandDown(as); }}
                    />
                )}
                <header className="space-y-3">
                    {rosterMissing && (
                        <p role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-risk">
                            <span>The roster didn&apos;t load.</span>
                            <ActionButton variant="link" size="sm" onClick={() => { void refreshRoster(); }}>Try again</ActionButton>
                        </p>
                    )}
                    {usersMeta?.saturated && (
                        <Provenance scope="partial" counted={usersMeta.returned} of={null} limit={usersMeta.cap} what="members" whatOne="member" remedy="" className="py-0" />
                    )}
                    {shiftsOn && dutyUnknown && (
                        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-mute" data-testid="duty-unknown">
                            <span>Couldn&apos;t read duty.</span>
                            <ActionButton variant="link" size="sm" onClick={() => { void refreshDuty(); }}>Try again</ActionButton>
                        </p>
                    )}
                    {shiftsOn && !dutyUnknown && shiftsWithheld && (
                        <p className="text-[12.5px] text-mute" data-testid="shifts-withheld">You can&apos;t see shifts.</p>
                    )}
                    {!shiftsOn && <p className="text-[12.5px] text-mute">This org does not run shifts.</p>}

                    <FilterBar
                        label="Filter personnel"
                        search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Name, handle or rank', label: 'Search personnel' }}
                        facets={facets}
                        quick={shiftsVisible ? {
                            label: 'Filter by duty',
                            options: statusOptions,
                            value: activeStatus,
                            onChange: (k) => setStatus(k as StatusKey),
                            defaultValue: 'all',
                            tone: STATUS_TONE,
                        } : undefined}
                        count={{ shown: loading || rosterMissing ? null : shownCount, total: members.length, noun: 'members', nounOne: 'member', order: ordered, narrowedOnly: true }}
                        viewLabel="Arrange"
                        view={(
                            <Segmented
                                label="Arrange"
                                size="sm"
                                value={arrangement}
                                onChange={(v) => setArrangement(v as Arrangement)}
                                options={[{ value: 'units', label: 'By unit' }, { value: 'list', label: 'List' }]}
                            />
                        )}
                        onClearAll={clearFilters}
                    />
                </header>

                <section aria-label="Personnel" className="@container/roster overflow-hidden rounded-[12px] border border-line bg-panel">
                    <h2 ref={listHeadRef} tabIndex={-1} className="sr-only">
                        {paged.total > 0 ? `Members ${grouped(paged.from)} to ${grouped(paged.to)} of ${grouped(paged.total)}` : 'Members'}
                    </h2>
                    <ColumnHeaders
                        arrangement={arrangement}
                        shiftsVisible={shiftsVisible}
                        showCrew={crewsOn}
                        showPresence={showPresence}
                        showActions={canClearDuty}
                        sortKey={sortKey}
                        sortDir={sortDir}
                        onSort={requestSort}
                    />
                    {loading ? (
                        <div role="status" className="divide-y divide-line-2">
                            <span className="sr-only">Loading personnel…</span>
                            {[0, 1, 2, 3, 4, 5].map((i) => (
                                <div key={i} className="flex h-[50px] items-center gap-3 px-4" aria-hidden="true">
                                    <span className="size-[26px] shrink-0 animate-pulse rounded-full bg-well" />
                                    <span className="h-3 w-40 animate-pulse rounded bg-well" />
                                </div>
                            ))}
                        </div>
                    ) : shownCount === 0 ? (
                        // A roster that did not load has said so above; its empty list claims nothing.
                        rosterMissing && !filtersActive ? null : (
                            <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
                                <p className="text-[13px] text-ink-2">{filtersActive ? 'No one matches these filters.' : 'No members yet.'}</p>
                                {filtersActive && <ActionButton variant="link" size="sm" onClick={clearFilters}>Clear filters</ActionButton>}
                            </div>
                        )
                    ) : (
                        <>
                            {/* A new page rises in (keyed on the page; folded under reduced motion), so a move is seen. */}
                            <div key={paged.page} className="animate-rise" data-roster-page={paged.page}>{pageBody()}</div>
                        </>
                    )}
                </section>
                {!loading && shownCount > 0 && (
                    <Pager
                        page={paged.page}
                        pages={paged.pages}
                        total={paged.total}
                        noun="members"
                        nounOne="member"
                        onPage={paged.setPage}
                        size={pageSize}
                        onSize={setPageSize}
                        focusRef={listHeadRef}
                        label="Personnel pages"
                    />
                )}
                </div>
                )}
            </PageBody>
        </div>
    );
};

// -------------------------------------------------------------------------------------------------
// Column headers
// -------------------------------------------------------------------------------------------------

const HEAD = 'font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-faint';
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const SortHead: React.FC<{ label: string; k: SortKey; sortKey: SortKey; sortDir: SortDir; onSort: (k: SortKey) => void }> = ({ label, k, sortKey, sortDir, onSort }) => {
    const active = k === sortKey;
    return (
        <button
            type="button"
            onClick={() => onSort(k)}
            aria-label={`Sort by ${label.toLowerCase()}`}
            aria-pressed={active}
            className={cx(HEAD, 'inline-flex items-center gap-1 rounded-sm hover:text-ink', active && 'text-ink-2', FOCUS)}
        >
            {label}
            <i
                aria-hidden="true"
                className={cx('fa-solid text-[8px]', active ? (sortDir === 'asc' ? 'fa-caret-up' : 'fa-caret-down') : 'fa-sort opacity-40')}
            />
        </button>
    );
};

/**
 * Where the later columns join, by the roster box's width. Member takes what the other columns leave, so on a wide line
 * (the Crew column, Elements and above; or a dispatcher's Signal and clear-duty columns, in any mode) a column joins
 * only at a step that still leaves the name its room: Crew at 4xl, Rank at 5xl (the chip's second line carries the rank
 * until then), Unit at 6xl, Position at 6xl (7xl in List). Each class is written whole so the build's class scan sees
 * it.
 */
const columnSteps = (list: boolean, wide: boolean) => (wide
    ? {
        crew: '@4xl/roster:block', rank: '@5xl/roster:block', rankMeta: '@5xl/roster:hidden',
        unit: '@6xl/roster:block', position: list ? '@7xl/roster:block' : '@6xl/roster:block',
    }
    : {
        crew: '@4xl/roster:block', rank: '@3xl/roster:block', rankMeta: '@3xl/roster:hidden',
        unit: '@5xl/roster:block', position: list ? '@4xl/roster:block' : '@5xl/roster:block',
    });

const ColumnHeaders: React.FC<{
    arrangement: Arrangement;
    shiftsVisible: boolean;
    showCrew: boolean;
    showPresence: boolean;
    showActions: boolean;
    sortKey: SortKey;
    sortDir: SortDir;
    onSort: (k: SortKey) => void;
}> = ({ arrangement, shiftsVisible, showCrew, showPresence, showActions, sortKey, sortDir, onSort }) => {
    const list = arrangement === 'list';
    const steps = columnSteps(list, showCrew || showPresence || showActions);
    const head = (label: string, k: SortKey) => (list
        ? <SortHead label={label} k={k} sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
        : <span className={HEAD}>{label}</span>);
    return (
        <div className="flex shrink-0 items-center gap-3 border-b border-line bg-panel-2 px-4 py-2.5" data-testid="roster-head">
            <div className="min-w-0 flex-1">{head('Member', 'name')}</div>
            {shiftsVisible && <div className="hidden w-32 @xl/roster:block">{head('Status', 'state')}</div>}
            {shiftsVisible && <div className="hidden w-32 @2xl/roster:block"><span className={HEAD}>Capability</span></div>}
            {showCrew && <div className={cx('hidden w-28', steps.crew)} data-testid="roster-crew-head"><span className={HEAD}>Crew</span></div>}
            {shiftsVisible && <div className="hidden w-16 @2xl/roster:block"><span className={HEAD}>Ends</span></div>}
            {showPresence && <div className="hidden w-16 @2xl/roster:block"><span className={HEAD}>Signal</span></div>}
            {list && <div className={cx('hidden w-40', steps.unit)}>{head('Unit', 'unit')}</div>}
            <div className={cx('hidden w-40', steps.rank)}>{head('Rank', 'rank')}</div>
            <div className={cx('hidden w-40', steps.position)}>{head('Position', 'position')}</div>
            {showActions && <div className="w-10 shrink-0" aria-hidden="true" />}
        </div>
    );
};

// -------------------------------------------------------------------------------------------------
// Rows
// -------------------------------------------------------------------------------------------------

/** A unit's head: its name, and how many of ITS OWN members are on duty (or how many it has). "continued" heads a
 *  page that starts inside the unit. */
const UnitHeader: React.FC<{ label: string; depth: number; total: number; onDuty: number; continued: boolean; shiftsVisible: boolean }> = ({
    label, depth, total, onDuty, continued, shiftsVisible,
}) => (
    <div
        role="heading"
        aria-level={3}
        data-testid="roster-unit"
        data-continued={continued || undefined}
        className="flex h-[50px] items-end gap-2 border-b border-line bg-panel-2 px-4 pb-2"
        style={depth > 0 ? { paddingLeft: 32 } : undefined}
    >
        <span className="min-w-0 truncate font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-2">{label}</span>
        <span className="shrink-0 font-mono text-[10.5px] text-mute tabular-nums">
            {shiftsVisible ? `· ${grouped(onDuty)} on duty of ${grouped(total)}` : `· ${membersWord(total)}`}
        </span>
        {continued && <span className="shrink-0 font-mono text-[10.5px] text-faint">· continued</span>}
    </div>
);

interface MemberRowProps {
    member: User;
    depth: number;
    now: number;
    prefs: FormatPrefs;
    arrangement: Arrangement;
    shiftsVisible: boolean;
    showPresence: boolean;
    canClearDuty: boolean;
    selfId: number | null;
    clearingId: number | null;
    canOpenRecord: boolean;
    onOpen: (m: User) => void;
    onClearDuty: (m: User) => void;
    shiftOf: (m: User) => DutyShiftWire | null;
    /** Elements and above, the callsign of the crew a member's live shift is in. */
    showCrew: boolean;
    crewOf: (m: User) => string | null;
}

const MemberRow: React.FC<MemberRowProps> = ({
    member, depth, now, prefs, arrangement, shiftsVisible, showPresence, canClearDuty, selfId, clearingId,
    canOpenRecord, onOpen, onClearDuty, shiftOf, showCrew, crewOf,
}) => {
    const shift = shiftOf(member);
    const list = arrangement === 'list';
    const live = isWireLive(shift, now);
    const rank = member.rank?.name ?? null;
    const steps = columnSteps(list, showCrew || showPresence || canClearDuty);
    // The chip's second line: rank in By unit (the header names the unit), rank · unit in List. It
    // steps aside once the Rank column fits, so the row never says the rank twice.
    const meta = list
        ? <span className={steps.rankMeta}>{[rank, member.unit?.name].filter(Boolean).join(' · ')}</span>
        : <span className={steps.rankMeta}>{rank ?? ''}</span>;

    // A mouse convenience: a click on the row's empty space is the chip's link. The chip and the
    // Clear button keep their own clicks, and the keyboard reaches the chip, never the row.
    const onRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!canOpenRecord) return;
        if (e.target instanceof Element && e.target.closest('a, button, input, select, textarea')) return;
        onOpen(member);
    };

    return (
        <div
            onClick={onRowClick}
            // The row opens a record for this viewer, so resting on it or focusing into it starts the record's code.
            {...(canOpenRecord ? viewIntent('member-record') : {})}
            data-testid="roster-row"
            data-member-id={member.id}
            className={cx(
                'flex h-[50px] items-center gap-3 border-b border-line-2 px-4 transition-colors duration-150',
                canOpenRecord && 'cursor-pointer hover:bg-panel-2',
            )}
            style={depth > 0 ? { paddingLeft: 32 } : undefined}
        >
            <div className="min-w-0 flex-1">
                {/* The away line rides the chip only where there is no Status column to carry it. */}
                <MemberChip person={toChipData(member)} userId={member.id} density="row" shift={shift} now={now} meta={meta} away={!shiftsVisible} />
            </div>
            {/* The duty WORD at every width (the pip beside the avatar is colour alone): on a phone
                the word alone, from @xl the Status column with its "ended HH:MM" and "Off duty". */}
            {shiftsVisible && (
                <div className="shrink-0 @xl/roster:w-32 @xl/roster:min-w-0 @xl/roster:overflow-hidden" data-testid="roster-status">
                    <ShiftStatusCell shift={shift} now={now} prefs={prefs} awayUntil={member.awayUntil} />
                </div>
            )}
            {shiftsVisible && (
                <div className="hidden w-32 @2xl/roster:block">
                    <span className="block truncate text-[12px] text-ink-2">{shift?.capability || <span className="text-faint">·</span>}</span>
                </div>
            )}
            {showCrew && (
                <div className={cx('hidden w-28 min-w-0', steps.crew)} data-testid="roster-crew">
                    {(() => {
                        const callsign = crewOf(member);
                        return callsign
                            ? <span className="block truncate text-[12px] font-semibold text-ink" data-capture="classified">{callsign}</span>
                            : <span className="text-[12px] text-faint">·</span>;
                    })()}
                </div>
            )}
            {shiftsVisible && (
                <div className="hidden w-16 @2xl/roster:block">
                    <MonoLabel size="xs" tone={live ? 'ink' : 'faint'} className="tabular-nums">
                        {live && shift ? leaseRemaining(shift.endsAt, now) : '·'}
                    </MonoLabel>
                </div>
            )}
            {showPresence && (
                <div className="hidden w-16 @2xl/roster:block">
                    {live && shift?.presence === 'quiet' && <MonoLabel size="xs" tone="warn" role="status">QUIET</MonoLabel>}
                </div>
            )}
            {list && (
                <div className={cx('hidden w-40 truncate text-[12px] text-ink-2', steps.unit)}>
                    {member.unit?.name || <span className="text-faint">No unit</span>}
                </div>
            )}
            <div className={cx('hidden w-40 min-w-0 text-[12px] text-ink-2', steps.rank)} data-testid="roster-rank">
                {member.rank?.name ? <RankCell rank={member.rank} /> : <span className="text-faint">·</span>}
            </div>
            <div className={cx('hidden w-40 min-w-0 truncate text-[12px] text-ink-2', steps.position)}>
                {positionNamesOf(member).join(', ') || <span className="text-faint">·</span>}
            </div>
            {canClearDuty && (
                <div className="flex w-10 shrink-0 justify-end">
                    {member.id !== selfId && live && (
                        <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); onClearDuty(member); }}
                            disabled={clearingId === member.id}
                            className={cx(
                                'inline-flex size-8 items-center justify-center rounded-md text-warn transition-colors hover:bg-warn/10 disabled:cursor-wait disabled:opacity-60',
                                FOCUS,
                            )}
                            title="Clear duty"
                            aria-label={`Clear duty for ${member.name}`}
                        >
                            <i aria-hidden="true" className={cx('fa-solid', clearingId === member.id ? 'fa-circle-notch animate-spin' : 'fa-user-clock')} />
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

/**
 * The Status cell: the registry's word, and for a lapsed row the time the clock ended it. Off says
 * so, faintly, once the column has room; on a phone Off is the absence of a word, as it is the
 * absence of a pip.
 */
const ShiftStatusCell: React.FC<{ shift: DutyShiftWire | null; now: number; prefs: FormatPrefs; awayUntil?: string | null }> = ({ shift, now, prefs, awayUntil }) => {
    // A member off duty who said they are away reads Away, with the last day under it the way a lapsed shift carries
    // its end ("● AWAY / until 3 Nov"). A live shift is the truth about now and wins.
    const away = awayUntilWords(awayUntil, now);
    if (!shift && away !== null) {
        return (
            <span className="inline-flex min-w-0 max-w-full flex-col items-start gap-1" data-away="">
                <StatusChip word="Away" dot size="sm" />
                <MonoLabel size="xs" tone="mute" className="hidden max-w-full truncate leading-none @xl/roster:block">{away}</MonoLabel>
            </span>
        );
    }
    if (!shift) return <span className="hidden text-[12px] text-faint @xl/roster:inline">Off duty</span>;
    const state = wireShiftState(shift, now);
    if (state === 'lapsed') {
        // "ended 08:20" stands under the word, inside the column, so it never runs into the Capability beside it.
        return (
            <span className="inline-flex min-w-0 max-w-full flex-col items-start gap-1">
                <StatusChip word="Lapsed" dot size="sm" />
                <MonoLabel size="xs" tone="mute" className="hidden max-w-full truncate leading-none @xl/roster:block">ended {formatUserTime(endedAtOf(shift), prefs)}</MonoLabel>
            </span>
        );
    }
    return <StatusChip word={state === 'tasked' ? 'Tasked' : 'Available'} dot size="sm" />;
};

export default DutyRosterView;
