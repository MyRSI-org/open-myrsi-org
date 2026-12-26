import React, { useMemo, useState, useCallback } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useMembers } from '../../../contexts/MembersContext';
import { OrganizationalUnit } from '../../../types';
import { buildUnitTree, type UnitNode } from '../../../lib/unitTree';
import { useNavActions } from '../../../contexts/useNavActions';
import { MetaFacts } from '../../shared/nav/TabModuleNav';
import ModuleHeader from '../../shared/ui/surface/ModuleHeader';
import ActionButton from '../../shared/ui/surface/ActionButton';
import Chip from '../../shared/ui/surface/Chip';
import FilterBar from '../../shared/ui/surface/FilterBar';
import MemberChip from '../../shared/ui/surface/MemberChip';
import { KIT_FOCUS, grouped, nounFor } from '../../shared/ui/surface/filterKit';
import { cx } from '../../shared/ui/surface/cx';
import { rosterUnread } from '../../shared/rosterUnread';
import { FOCUS_TO_HEADING } from '../../shared/focusHome';
import PageBody from '../../shared/ui/surface/PageBody';

// Org chart view. Renders the unit hierarchy as a connected tree: indentation and L-shaped connector lines (├ / └), a rail in
// its tier's hue on each row, collapsible subtrees. The indent stays at ~20px a level so even a deeply nested org never scrolls
// sideways on a narrow screen; long names truncate inside their row. The kit's module header names the page as the sidebar and
// the app bar do (Org Chart), its figures the header's facts; the kit filter bar searches, and opens or folds the whole tree.

