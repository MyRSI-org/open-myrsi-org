import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { WikiPage } from '../../../types';
import { WIKI_TEMPLATE_ICONS, childrenOf, keyboardReorder, siblingReorder } from './wikiTreeModel';
import { isClassifiedPage } from './reader/wikiReaderModel';
import { CLASSIFIED_MARK } from '../../../lib/capture/marks';
import { ActionButton, EmptyNote } from '../../shared/ui';

/**
 * The tree rail. The reader's own tree (the server lists only pages they may read; a page under one they may not read is
 * listed apart, flat, under "Elsewhere in the wiki"). Each row carries an amber dot when readers flagged the page out of
 * date. Three controls: Expand all and Collapse all for everyone, Add child page only for wiki:add_page (hidden otherwise,
 * never greyed). A member who may reorder drags a row among its siblings, or moves it with Alt+Arrow Up or Down from the
 * keyboard; re-parenting stays in the page's settings.
 */
interface WikiPageTreeProps {
    pages: WikiPage[];
    selectedPageId: string | null;
    onSelect: (page: WikiPage) => void;
    /** Only for wiki:add_page: absent, no row offers Add child page. */
    onAddChild?: (parentId: string | null) => void;
    /** Only for wiki:edit_page: absent, nothing drags and Alt+Arrow moves nothing. */
    onReorder?: (updates: { id: string; sortOrder: number }[]) => void;
    /** Kept for the v15 callers: Add child page needs `onAddChild` as well. */
    canEdit: boolean;
    /** The server's words for the last move it refused (the move already taken back), said at the top of the tree. */
    refusal?: string | null;
}

// Unique sentinel seeded into the prev-* trackers so the ancestor-expand sync
// fires on the FIRST render (it can never compare equal to a real prop value).
const NO_SYNC_YET = Symbol('no-sync-yet');

type DropPosition = 'before' | 'after';

interface DragState {
    draggedId: string | null;
    targetId: string | null;
    position: DropPosition | null;
}

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line';

interface TreeNodeProps {
    page: WikiPage;
    allPages: WikiPage[];
    selectedPageId: string | null;
    onSelect: (page: WikiPage) => void;
    onAddChild?: (parentId: string | null) => void;
    canReorder: boolean;
    depth: number;
    dragState: DragState;
    onDragStart: (id: string) => void;
    onDragOver: (id: string, position: DropPosition) => void;
    onDragLeave: () => void;
    onDrop: () => void;
    onDragEnd: () => void;
    onKeyMove: (id: string, direction: 'up' | 'down') => void;
    // Expansion state is lifted to the parent so collapse/expand-all and
    // selected-page auto-reveal can drive every node from one source of truth.
    expandedIds: Set<string>;
    onToggleExpanded: (id: string) => void;
    /** A page listed apart: never nested, never draggable. */
    apart?: boolean;
}

const levelTone = (level: number): string =>
    level >= 3 ? 'text-risk' : level >= 2 ? 'text-warn' : 'text-mute';

