import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from './ui/surface/useNow';
import { User } from '../../types';
import { useMembers } from '../../contexts/MembersContext';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { VirtualizedList } from '../ui/VirtualizedList';
import { ActionButton, LEASE_TICK_MS, MonoLabel } from './ui';
import { isWireLive } from '../../lib/duty';
import AwardIcon from '../common/AwardIcon';
import FilterPopover from './FilterPopover';
import MemberChip from './ui/surface/MemberChip';
import MemberPickEmpty from './MemberPickEmpty';
import { rosterUnread } from './rosterUnread';
import { toChipData } from '../../lib/memberChip';
import { nameMark } from '../../lib/capture/marks';
import { nameOrHandleMatches } from './memberSearch';
import type { DutyShiftWire } from '../../types';

/**
 * MemberPicker: reusable scrollable list-of-members body for any picker
 * dialog. Search + filter + virtualized rendering means it stays performant
 * at orgs with 500+ members.
 *
 * Headless on purpose: the parent owns the modal shell, footer, and any
 * "currently assigned" chip strip. The picker only renders the list and the
 * toolbar above it. Selection state is the parent's responsibility. The
 * picker calls `onToggle(memberId, currentlyAssigned)` and the parent decides
 * how to commit (immediate via `addResponder/removeResponder`, or staged
 * batch via local `selectedIds` mirror).
 *
 * Click-row toggles assignment. A selected row takes the accent (the kit's
 * selection), never a module colour (v16 pass [#1g]: the emerald module accent
 * goes; duty green is a status hue). Without `onToggle` the on-duty rows are read,
 * never options (the console's Bring on lists who is already up). Off-duty members
 * sit behind an "Off duty (N)" expander, and the list under it stays behind a
 * search or a filter unless the parent lists them (`listOffDuty`, the console's
 * Bring on). The "on duty" split READS the shift board.
 *
 * What the off-duty section OFFERS is the parent's call: the read-only expander, nothing at all
 * (dispatch offers who can go now), an Ask on each row (a request to the member, never an assignment:
 * module 01, "an off-duty crew is asked, not moved"), or a Bring on on each row. A row brought on
 * reads ON DUTY and moves to the on-duty list as the board lands; a refusal is said on that row in the
 * server's words, and a row whose press runs or was refused stays listed, above the matches, whatever
 * the search or filter. `bring-on` keeps the Ask beside it when `onAsk` is passed, and offers no Bring
 * on while the board could not be read (nobody is called off duty then) or on a row `mayBringOn`
 * refuses.
 */
export type MemberPickerOffDutyMode = 'toggle' | 'ask' | 'hidden' | 'bring-on';

export interface MemberPickerProps {
    /** Members currently assigned. Drives row-selected styling and the toggle direction passed to onToggle. */
    assignedIds: Set<number>;
    /**
     * Called when a row is clicked or its checkbox toggled. The parent runs
     * the appropriate write (addResponder vs removeResponder, or local set
     * mutation for staged batches) and returns a promise; the picker shows a
     * pending spinner on that row until the promise settles. Absent: the on-duty
     * rows are read only (no option, no click).
     */
    onToggle?: (memberId: number, currentlyAssigned: boolean) => Promise<void>;
    /**
     * Optional keyword (typically `request.serviceType`) used to surface
     * members whose specialisations contain the keyword in the default
     * "Match first" sort. When omitted, default sort is by rank.
     */
    matchKeyword?: string;
    /** Default off-duty section state. Off by default (collapsed). */
    showOffDutyDefault?: boolean;
    /**
     * Split the list into on-duty and a collapsed off-duty expander (the dispatch
     * shape), or render one flat list of everybody.
     *
     * Dispatch asks "who can respond right now", so duty status is the primary axis
     * and the off-duty section is deliberately gated behind a search. Planning an
     * operation for Saturday is the opposite question: almost nobody is on duty when
     * the roster is being built, and off-duty rows are not even selectable (they
     * render as OffDutyRow, which has no onToggle). Grouping there would show an op
     * manager five names out of five hundred.
     */
    groupByDuty?: boolean;
    /**
     * Members to omit entirely — e.g. people already on the operation. Distinct from
     * `assignedIds`, which renders a row as selected but still listed and togglable.
     */
    excludeIds?: Set<number>;
    /**
     * What the off-duty section offers. `toggle` (the default) is the expander as it was —
     * rows are read-only. `hidden` renders no off-duty section at all: dispatch offers who
     * can go NOW. `ask` renders each off-duty row with an Ask control that calls `onAsk` —
     * one request to the member, no responder row — and marks a row in `askedIds` as ASKED
     * with no second control; a row already in `assignedIds` reads ON CREW instead.
     */
    offDutyMode?: MemberPickerOffDutyMode;
    /** `ask` mode: the parent's ask (askResponder). The row shows a spinner until it settles; the parent owns the refusal. */
    onAsk?: (memberId: number) => Promise<void>;
    /** `ask` mode: members asked this session. */
    askedIds?: Set<number>;
    /**
     * `bring-on` mode: the parent's bring on (`duty:bring_on`, once per press). Resolves null when the member is on,
     * else the words to say on that row (the server's refusal). The row shows a spinner until it settles.
     */
    onBringOn?: (memberId: number) => Promise<string | null>;
    /** `bring-on` mode: whether a row may carry the Bring on (never the viewer, a Client or a departed member). Default: every row. */
    mayBringOn?: (member: User) => boolean;
    /**
     * The off-duty rows are listed as the section opens (the first `OFF_DUTY_SHOWN`, then "type more of a name"), not
     * behind a search or a filter: a dialog whose job is the off-duty members (the console's Bring on) shows them.
     */
    listOffDuty?: boolean;
}