const OrganisationView: React.FC = () => {
    const { units, unitsLanded, members, usersMeta, rosterState, refreshRoster } = useMembers();
    // No roster read: no unit's tally is known, so none is drawn.
    const tally = !rosterUnread(rosterState, members.length);
    const { currentUser, hasPermission } = useAuth();
    const { viewUnitDetail } = useNavActions();
    const [search, setSearch] = useState('');
    const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());

    const canViewAll = hasPermission('units:view_all');
    const myUnitId = currentUser?.unit?.id ?? null;

    const memberCounts = useMemo(() => {
        const map = new Map<number, number>();
        for (const m of members) {
            if (m.unit?.id != null) map.set(m.unit.id, (map.get(m.unit.id) || 0) + 1);
        }
        return map;
    }, [members]);

    const tree = useMemo(() => buildUnitTree(units), [units]);

    // Subtree member tally: recursive sum of self + descendants. Cached once
    // per tree build so each render of the chart doesn't re-walk the forest.
    const subtreeCounts = useMemo(() => {
        const map = new Map<number, number>();
        const visit = (node: UnitNode): number => {
            const own = memberCounts.get(node.id) || 0;
            const sub = node.children.reduce((acc, c) => acc + visit(c), 0);
            const total = own + sub;
            map.set(node.id, total);
            return total;
        };
        tree.forEach(visit);
        return map;
    }, [tree, memberCounts]);

    const restrictedUnits = useMemo(() => units.filter((u) => u.isRestricted).length, [units]);

    const term = search.trim().toLowerCase();
    const matches = useCallback(
        (u: OrganizationalUnit) => u.name.toLowerCase().includes(term) || (u.motto || '').toLowerCase().includes(term),
        [term],
    );

    // Search-aware filter: a node passes if it matches OR any descendant does.
    // Ancestors of a match stay visible so the path to the match is legible.
    const filterTree = useMemo(() => {
        if (!term) return tree;

        const filterNode = (node: UnitNode): UnitNode | null => {
            const filteredChildren = node.children.map(filterNode).filter(Boolean) as UnitNode[];
            if (matches(node) || filteredChildren.length > 0) {
                return { ...node, children: filteredChildren };
            }
            return null;
        };

        return tree.map(filterNode).filter(Boolean) as UnitNode[];
    }, [tree, term, matches]);

    // Searching auto-expands so the matched path is visible without the user
    // having to manually open every ancestor.
    const effectiveCollapsed = term ? EMPTY_SET : collapsed;

    const toggleCollapsed = useCallback((id: number) => {
        setCollapsed(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    const expandAll = useCallback(() => setCollapsed(new Set()), []);
    const collapseAll = useCallback(() => {
        const all = new Set<number>();
        const visit = (node: UnitNode) => {
            if (node.children.length > 0) all.add(node.id);
            node.children.forEach(visit);
        };
        tree.forEach(visit);
        setCollapsed(all);
    }, [tree]);

    // Every unit opens its page, a restricted one included: the page is the gate (the server's resolveUnitAccess admits
    // a member, the lead wherever they sit, and units:view_all).
    const handleNodeClick = (unit: OrganizationalUnit) => viewUnitDetail(unit.id);

    const foldable = tree.some((n) => n.children.length > 0);
    const people = `${grouped(members.length)}${usersMeta?.saturated ? '+' : ''}`;

    return (
        <div className="h-full flex flex-col overflow-hidden">
            <ModuleHeader
                icon="fa-sitemap"
                title="Org chart"
                sections={[]}
                sectionsLabel="Org chart"
                meta={units.length > 0 ? (
                    <MetaFacts parts={[
                        `${grouped(units.length)} ${nounFor(units.length, 'units', 'unit')}`,
                        members.length > 0 && `${people} personnel`,
                        restrictedUnits > 0 && `${grouped(restrictedUnits)} restricted`,
                    ]} />
                ) : undefined}
            />

            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden" data-page-scroll="">
                <PageBody className="flex flex-col gap-4 py-5 md:py-6">
                    {units.length > 0 && (
                        <FilterBar
                            label="Search the org chart"
                            search={{ value: search, onChange: setSearch, placeholder: 'Unit name or motto', label: 'Search units' }}
                            count={{ shown: term ? units.filter(matches).length : units.length, total: units.length, noun: 'units', nounOne: 'unit', narrowedOnly: true }}
                            // A search opens every path to a match, so there is nothing to open or fold while one is on.
                            view={foldable && !term ? (
                                <div className="flex items-center gap-2">
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-angles-down text-[11px]" aria-hidden="true" />} onClick={expandAll}>Expand</ActionButton>
                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-angles-up text-[11px]" aria-hidden="true" />} onClick={collapseAll}>Collapse</ActionButton>
                                </div>
                            ) : undefined}
                            onClearAll={() => setSearch('')}
                        />
                    )}

                    {!unitsLanded ? (
                        // Units no read has carried are not "none" (a failed list is left off the answer).
                        <div ref={FOCUS_TO_HEADING} role="status" className="flex flex-col items-center gap-2 rounded-[12px] border border-line bg-panel px-6 py-12 text-center" data-testid="org-chart-unread">
                            <p className="text-[13px] text-ink-2">Units couldn&apos;t be read.</p>
                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void refreshRoster(); }}>Try again</ActionButton>
                        </div>
                    ) : filterTree.length === 0 ? (
                        <div ref={FOCUS_TO_HEADING} className="flex flex-col items-center gap-2 rounded-[12px] border border-line bg-panel px-6 py-12 text-center" data-testid="org-chart-empty">
                            <p className="text-[13px] text-ink-2">{term ? 'No unit matches that search.' : 'No units yet.'}</p>
                            {term && <ActionButton variant="link" size="sm" onClick={() => setSearch('')}>Clear the search</ActionButton>}
                        </div>
                    ) : (
                        <ul aria-label="Units" className="m-0 flex list-none flex-col gap-3 p-0">
                            {filterTree.map((node) => (
                                <UnitTreeBranch
                                    key={node.id}
                                    node={node}
                                    depth={0}
                                    memberCounts={memberCounts}
                                    subtreeCounts={subtreeCounts}
                                    tally={tally}
                                    myUnitId={myUnitId}
                                    canViewAll={canViewAll}
                                    collapsed={effectiveCollapsed}
                                    onToggle={toggleCollapsed}
                                    onClick={handleNodeClick}
                                />
                            ))}
                        </ul>
                    )}
                </PageBody>
            </div>
        </div>
    );
};