const TreeNode: React.FC<TreeNodeProps> = ({
    page, allPages, selectedPageId, onSelect, onAddChild, canReorder, depth,
    dragState, onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd, onKeyMove,
    expandedIds, onToggleExpanded, apart = false,
}) => {
    const childPages = apart ? [] : childrenOf(allPages, page.id);
    const isExpanded = expandedIds.has(page.id);
    const isSelected = selectedPageId === page.id;
    const hasChildren = childPages.length > 0;
    const isBeingDragged = dragState.draggedId === page.id;
    const showDropAbove = dragState.targetId === page.id && dragState.position === 'before';
    const showDropBelow = dragState.targetId === page.id && dragState.position === 'after';
    const indent = { paddingLeft: `${depth * 12 + 8}px` };

    const handleDragOver = (e: React.DragEvent) => {
        if (!canReorder || !dragState.draggedId || dragState.draggedId === page.id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const position: DropPosition = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after';
        onDragOver(page.id, position);
    };

    const onTitleKey = (e: React.KeyboardEvent) => {
        if (!canReorder || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        onKeyMove(page.id, e.key === 'ArrowUp' ? 'up' : 'down');
    };

    const icon = hasChildren ? (isExpanded ? 'fa-folder-open' : 'fa-folder') : WIKI_TEMPLATE_ICONS[page.template ?? 'plain'];

    return (
        <div role="none">
            {showDropAbove && <div className="mx-2 h-0.5 rounded-sm bg-accent" style={{ marginLeft: `${depth * 12 + 8}px` }} />}
            <div
                draggable={canReorder}
                onDragStart={(e) => {
                    e.stopPropagation();
                    e.dataTransfer.effectAllowed = 'move';
                    onDragStart(page.id);
                }}
                onDragOver={handleDragOver}
                onDragLeave={onDragLeave}
                onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onDrop();
                }}
                onDragEnd={onDragEnd}
                data-wiki-tree-row={page.id}
                className={`group flex min-h-8 items-center gap-1.5 border-l-2 pr-2 transition-colors max-md:min-h-11 ${
                    isSelected ? 'border-accent bg-accent-soft text-ink' : 'border-transparent text-ink-2 hover:bg-panel-2 hover:text-ink'
                } ${isBeingDragged ? 'opacity-40' : ''}`}
                style={indent}
            >
                {/* Expand/Collapse */}
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        onToggleExpanded(page.id);
                    }}
                    aria-label={isExpanded ? `Collapse ${page.title}` : `Expand ${page.title}`}
                    aria-expanded={hasChildren ? isExpanded : undefined}
                    tabIndex={hasChildren ? 0 : -1}
                    className={`flex h-4 w-4 shrink-0 items-center justify-center text-[8px] text-dim hover:text-ink ${FOCUS} ${!hasChildren ? 'invisible' : ''}`}
                >
                    <i className={`fa-solid ${isExpanded ? 'fa-chevron-down' : 'fa-chevron-right'}`} aria-hidden="true" />
                </button>

                <button
                    type="button"
                    onClick={() => onSelect(page)}
                    onKeyDown={onTitleKey}
                    aria-current={isSelected ? 'page' : undefined}
                    aria-keyshortcuts={canReorder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                    title={canReorder ? 'Alt+Up or Alt+Down moves it among its siblings' : undefined}
                    className={`flex min-w-0 flex-1 items-center gap-2 self-stretch py-1.5 text-left ${FOCUS}`}
                >
                    <i className={`fa-solid ${icon} w-3.5 shrink-0 text-center text-[11px] ${isSelected ? 'text-accent' : 'text-dim'}`} aria-hidden="true" />
                    {/* A page's name at the kit's body size, so the tree reads as comfortably as the page beside it. */}
                    <span className={`flex-1 truncate text-body leading-snug ${isSelected ? 'font-medium' : ''}`} {...(isClassifiedPage(page) ? CLASSIFIED_MARK : {})}>{page.title}</span>
                </button>

                {/* Readers flagged it out of date (the tree's dot): a word for the screen reader, a dot for the eye. */}
                {page.flagged && (
                    <span role="img" aria-label="Flagged out of date" title="Flagged out of date" data-wiki-flagged="" className="h-1.5 w-1.5 shrink-0 rounded-full bg-warn" />
                )}

                {/* Menu lock indicator (#16). Visual only; sibling reordering
                    is still permitted; only re-parenting is blocked. */}
                {page.menuStructureLocked && (
                    <i className="fa-solid fa-lock text-[9px] text-dim" title="Menu position locked" aria-label="Menu position locked" />
                )}

                {page.classificationLevel > 0 && (
                    <span className={`shrink-0 font-mono text-[9px] font-semibold ${levelTone(page.classificationLevel)}`}>
                        L{page.classificationLevel}
                    </span>
                )}

                {onAddChild && (
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            onAddChild(page.id);
                        }}
                        aria-label={`Add child page under ${page.title}`}
                        title="Add child page"
                        className={`hidden h-5 w-5 shrink-0 items-center justify-center rounded-sm text-[10px] text-dim hover:text-accent group-hover:flex group-focus-within:flex max-md:flex max-md:h-8 max-md:w-8 ${FOCUS}`}
                    >
                        <i className="fa-solid fa-plus" aria-hidden="true" />
                    </button>
                )}
            </div>
            {showDropBelow && <div className="mx-2 h-0.5 rounded-sm bg-accent" style={{ marginLeft: `${depth * 12 + 8}px` }} />}

            {isExpanded && hasChildren && (
                <div role="group">
                    {childPages.map((child) => (
                        <TreeNode
                            key={child.id}
                            page={child}
                            allPages={allPages}
                            selectedPageId={selectedPageId}
                            onSelect={onSelect}
                            onAddChild={onAddChild}
                            canReorder={canReorder}
                            depth={depth + 1}
                            dragState={dragState}
                            onDragStart={onDragStart}
                            onDragOver={onDragOver}
                            onDragLeave={onDragLeave}
                            onDrop={onDrop}
                            onDragEnd={onDragEnd}
                            onKeyMove={onKeyMove}
                            expandedIds={expandedIds}
                            onToggleExpanded={onToggleExpanded}
                        />
                    ))}
                </div>
            )}
        </div>
    );
};