type SortMode = 'match' | 'rank' | 'name';

/** The sort pills: the pressed one in the accent (a selection), the rest quiet. Tokens only (pass [#1g]). */
const SORT_ON = 'bg-accent-soft text-accent border border-accent-line';
const SORT_OFF = 'text-mute hover:text-ink-2 border border-transparent';
/** Said on a row whose bring on failed with no words of the parent's own. */
const BRING_ON_FALLBACK = "They weren't brought on. Try again.";
/** `listOffDuty`: the off-duty rows drawn at most (a 500-member org is never 495 chips at once); the rest are a search away. */
const OFF_DUTY_SHOWN = 50;

const MemberPicker: React.FC<MemberPickerProps> = ({
    assignedIds,
    onToggle,
    matchKeyword,
    showOffDutyDefault = false,
    groupByDuty = true,
    excludeIds,
    offDutyMode = 'toggle',
    onAsk,
    askedIds,
    onBringOn,
    mayBringOn,
    listOffDuty = false,
}) => {
    const { members, units, ranks, shiftFor, dutyUnknown, refreshDuty, rosterState } = useMembers();
    // A board that could not be read splits nobody: the list below says so, and nobody under it is called off duty.
    const dutyUnread = groupByDuty && dutyUnknown;
    // No member held and no roster read landed: nobody to offer is not yet anybody's to say.
    const noRoster = rosterUnread(rosterState, members.length);

    const [searchTerm, setSearchTerm] = useState('');
    const [unitFilter, setUnitFilter] = useState<Set<number>>(() => new Set());
    const [rankFilter, setRankFilter] = useState<Set<number>>(() => new Set());
    const [showOffDuty, setShowOffDuty] = useState(showOffDutyDefault);
    const [hasUserToggledOffDuty, setHasUserToggledOffDuty] = useState(false);
    const [sortMode, setSortMode] = useState<SortMode>(matchKeyword ? 'match' : 'rank');
    const [pendingToggle, setPendingToggle] = useState<Set<number>>(() => new Set());
    const [pendingAsk, setPendingAsk] = useState<Set<number>>(() => new Set());
    // Bring on: the presses in flight, the members brought on from this picker, and each row's refusal.
    const [pendingBringOn, setPendingBringOn] = useState<Set<number>>(() => new Set());
    const [broughtOnIds, setBroughtOnIds] = useState<Set<number>>(() => new Set());
    const [bringOnRefusals, setBringOnRefusals] = useState<ReadonlyMap<number, string>>(() => new Map());
    const searchRef = useRef<HTMLInputElement>(null);
    const debouncedSearch = useDebouncedValue(searchTerm, 200);
    // The clock the split is read at (react-hooks/purity: never Date.now() in render). The
    // kit's own lease tick, so the picker and the header's Lease never disagree by more
    // than 30 s — a shift that runs out while the dialog sits open moves off duty on the tick.
    const now = useNow(LEASE_TICK_MS);

    const sortedRanks = useMemo(
        () => [...ranks].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
        [ranks],
    );

    const matchKeywordLower = useMemo(() => (matchKeyword || '').toLowerCase().trim(), [matchKeyword]);
    const memberHasMatch = useCallback((m: User) => {
        if (!matchKeywordLower) return false;
        return (m.specializations || []).some(s => s.name.toLowerCase().includes(matchKeywordLower));
    }, [matchKeywordLower]);

    const matches = useCallback((m: User) => {
        if (unitFilter.size > 0 && (!m.unit || !unitFilter.has(m.unit.id))) return false;
        if (rankFilter.size > 0 && (!m.rank || !rankFilter.has(m.rank.id))) return false;
        if (debouncedSearch) {
            const s = debouncedSearch.toLowerCase();
            // Every picker's search reads the shown name and the RSI handle only, never the rank or a specialty. The Rank
            // filter is the way to pick by rank.
            if (!nameOrHandleMatches(m, s)) return false;
        }
        return true;
    }, [unitFilter, rankFilter, debouncedSearch]);

    const compareMembers = useCallback((a: User, b: User): number => {
        if (sortMode === 'match' && matchKeywordLower) {
            const am = memberHasMatch(a) ? 0 : 1;
            const bm = memberHasMatch(b) ? 0 : 1;
            if (am !== bm) return am - bm;
        }
        if (sortMode === 'name') {
            return a.name.localeCompare(b.name);
        }
        // 'rank' (and tail-break for 'match'): rank sortOrder ascending, then name
        const ra = a.rank?.sortOrder ?? 9999;
        const rb = b.rank?.sortOrder ?? 9999;
        if (ra !== rb) return ra - rb;
        return a.name.localeCompare(b.name);
    }, [sortMode, matchKeywordLower, memberHasMatch]);

    // Excluded members are removed before any grouping or counting, so the header
    // count and the off-duty tally both reflect what is actually selectable.
    const selectableMembers = useMemo(
        () => (excludeIds && excludeIds.size > 0 ? members.filter(m => !excludeIds.has(m.id)) : members),
        [members, excludeIds],
    );

    // "On duty" is a LIVE shift. A lapsed row is on the board so Dispatch can see why, but it is
    // not on duty and must not be offered as such. The roster's dual-written `isDuty` flag is
    // NEVER consulted: the board reaches every dispatch-class viewer, so an empty shifts list
    // means nobody is up (or the org does not run shifts), or that the board could not be read
    // (`dutyUnread`, said in words) — never "not loaded". The flag can say neither lapsed nor
    // mode off, and reading it would offer somebody the board says is not.
    const isOnDuty = useCallback((m: User): boolean => isWireLive(shiftFor(m.id), now), [shiftFor, now]);

    const onDutyMembers = useMemo(
        () => selectableMembers.filter(m => (groupByDuty ? isOnDuty(m) : true) && matches(m)).sort(compareMembers),
        [selectableMembers, groupByDuty, isOnDuty, matches, compareMembers],
    );
    const offDutyMembers = useMemo(
        () => (groupByDuty ? selectableMembers.filter(m => !isOnDuty(m) && matches(m)).sort(compareMembers) : []),
        [selectableMembers, groupByDuty, isOnDuty, matches, compareMembers],
    );
    // `bring-on`: a row whose press is running or was refused stays listed whatever the search or filter (above the matches),
    // so its answer is always said on its row, even after the dispatcher has searched on for the next member.
    const pinnedOffDuty = useMemo(() => {
        if (offDutyMode !== 'bring-on' || !groupByDuty || (pendingBringOn.size === 0 && bringOnRefusals.size === 0)) return [];
        return selectableMembers
            .filter(m => (pendingBringOn.has(m.id) || bringOnRefusals.has(m.id)) && !isOnDuty(m))
            .sort(compareMembers);
    }, [offDutyMode, groupByDuty, pendingBringOn, bringOnRefusals, selectableMembers, isOnDuty, compareMembers]);

    const toggleUnitFilter = useCallback((id: number) => {
        setUnitFilter(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    }, []);
    const toggleRankFilter = useCallback((id: number) => {
        setRankFilter(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    }, []);

    const handleRowClick = useCallback(async (member: User) => {
        if (!onToggle || pendingToggle.has(member.id)) return;
        const currentlyAssigned = assignedIds.has(member.id);
        setPendingToggle(prev => new Set(prev).add(member.id));
        try {
            await onToggle(member.id, currentlyAssigned);
        } finally {
            setPendingToggle(prev => {
                const next = new Set(prev);
                next.delete(member.id);
                return next;
            });
        }
    }, [pendingToggle, assignedIds, onToggle]);

    // One ask in flight per row; the parent's promise decides when the row settles. The
    // refusal is the parent's to show (it owns the toast), the same split as onToggle.
    const handleAsk = useCallback(async (member: User) => {
        if (!onAsk || pendingAsk.has(member.id)) return;
        setPendingAsk(prev => new Set(prev).add(member.id));
        try {
            await onAsk(member.id);
        } finally {
            setPendingAsk(prev => {
                const next = new Set(prev);
                next.delete(member.id);
                return next;
            });
        }
    }, [pendingAsk, onAsk]);

    // One press, one `duty:bring_on`. A refusal is said on the row (the Bring on stays, and keeps the focus); a member brought
    // on reads ON DUTY until the board lands and moves them to the on-duty list, and the search takes the focus from the
    // Bring on that gave way (its words selected), so the next member is typed at once.
    const handleBringOn = useCallback(async (member: User, button: HTMLElement | null) => {
        if (!onBringOn || pendingBringOn.has(member.id) || broughtOnIds.has(member.id)) return;
        setPendingBringOn(prev => new Set(prev).add(member.id));
        setBringOnRefusals(prev => {
            if (!prev.has(member.id)) return prev;
            const next = new Map(prev);
            next.delete(member.id);
            return next;
        });
        let refusal: string | null;
        try {
            refusal = await onBringOn(member.id);
        } catch {
            refusal = BRING_ON_FALLBACK;
        }
        setPendingBringOn(prev => {
            const next = new Set(prev);
            next.delete(member.id);
            return next;
        });
        if (refusal !== null) {
            setBringOnRefusals(prev => new Map(prev).set(member.id, refusal));
            return;
        }
        setBroughtOnIds(prev => new Set(prev).add(member.id));
        // Only while the focus is still on that Bring on or has fallen to the page: a viewer who moved on keeps their place.
        const active = document.activeElement;
        if (active === null || active === document.body || active === button) {
            searchRef.current?.focus();
            searchRef.current?.select();
        }
    }, [onBringOn, pendingBringOn, broughtOnIds]);

    // Auto-expand the off-duty section when there are no on-duty matches
    // but off-duty members exist that DO match. Without this, dispatchers
    // hit the "no on-duty members match" empty state and have to discover
    // the off-duty toggle themselves. We only auto-expand once: if the
    // user has manually toggled the section, their preference sticks.
    // Done as a during-render state sync (React-sanctioned) rather than an
    // effect: when the auto-expand condition transitions to true we flip the
    // section open, matching the old effect's behavior with no extra paint.
    const shouldAutoExpand = offDutyMode !== 'hidden' && !hasUserToggledOffDuty && onDutyMembers.length === 0 && offDutyMembers.length > 0 && !showOffDuty;
    // Seeded false (not the live value) so a true condition on the FIRST render
    // still fires the auto-expand — the original effect ran on mount too.
    const [prevShouldAutoExpand, setPrevShouldAutoExpand] = useState(false);
    if (shouldAutoExpand !== prevShouldAutoExpand) {
        setPrevShouldAutoExpand(shouldAutoExpand);
        if (shouldAutoExpand) {
            setShowOffDuty(true);
        }
    }

    // -- Keyboard nav: '/' focuses search, 'Esc' clears search and blurs --
    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
                e.preventDefault();
                searchRef.current?.focus();
            } else if (e.key === 'Escape' && document.activeElement === searchRef.current) {
                // An Esc that clears a search is the picker's, so the dialog around it stays open (a prevented keydown
                // never reaches the dialog's cancel); an Esc in an empty search still closes the dialog.
                if ((searchRef.current?.value ?? '') !== '') e.preventDefault();
                setSearchTerm('');
                searchRef.current?.blur();
            }
        };
        document.addEventListener('keydown', handler);
        return () => document.removeEventListener('keydown', handler);
    }, []);

    // Zero when flat, which removes the off-duty expander entirely (its rows are
    // OffDutyRow and therefore not selectable, so it has no meaning in flat mode).
    // Counted off selectableMembers so an excluded member is not advertised as
    // available to find.
    const totalOffDuty = groupByDuty ? selectableMembers.filter(m => !isOnDuty(m)).length : 0;
    const hasActiveFilter = !!debouncedSearch || unitFilter.size > 0 || rankFilter.size > 0;
    // The whole off-duty block, gated once: `hidden` never offers it, whatever the count. `bring-on` with nothing else to
    // offer stays shut while the board could not be read: nobody under it may be called off duty.
    const bringOnOnly = offDutyMode === 'bring-on' && !onAsk;
    const showOffDutySection = offDutyMode !== 'hidden' && totalOffDuty > 0 && !(bringOnOnly && dutyUnread);
    // The matches are drawn once a search or filter asks, or from the start where the off-duty rows are the dialog's job
    // (`listOffDuty`, which draws the first OFF_DUTY_SHOWN of them).
    const offDutyDrawn = listOffDuty || hasActiveFilter;
    const shownOffDuty = listOffDuty ? offDutyMembers.slice(0, OFF_DUTY_SHOWN) : offDutyMembers;
    // The pinned rows the drawn matches do not already hold (all of them while no search or filter draws any).
    const drawnMatchIds = new Set(offDutyDrawn ? shownOffDuty.map(m => m.id) : []);
    const pinnedExtra = pinnedOffDuty.filter(m => !drawnMatchIds.has(m.id));
    const matchIds = new Set(offDutyMembers.map(m => m.id));
    const listedOffDuty = offDutyMembers.length + (offDutyDrawn ? pinnedOffDuty.filter(m => !matchIds.has(m.id)).length : 0);
    // `listOffDuty` opens a full off-duty list: open, the two lists share the picker's height (each its own scroll), so the
    // on-duty read is never pressed to a sliver. Elsewhere, and collapsed, the section is its header and a bounded list.
    const offDutySharesHeight = listOffDuty && showOffDuty;

    const renderOffDutyRow = (member: User) => (offDutyMode === 'bring-on' ? (
        <BringOnRow
            key={member.id}
            member={member}
            onCrew={assignedIds.has(member.id)}
            broughtOn={broughtOnIds.has(member.id)}
            pending={pendingBringOn.has(member.id)}
            refusal={bringOnRefusals.get(member.id) ?? null}
            offersBringOn={!!onBringOn && !dutyUnread && (mayBringOn ? mayBringOn(member) : true)}
            dutyUnread={dutyUnread}
            onBringOn={(button) => { void handleBringOn(member, button); }}
            ask={onAsk ? {
                asked: askedIds?.has(member.id) ?? false,
                pending: pendingAsk.has(member.id),
                onAsk: () => { void handleAsk(member); },
            } : null}
        />
    ) : offDutyMode === 'ask' ? (
        <AskRow
            key={member.id}
            member={member}
            onCrew={assignedIds.has(member.id)}
            asked={askedIds?.has(member.id) ?? false}
            pending={pendingAsk.has(member.id)}
            dutyUnread={dutyUnread}
            onAsk={() => { void handleAsk(member); }}
        />
    ) : (
        <OffDutyRow key={member.id} member={member} />
    ));

    return (
        <div className="flex flex-col h-full min-h-0">
            {/* Toolbar: search + filter chips + sort */}
            <div className="px-4 pt-3 pb-2 space-y-2 border-b border-line">
                <div className="relative">
                    <i className="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-faint text-xs"></i>
                    <input
                        ref={searchRef}
                        type="search"
                        {...(searchTerm.trim() !== '' ? nameMark() : {})}
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        placeholder="Search by name or handle…"
                        className="w-full bg-well border border-line rounded-lg pl-9 pr-3 py-2 text-sm text-ink placeholder:text-mute focus:ring-1 focus:ring-accent-line focus:border-accent-line outline-hidden"
                    />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <FilterPopover
                        label="Unit"
                        icon="fa-people-group"
                        options={units.map(u => ({ id: u.id, name: u.name }))}
                        selected={unitFilter}
                        onToggle={toggleUnitFilter}
                        onClear={() => setUnitFilter(new Set())}
                    />
                    <FilterPopover
                        label="Rank"
                        icon="fa-medal"
                        options={sortedRanks.map(r => ({ id: r.id, name: r.name }))}
                        selected={rankFilter}
                        onToggle={toggleRankFilter}
                        onClear={() => setRankFilter(new Set())}
                    />
                    {/* Sort segmented control */}
                    <div className="flex bg-well rounded-lg border border-line p-0.5">
                        {matchKeyword && (
                            <button
                                type="button"
                                onClick={() => setSortMode('match')}
                                aria-pressed={sortMode === 'match'}
                                title={`Surface members whose specialisations match "${matchKeyword}"`}
                                className={`px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider transition-all ${sortMode === 'match' ? SORT_ON : SORT_OFF}`}
                            >
                                <i className="fa-solid fa-bullseye mr-1"></i>Match
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => setSortMode('rank')}
                            aria-pressed={sortMode === 'rank'}
                            className={`px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider transition-all ${sortMode === 'rank' ? SORT_ON : SORT_OFF}`}
                        >
                            Rank
                        </button>
                        <button
                            type="button"
                            onClick={() => setSortMode('name')}
                            aria-pressed={sortMode === 'name'}
                            className={`px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider transition-all ${sortMode === 'name' ? SORT_ON : SORT_OFF}`}
                        >
                            Name
                        </button>
                    </div>
                </div>
                <div className="text-[10px] text-mute font-mono uppercase tracking-widest">
                    {noRoster ? null : dutyUnread ? "Duty couldn't be read" : (
                        <>
                            {onDutyMembers.length}{groupByDuty ? ' on duty' : ` ${onDutyMembers.length === 1 ? 'member' : 'members'}`}
                            {(unitFilter.size > 0 || rankFilter.size > 0 || debouncedSearch) && ` matching`}
                        </>
                    )}
                </div>
            </div>

            {/* On-duty list: owns its own scroll container so VirtualizedList's
                tall inner div doesn't push the off-duty toggle below the fold. */}
            <div id="member-picker-list" className="flex-1 min-h-0 overflow-y-auto custom-scrollbar relative">
                {onDutyMembers.length > 0 ? (
                    <VirtualizedList<User>
                        items={onDutyMembers}
                        itemHeight={56}
                        scrollContainerId="member-picker-list"
                        renderItem={(member) => (
                            <MemberRow
                                member={member}
                                shift={groupByDuty ? shiftFor(member.id) : null}
                                now={now}
                                isAssigned={assignedIds.has(member.id)}
                                isPending={pendingToggle.has(member.id)}
                                onClick={onToggle ? () => { void handleRowClick(member); } : undefined}
                            />
                        )}
                    />
                ) : noRoster ? (
                    <div className="px-4 py-4"><MemberPickEmpty testId="member-picker-unread" /></div>
                ) : dutyUnread ? (
                    <div role="status" className="flex flex-col items-center gap-3 px-6 py-8 text-center" data-testid="member-picker-duty-unread">
                        <h3 className="m-0 text-sm font-bold text-ink">Duty couldn&apos;t be read.</h3>
                        <ActionButton variant="ghost" size="sm" onClick={() => { void refreshDuty(); }}>Try again</ActionButton>
                    </div>
                ) : (
                    /* Flow layout (not absolute) so the empty state contributes
                       intrinsic height, keeping the off-duty section reachable
                       in tight viewports rather than being squeezed by an
                       absolutely-positioned overlay that fills its flex parent. */
                    <div className="flex items-center justify-center px-6 py-8">
                        <div className="p-6 text-center">
                            <i className="fa-solid fa-user-slash text-2xl text-faint mb-3" aria-hidden="true" />
                            <h3 className="text-sm font-bold text-ink mb-1">No on-duty members match</h3>
                            <p className="text-sm text-mute max-w-md mx-auto">
                                {hasActiveFilter ? (showOffDutySection ? 'Try clearing filters or expanding to off-duty.' : 'Try clearing filters.') : 'No members are currently on duty.'}
                            </p>
                        </div>
                    </div>
                )}
            </div>

            {/* Off-duty section: lifted out of the on-duty scroll container so
                the toggle button stays clickable regardless of on-duty list
                length. When expanded, off-duty has its own scroll region: bounded,
                or sharing the height with the on-duty list under `listOffDuty`. */}
            {showOffDutySection && (
                <div className={`${offDutySharesHeight ? 'flex min-h-0 flex-1 flex-col' : 'shrink-0'} border-t border-line`} data-testid="off-duty-section">
                    <button
                        type="button"
                        onClick={() => { setShowOffDuty(s => !s); setHasUserToggledOffDuty(true); }}
                        aria-expanded={showOffDuty}
                        className="w-full flex items-center justify-between px-4 py-3 text-[11px] font-bold uppercase tracking-widest text-mute hover:text-ink hover:bg-panel-2 transition-colors"
                    >
                        <span>
                            <i className={`fa-solid fa-chevron-${showOffDuty ? 'up' : 'down'} mr-2 text-[9px]`}></i>
                            {dutyUnread ? 'Members' : 'Off Duty'} ({listedOffDuty}{listedOffDuty !== totalOffDuty ? ` of ${totalOffDuty}` : ''})
                        </span>
                    </button>
                    {showOffDuty && (
                        <div className={`${offDutySharesHeight ? 'min-h-0 flex-1' : 'max-h-64'} overflow-y-auto custom-scrollbar border-t border-line-2`} data-testid="off-duty-list">
                            {pinnedExtra.map(renderOffDutyRow)}
                            {!offDutyDrawn ? (
                                /* Off-duty list is gated on an active search/filter so a
                                   500-member org doesn't dump 495 names into the scroll
                                   region. Dispatchers typically know who they're looking
                                   for, and search is faster than
                                   scanning a wall of names. */
                                <div className="px-4 py-6 text-center">
                                    <i className="fa-solid fa-magnifying-glass text-2xl text-faint mb-2"></i>
                                    <p className="text-[11px] text-mute leading-relaxed">
                                        Use the search box or filter chips above to find
                                        specific {dutyUnread ? 'members from the' : 'off-duty members from the'} {totalOffDuty} available.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={() => searchRef.current?.focus()}
                                        className="mt-2 text-[10px] font-bold text-accent hover:text-accent-hover uppercase tracking-widest"
                                    >
                                        Focus search
                                    </button>
                                </div>
                            ) : shownOffDuty.length > 0 ? (
                                <>
                                    {shownOffDuty.map(renderOffDutyRow)}
                                    {offDutyMembers.length > shownOffDuty.length && (
                                        <p className="m-0 px-4 py-3 text-[12px] text-mute" data-testid="off-duty-more">
                                            {`Showing ${shownOffDuty.length} of ${offDutyMembers.length}. Type more of a name to narrow it.`}
                                        </p>
                                    )}
                                </>
                            ) : (
                                <p className="text-[11px] text-faint italic px-4 py-3">{dutyUnread ? 'No members match the current filters.' : 'No off-duty members match the current filters.'}</p>
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

// -- On-duty row -- The person is the member chip with no link: the row's click is the
// assignment, so the chip inside an option is text, never a second control.
interface MemberRowProps {
    member: User;
    /** The live shift for the pip (dispatch shape); null in the flat layout, where duty is not the axis. */
    shift: DutyShiftWire | null;
    now: number;
    isAssigned: boolean;
    isPending: boolean;
    /** Absent: the row is read, not an option (no click, no mark). */
    onClick?: () => void;
}

/** The chip's second line in a picker: the rank, then up to two specialisation marks. */
const PickerMeta: React.FC<{ member: User }> = ({ member }) => (
    <span className="flex items-center gap-2 uppercase tracking-widest">
        <span className="truncate">{member.rank?.name || 'Operative'}</span>
        {member.specializations && member.specializations.length > 0 && (
            <span className="flex items-center gap-1.5 truncate">
                {member.specializations.slice(0, 2).map(spec => (
                    <span key={spec.id} className="flex items-center gap-1" title={spec.name}>
                        <AwardIcon imageUrl={spec.imageUrl} icon={spec.icon} fallbackIcon="fa-solid fa-star" className="w-3 h-3" alt={spec.name} />
                    </span>
                ))}
            </span>
        )}
    </span>
);

const MemberRow: React.FC<MemberRowProps> = ({ member, shift, now, isAssigned, isPending, onClick }) => (
    <div
        role={onClick ? 'option' : undefined}
        aria-selected={onClick ? isAssigned : undefined}
        onClick={onClick}
        data-testid={onClick ? undefined : 'on-duty-row'}
        className={`flex items-center justify-between h-full px-4 border-b transition-colors ${
            !onClick
                ? 'border-line-2'
                : isAssigned
                    ? 'cursor-pointer bg-accent-soft border-accent-line'
                    : 'cursor-pointer border-line-2 hover:bg-panel-2'
        }`}
    >
        <div className="flex items-center gap-3 min-w-0 flex-1">
            <MemberChip
                person={toChipData(member)}
                density="row"
                link="none"
                peek={false}
                shift={shift}
                now={now}
                meta={<PickerMeta member={member} />}
                className="flex-1"
            />
        </div>
        {onClick && <div className="flex items-center gap-2 shrink-0">
            <div className="w-6 flex justify-center">
                {isPending ? (
                    <i className="fa-solid fa-circle-notch animate-spin text-accent text-xs"></i>
                ) : isAssigned ? (
                    <i className="fa-solid fa-check text-accent text-sm"></i>
                ) : (
                    <i className="fa-solid fa-plus text-faint text-xs"></i>
                )}
            </div>
        </div>}
    </div>
);

// -- Off-duty row with the ask: a request to the member, never an assignment -- The row is
// not an option (nothing here selects them); the one control is the Ask, and it is gone
// once the ask is out (ASKED) or moot (ON CREW — a responder whose shift ended).
interface AskRowProps {
    member: User;
    onCrew: boolean;
    asked: boolean;
    pending: boolean;
    /** The board could not be read: the row does not say the member is off duty. */
    dutyUnread: boolean;
    onAsk: () => void;
}

const AskRow: React.FC<AskRowProps> = ({ member, onCrew, asked, pending, dutyUnread, onAsk }) => (
    <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-line-2" data-testid="ask-row">
        <div className="flex items-center gap-3 min-w-0 flex-1">
            <MemberChip
                person={toChipData(member)}
                density="row"
                link="none"
                peek={false}
                shift={null}
                meta={dutyUnread ? member.rank?.name || 'Operative' : `${member.rank?.name || 'Operative'} · Off duty`}
                className="flex-1"
            />
        </div>
        {onCrew ? (
            <MonoLabel size="xs" tone="mute">ON CREW</MonoLabel>
        ) : asked ? (
            <MonoLabel size="xs" tone="ok">ASKED</MonoLabel>
        ) : (
            <ActionButton size="sm" loading={pending} onClick={onAsk} aria-label={`Ask ${member.name}`}>Ask</ActionButton>
        )}
    </div>
);

// -- Off-duty row with the Bring on: a shift started for the member, one press one member -- The row is not an option. Its
// Bring on goes once the member is on (ON DUTY, until the board moves them up) or on the crew (ON CREW); a refusal is
// said under the name in the server's words and the Bring on stays. The Ask rides beside it where the parent passes one
// (the Crew dialog).
interface BringOnRowProps {
    member: User;
    onCrew: boolean;
    broughtOn: boolean;
    pending: boolean;
    refusal: string | null;
    /** Whether this row carries the Bring on at all (hidden, never greyed). */
    offersBringOn: boolean;
    dutyUnread: boolean;
    /** The pressed Bring on, so the focus can move on from it once it gives way. */
    onBringOn: (button: HTMLElement) => void;
    ask: { asked: boolean; pending: boolean; onAsk: () => void } | null;
}

/** The kit button's spinner, for a Bring on that stays focusable while it runs (ActionButton's `loading` disables). */
const BRING_ON_SPINNER = <span className="inline-block size-[11px] rounded-full border-2 border-current border-t-transparent animate-spin" />;

const BringOnRow: React.FC<BringOnRowProps> = ({ member, onCrew, broughtOn, pending, refusal, offersBringOn, dutyUnread, onBringOn, ask }) => (
    <div className="flex flex-col gap-1 px-4 py-2 border-b border-line-2" data-testid="bring-on-row">
        <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0 flex-1">
                <MemberChip
                    person={toChipData(member)}
                    density="row"
                    link="none"
                    peek={false}
                    shift={null}
                    meta={dutyUnread ? member.rank?.name || 'Operative' : `${member.rank?.name || 'Operative'} · Off duty`}
                    className="flex-1"
                />
            </div>
            {onCrew ? (
                <MonoLabel size="xs" tone="mute">ON CREW</MonoLabel>
            ) : (
                <div className="flex items-center gap-2 shrink-0">
                    {broughtOn ? (
                        <MonoLabel size="xs" tone="ok" data-testid="brought-on">ON DUTY</MonoLabel>
                    ) : offersBringOn ? (
                        // aria-disabled, not disabled, while it runs: a disabled button drops the keyboard's focus to the page.
                        <ActionButton
                            size="sm"
                            variant="primary"
                            icon={pending ? BRING_ON_SPINNER : undefined}
                            aria-busy={pending || undefined}
                            aria-disabled={pending || undefined}
                            className={pending ? 'opacity-50 cursor-wait' : undefined}
                            onClick={(e) => onBringOn(e.currentTarget)}
                            aria-label={`Bring ${member.name} on duty`}
                        >
                            Bring on
                        </ActionButton>
                    ) : null}
                    {ask && !broughtOn && (ask.asked ? (
                        <MonoLabel size="xs" tone="ok">ASKED</MonoLabel>
                    ) : (
                        <ActionButton size="sm" loading={ask.pending} onClick={ask.onAsk} aria-label={`Ask ${member.name}`}>Ask</ActionButton>
                    ))}
                </div>
            )}
        </div>
        {refusal && !broughtOn && (
            <p role="alert" className="m-0 text-[12px] text-risk" data-testid="bring-on-refusal">{refusal}</p>
        )}
    </div>
);

// -- Off-duty row (compact, greyed; not selectable and not a control) --
// Greyed by the recede (.6 on dark, lifted to .9 on hover; none on light, where the rank under the name falls under 3:1 at .6).
// The section's own heading says Off Duty, so the state never rests on the dim.
const OffDutyRow: React.FC<{ member: User }> = ({ member }) => (
    <div className="flex items-center justify-between px-4 py-2 border-b border-line-2 opacity-(--sf-recede) hover:opacity-[max(0.9,var(--sf-recede))] transition-opacity" data-testid="off-duty-row">
        <div className="flex items-center gap-3 min-w-0 flex-1">
            <MemberChip
                person={toChipData(member)}
                density="row"
                link="none"
                peek={false}
                shift={null}
                meta={member.rank?.name || 'Operative'}
                className="flex-1"
            />
        </div>
    </div>
);

export default MemberPicker;