const EMPTY_SET: ReadonlySet<number> = new Set();

interface UnitTreeBranchProps {
    node: UnitNode;
    depth: number;
    /** The last of its parent's children (its trunk stops at its own row). */
    isLast?: boolean;
    memberCounts: Map<number, number>;
    subtreeCounts: Map<number, number>;
    /** The roster was read: without it a unit's figures are not drawn. */
    tally: boolean;
    myUnitId: number | null;
    canViewAll: boolean;
    collapsed: ReadonlySet<number>;
    onToggle: (id: number) => void;
    onClick: (unit: OrganizationalUnit) => void;
}

// The tier's hue, by depth (capped at the last): the rail down a row's left edge and nothing else, so the eye can follow the
// vertical bands on a deep tree.
const RAIL = ['border-l-accent', 'border-l-info', 'border-l-ok', 'border-l-warn', 'border-l-alert'] as const;

const UnitTreeBranch: React.FC<UnitTreeBranchProps> = ({
    node, depth, isLast = false, memberCounts, subtreeCounts, tally, myUnitId, canViewAll, collapsed, onToggle, onClick,
}) => {
    const { memberById } = useMembers();
    const isMember = node.id === myUnitId;
    const restricted = !!node.isRestricted && !isMember && !canViewAll;
    const ownCount = memberCounts.get(node.id) || 0;
    const subtreeTotal = subtreeCounts.get(node.id) || 0;
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsed.has(node.id);
    const below = hasChildren && subtreeTotal !== ownCount;

    return (
        <li className={cx('relative', depth > 0 && 'pl-[20px] pt-3 sm:pl-[24px]')}>
            {/* A child draws its own L: the trunk down from its parent's chevron column and the stub into its own, at the middle
                of its 60px row under the 12px gap (42px). The last child's trunk stops there, so it never dangles past the leaf. */}
            {depth > 0 && (
                <>
                    <span aria-hidden="true" className="absolute left-[10px] top-0 w-px bg-line-strong sm:left-[12px]" style={{ height: isLast ? '42px' : '100%' }} />
                    <span aria-hidden="true" className="absolute left-[10px] top-[42px] h-px w-[10px] bg-line-strong sm:left-[12px] sm:w-[12px]" />
                </>
            )}
            {/* Row: chevron column + card. The card's height is the connector's anchor. */}
            <div className="flex items-stretch gap-1.5 sm:gap-2">
                {/* Chevron rail. Always the same width so connector geometry stays stable
                    whether or not this node has children. */}
                {hasChildren ? (
                    <button
                        type="button"
                        onClick={() => onToggle(node.id)}
                        aria-label={isCollapsed ? `Expand ${node.name}` : `Collapse ${node.name}`}
                        aria-expanded={!isCollapsed}
                        className={cx('flex w-5 shrink-0 items-center justify-center self-stretch rounded-md text-mute transition-colors duration-150 hover:text-ink sm:w-6', KIT_FOCUS)}
                    >
                        <i aria-hidden="true" className={cx('fa-solid text-[10px]', isCollapsed ? 'fa-chevron-right' : 'fa-chevron-down')} />
                    </button>
                ) : <span aria-hidden="true" className="w-5 shrink-0 sm:w-6" />}

                {/* Card */}
                <button
                    type="button"
                    onClick={() => onClick(node)}
                    data-unit-row={node.id}
                    className={cx(
                        'group/row flex min-h-[60px] min-w-0 flex-1 items-center gap-3 rounded-[11px] border border-l-[3px] border-line bg-panel py-2.5 pl-3 pr-3.5 text-left transition-colors duration-150 hover:border-y-line-strong hover:border-r-line-strong hover:bg-panel-2',
                        RAIL[Math.min(depth, RAIL.length - 1)],
                        KIT_FOCUS,
                    )}
                >
                    {/* Logo */}
                    <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-[9px] border border-line bg-well sm:size-10">
                        {node.logoUrl
                            ? <img src={node.logoUrl} className="size-full object-cover" alt="" />
                            : <i aria-hidden="true" className={cx('fa-solid fa-shield-halved', isMember ? 'text-accent' : 'text-dim')} />}
                    </span>

                    {/* Identity */}
                    <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className={cx('truncate text-[14px] font-semibold', restricted ? 'text-mute' : 'text-ink')}>{node.name}</span>
                            {isMember && <Chip tone="accent" size="sm">Your unit</Chip>}
                            {restricted && (
                                <Chip tone="warn" size="sm"><i aria-hidden="true" className="fa-solid fa-lock mr-1 text-[8px]" />Restricted</Chip>
                            )}
                        </span>
                        {node.motto && <span className="mt-0.5 block truncate text-[12px] text-mute">{node.motto}</span>}
                    </span>

                    {/* Right metadata. Hides on the narrowest layouts so the
                        card title can claim the row. */}
                    <span className="hidden shrink-0 items-center gap-3 font-mono text-[11px] tabular-nums text-mute sm:flex">
                        {/* The lead from the roster (memberById): the units read carries no leader
                            embed, so `node.leader` was never set and this line never drew. Inside
                            the row's button the chip is text, not a second control. */}
                        {typeof node.leaderId === 'number' && memberById.has(node.leaderId) && (
                            <span className="hidden min-w-0 max-w-[180px] items-center md:flex">
                                <MemberChip userId={node.leaderId} density="inline" link="none" peek={false} />
                            </span>
                        )}
                        {tally && <span
                            className="flex items-center gap-1.5"
                            title={below ? `${ownCount} direct, ${subtreeTotal} including sub-units` : `${ownCount} ${nounFor(ownCount, 'members', 'member')}`}
                        >
                            <i aria-hidden="true" className="fa-solid fa-users text-[9px] text-dim" />
                            <span className="text-ink-2">{ownCount}</span>
                            {below && <span className="text-dim">/ {subtreeTotal}</span>}
                            <span className="sr-only">{below ? 'members direct and in all' : nounFor(ownCount, 'members', 'member')}</span>
                        </span>}
                        {hasChildren && (
                            <span className="flex items-center gap-1.5" title={`${node.children.length} ${nounFor(node.children.length, 'sub-units', 'sub-unit')}`}>
                                <i aria-hidden="true" className="fa-solid fa-code-fork text-[9px] text-dim" />
                                {node.children.length}
                                <span className="sr-only">{nounFor(node.children.length, 'sub-units', 'sub-unit')}</span>
                            </span>
                        )}
                        {!restricted && <i aria-hidden="true" className="fa-solid fa-chevron-right text-[10px] text-faint transition-colors duration-150 group-hover/row:text-accent" />}
                    </span>
                </button>
            </div>

            {hasChildren && !isCollapsed && (
                <ul className="m-0 list-none p-0">
                    {node.children.map((child, i) => (
                        <UnitTreeBranch
                            key={child.id}
                            node={child}
                            depth={depth + 1}
                            isLast={i === node.children.length - 1}
                            memberCounts={memberCounts}
                            subtreeCounts={subtreeCounts}
                            tally={tally}
                            myUnitId={myUnitId}
                            canViewAll={canViewAll}
                            collapsed={collapsed}
                            onToggle={onToggle}
                            onClick={onClick}
                        />
                    ))}
                </ul>
            )}
        </li>
    );
};

export default OrganisationView;