const CONTROL = `inline-flex items-center gap-1.5 whitespace-nowrap rounded-sm px-1.5 py-1 text-[11px] text-mute hover:bg-panel-2 hover:text-ink max-md:min-h-11 ${FOCUS}`;

const WikiPageTree: React.FC<WikiPageTreeProps> = ({ pages, selectedPageId, onSelect, onAddChild, onReorder, canEdit, refusal = null }) => {
    const canReorder = !!onReorder;
    const addChild = canEdit ? onAddChild : undefined;
    const [dragState, setDragState] = useState<DragState>({ draggedId: null, targetId: null, position: null });

    // Tree starts fully collapsed (#3 of user feedback). The selected page's
    // ancestors are auto-added so the user always sees their current location;
    // explicit toggles persist for the lifetime of the component.
    const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

    const rootPages = childrenOf(pages, null);
    // Pages with an ancestor this reader may not read are listed apart, flat, in the order the server gives (by title).
    const elsewherePages = pages.filter((p) => p.elsewhere).sort((a, b) => a.sortOrder - b.sortOrder);

    const allParentIds = useMemo(() => {
        const set = new Set<string>();
        for (const p of pages) {
            if (!p.elsewhere && p.parentPageId && pages.some((c) => c.id === p.parentPageId)) set.add(p.parentPageId);
        }
        return set;
    }, [pages]);

    // Walk up parentPageId from the selected page and union its ancestors into
    // the expanded set so the path stays visible even with collapse-by-default.
    // React-sanctioned during-render sync (replaces an effect): runs whenever
    // selectedPageId or pages changes, exactly like the original effect deps.
    // Seed the trackers with sentinels (not the live values) so the sync also
    // fires on the FIRST render — the original effect ran on mount, and the
    // component can mount with selectedPageId/pages already populated (deep-link
    // or returning to the wiki tab), in which case the selected page's ancestors
    // must be expanded immediately rather than only after a later change.
    const [prevSelectedPageId, setPrevSelectedPageId] = useState<string | null | typeof NO_SYNC_YET>(NO_SYNC_YET);
    const [prevPages, setPrevPages] = useState<WikiPage[] | typeof NO_SYNC_YET>(NO_SYNC_YET);
    if (selectedPageId !== prevSelectedPageId || pages !== prevPages) {
        setPrevSelectedPageId(selectedPageId);
        setPrevPages(pages);
        if (selectedPageId) {
            const byId = new Map(pages.map(p => [p.id, p]));
            const ancestors: string[] = [];
            let cur = byId.get(selectedPageId);
            while (cur && cur.parentPageId && !cur.elsewhere) {
                ancestors.push(cur.parentPageId);
                cur = byId.get(cur.parentPageId);
            }
            if (ancestors.length > 0) {
                setExpandedIds(prev => {
                    const next = new Set(prev);
                    let changed = false;
                    for (const id of ancestors) if (!next.has(id)) { next.add(id); changed = true; }
                    return changed ? next : prev;
                });
            }
        }
    }

    const handleToggleExpanded = useCallback((id: string) => {
        setExpandedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    }, []);

    const expandAll = useCallback(() => setExpandedIds(new Set(allParentIds)), [allParentIds]);
    const collapseAll = useCallback(() => setExpandedIds(new Set()), []);

    const handleDragStart = useCallback((id: string) => {
        setDragState({ draggedId: id, targetId: null, position: null });
    }, []);

    const handleDragOver = useCallback((id: string, position: DropPosition) => {
        setDragState((s) => (s.targetId === id && s.position === position ? s : { ...s, targetId: id, position }));
    }, []);

    const handleDragLeave = useCallback(() => {
        setDragState((s) => ({ ...s, targetId: null, position: null }));
    }, []);

    const handleDragEnd = useCallback(() => {
        setDragState({ draggedId: null, targetId: null, position: null });
    }, []);

    const handleDrop = useCallback(() => {
        const { draggedId, targetId, position } = dragState;
        setDragState({ draggedId: null, targetId: null, position: null });
        if (!draggedId || !targetId || !position || !onReorder) return;
        // Only sibling reordering (re-parenting is the page's settings); a page listed apart never moves or takes a move.
        const updates = siblingReorder(pages, draggedId, targetId, position);
        if (updates.length > 0) onReorder(updates);
    }, [dragState, pages, onReorder]);

    // Alt+Arrow: the same move from the keyboard; the moved row keeps the focus once the tree is read again.
    const refocusRef = useRef<string | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const [moved, setMoved] = useState<string | null>(null);
    const handleKeyMove = useCallback((id: string, direction: 'up' | 'down') => {
        if (!onReorder) return;
        const updates = keyboardReorder(pages, id, direction);
        if (updates.length === 0) return;
        refocusRef.current = id;
        const title = pages.find((p) => p.id === id)?.title ?? 'The page';
        setMoved(`${title} moved ${direction}.`);
        onReorder(updates);
    }, [pages, onReorder]);
    useEffect(() => {
        const id = refocusRef.current;
        if (!id || !rootRef.current) return;
        refocusRef.current = null;
        const title = rootRef.current.querySelector<HTMLElement>(`[data-wiki-tree-row="${id}"] button[aria-keyshortcuts]`);
        if (title && document.activeElement !== title) title.focus();
    }, [pages]);

    // Signature touch 06: the kit empty with its drawing; New page only for who may add one (wiki:add_page).
    if (pages.length === 0) {
        return (
            <EmptyNote
                drawing="pages"
                words="No pages yet."
                data-testid="wiki-tree-empty"
                action={addChild ? <ActionButton variant="link" size="sm" onClick={() => addChild(null)}>New page</ActionButton> : undefined}
            />
        );
    }

    const hasParents = allParentIds.size > 0;

    const nodeProps = {
        allPages: pages, selectedPageId, onSelect, onAddChild: addChild, dragState,
        onDragStart: handleDragStart, onDragOver: handleDragOver, onDragLeave: handleDragLeave, onDrop: handleDrop,
        onDragEnd: handleDragEnd, onKeyMove: handleKeyMove, expandedIds, onToggleExpanded: handleToggleExpanded,
    };

    return (
        <div ref={rootRef} className="flex flex-col gap-px" data-wiki-tree="">
            {hasParents && (
                <div className="mb-1 flex items-center justify-end gap-1 border-b border-line-2 px-1 pb-1.5" data-wiki-tree-controls="">
                    <button type="button" onClick={expandAll} className={CONTROL}>
                        <i className="fa-solid fa-angles-down" aria-hidden="true" />Expand all
                    </button>
                    <button type="button" onClick={collapseAll} className={CONTROL}>
                        <i className="fa-solid fa-angles-up" aria-hidden="true" />Collapse all
                    </button>
                </div>
            )}
            {refusal && <p role="alert" className="m-0 px-2.5 py-1.5 text-[12px] leading-[1.45] text-risk" data-wiki-tree-refusal="">Not moved. {refusal}</p>}
            {rootPages.map((page) => (
                <TreeNode key={page.id} page={page} canReorder={canReorder} depth={0} {...nodeProps} />
            ))}
            {elsewherePages.length > 0 && (
                <div data-testid="wiki-tree-elsewhere" className="mt-1 border-t border-line-2 pt-2">
                    <p className="m-0 px-2.5 pb-1 font-mono text-[9px] uppercase tracking-[0.14em] text-dim">Elsewhere in the wiki</p>
                    {elsewherePages.map((page) => (
                        <TreeNode key={page.id} page={page} canReorder={false} depth={0} apart {...nodeProps} />
                    ))}
                </div>
            )}
            <p className="sr-only" role="status" aria-live="polite">{moved ?? ''}</p>
        </div>
    );
};

export default WikiPageTree;
