import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CAPABILITY_WORDS, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { HULL_SIZES, SIZE_WORDS } from '../../../../lib/fleet/sizes';
import { ActionButton, MemberChip, MonoLabel, ShipGlyph, ShipGlyphLegend } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import {
    GLANCE_EXPAND_ROWS, GLANCE_PAGE, GLANCE_STATES, GLANCE_STATE_TONE, GLANCE_STATE_WORDS, allGroupKeys, emptyWords, expandOpen, groupLine, openFrom, stateBarWords, stateNote,
    type GlanceCounts, type GlanceGroup, type GlanceHull, type GlanceRow, type GlanceSize, type GlanceState, type GlanceTree as Tree,
} from './glanceModel';
import { glanceLayoutOf, keepGlanceLayout, takeGlanceReturn } from './glanceMemory';

/**
 * v16 Fleet at a glance — a diagram, a reading or the live chain as a read-only structure tree (the tiles stay the editor).
 * The root, then each group as a small node (its commander through MemberChip, its subtree's line, a state bar and the one
 * state it says), its own ships as glyphs by model with a count, opening to the named hulls (each opens its record), its
 * empty slots by size and role. A ship kept private is counted on its group's line and at the foot, never drawn.
 *
 * The ARIA tree pattern: one tab stop (roving tabindex); Up and Down move through what is drawn, Right opens a closed node
 * or steps into an open one, Left closes an open node or steps out to its parent, Home and End, Enter or Space opens a
 * node (a hull: its record; "Show more": the next page). A member chip's link on the tab stop's own row (a group's
 * commander, a hull's owner) is the next Tab; every other chip's link stays out of the tab order. Depth and size
 * (glanceModel): deep and wide nodes start closed and an open node draws a page at a time, so a fleet of thousands is a few
 * hundred elements on the first draw. Under a `memoryKey` the tree keeps its layout for the tab (glanceMemory).
 */
const TONE_BG: Readonly<Record<'ok' | 'warn' | 'risk' | 'info', string>> = { ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk', info: 'bg-info' };
const TONE_TEXT: Readonly<Record<'ok' | 'warn' | 'risk' | 'info', string>> = { ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', info: 'text-info' };
const GLYPH_STRIP = 5;

/** The state bar: one segment per state, its width its share (hidden: the words beside it say it). */
export function StateBar({ states, className, label }: { states: Record<GlanceState, number>; className?: string; label?: string }) {
    const total = GLANCE_STATES.reduce((s, k) => s + states[k], 0);
    if (total === 0) return null;
    return (
        <div className={cx('flex h-1.5 w-full overflow-hidden rounded-full bg-line', className)} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} data-glance-bar="">
            {GLANCE_STATES.filter((k) => states[k] > 0).map((k) => <span key={k} className={TONE_BG[GLANCE_STATE_TONE[k]]} style={{ width: `${(states[k] / total) * 100}%` }} data-bar-state={k} />)}
        </div>
    );
}

const SIZE_ORDER: readonly GlanceSize[] = ['capital', 'large', 'medium', 'small', 'snub', 'vehicle', 'unknown'];

/** The fleet in one band (the board's "On this diagram"): hulls, kept private and empty slots; by size; state; roles. */
export function GlanceSummary({ counts, label = 'On this diagram' }: { counts: GlanceCounts; label?: string }) {
    const roles = (Object.entries(counts.roles) as Array<[CapabilityGroup, number]>).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const aside = [counts.withheld > 0 ? `${counts.withheld.toLocaleString('en-GB')} kept private` : null, counts.slots > 0 ? `${counts.slots.toLocaleString('en-GB')} empty ${counts.slots === 1 ? 'slot' : 'slots'}` : null].filter(Boolean).join(' · ');
    const head = (text: string) => <MonoLabel as="h3" size="xs" tone="accent" weight="semibold" className="m-0 tracking-[0.14em]">{text}</MonoLabel>;
    return (
        <section aria-label={`What is ${label.toLowerCase()}`} className="grid gap-4 rounded-[12px] border border-line bg-panel/40 p-4 sm:grid-cols-2 xl:grid-cols-4" data-glance-summary="">
            <div className="flex flex-col gap-1">
                {head(label)}
                <p className="m-0 flex items-baseline gap-1.5"><span className="text-[26px] font-bold leading-none text-ink" data-summary-hulls="">{counts.hulls.toLocaleString('en-GB')}</span><span className="text-[13px] text-ink-2">{counts.hulls === 1 ? 'hull' : 'hulls'}</span></p>
                {aside && <span className="text-[12px] text-mute" data-summary-aside="">{aside}</span>}
            </div>
            <div className="flex flex-col gap-1.5">
                {head('By size')}
                <ul className="m-0 flex list-none flex-wrap items-end gap-x-4 gap-y-2 p-0">
                    {SIZE_ORDER.filter((s) => counts.sizes[s] > 0).map((s) => (
                        <li key={s} className="flex flex-col items-start gap-1 text-mute" data-summary-size={s}>
                            <ShipGlyph size={s === 'unknown' ? null : s} />
                            <span className="text-[12px]"><span className="font-semibold text-ink">{counts.sizes[s].toLocaleString('en-GB')}</span>{` ${s === 'unknown' ? 'Size not known' : SIZE_WORDS[s]}`}</span>
                        </li>
                    ))}
                </ul>
            </div>
            <div className="flex flex-col gap-1.5">
                {head('State')}
                <StateBar states={counts.states} label={stateBarWords(counts.states)} />
                <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-[12px] text-ink-2">
                    {GLANCE_STATES.filter((k) => counts.states[k] > 0).map((k) => (
                        <li key={k} className="flex items-center gap-1.5" data-summary-state={k}>
                            <span aria-hidden="true" className={cx('inline-block h-2 w-2 rounded-full', TONE_BG[GLANCE_STATE_TONE[k]])} />
                            {GLANCE_STATE_WORDS[k]}<span className="font-semibold text-ink">{counts.states[k].toLocaleString('en-GB')}</span>
                        </li>
                    ))}
                </ul>
            </div>
            <div className="flex flex-col gap-1.5">
                {head('Roles')}
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12.5px] text-ink-2">
                    {roles.map(([k, n]) => <li key={k} data-summary-role={k}><span className="font-semibold text-ink">{n.toLocaleString('en-GB')}</span>{` ${CAPABILITY_WORDS[k]}`}</li>)}
                </ul>
            </div>
        </section>
    );
}

export interface GlanceTreeProps {
    tree: Tree;
    /** The tree's name ("Standing fleet, Chain of command"). */
    label: string;
    /** The root: the org's name, and the line under it ("Standing fleet · Chain of command"). */
    rootName: string;
    rootLine: string;
    /** Opens a hull's record (Enter or a click on a named hull). */
    onOpenHull?: (hullId: number) => void;
    /** An act beside the root (fleet staff's Place them); absent, nothing is drawn. */
    act?: React.ReactNode;
    /**
     * Where the tree keeps what it has open, paged and focused for the tab (glanceMemory): drawn again under the same key (a
     * hull's record and Back, Edit layout and back) it returns to it, focus back on the hull row a press opened.
     */
    memoryKey?: string;
    'data-testid'?: string;
}

/** Each parent's rows' keys in order ('root': the top), so Show more knows the first row it adds. */
function childKeys(tree: Tree): Map<string, string[]> {
    const out = new Map<string, string[]>([['root', tree.rows.map((r) => r.key)]]);
    const walk = (rows: readonly GlanceRow[]) => {
        for (const r of rows) {
            if (r.kind === 'group') { out.set(r.key, r.group.rows.map((x) => x.key)); walk(r.group.rows); }
            else if (r.kind === 'model') out.set(r.key, r.hulls.map((h) => h.key));
        }
    };
    walk(tree.rows);
    return out;
}

/** The keys of every item drawn, in order (the rows the open nodes draw, a page at a time, and each Show more). */
function drawnKeys(rows: readonly GlanceRow[], open: ReadonlySet<string>, pageOf: (key: string) => number): Set<string> {
    const out = new Set<string>();
    const walk = (list: readonly GlanceRow[], parent: string) => {
        const page = list.slice(0, pageOf(parent));
        for (const r of page) {
            out.add(r.key);
            if (r.kind === 'group' && r.group.rows.length > 0 && open.has(r.key)) walk(r.group.rows, r.key);
            if (r.kind === 'model' && open.has(r.key)) {
                const hulls = r.hulls.slice(0, pageOf(r.key));
                for (const h of hulls) out.add(h.key);
                if (r.hulls.length > hulls.length) out.add(`${r.key}|more`);
            }
        }
        if (list.length > page.length) out.add(`${parent}|more`);
    };
    walk(rows, 'root');
    return out;
}

const initialsOf = (name: string): string => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '·';

const keptAt = (key: string | undefined) => (key === undefined ? undefined : glanceLayoutOf(key));

export default function GlanceTree({ tree, label, rootName, rootLine, onOpenHull, act, memoryKey, 'data-testid': testId }: GlanceTreeProps) {
    const [open, setOpen] = useState<ReadonlySet<string>>(() => openFrom(tree, keptAt(memoryKey)));
    const [pages, setPages] = useState<ReadonlyMap<string, number>>(() => keptAt(memoryKey)?.pages ?? new Map());
    const [active, setActive] = useState<string | null>(() => keptAt(memoryKey)?.active ?? null);
    const treeRef = useRef<HTMLUListElement | null>(null);
    const groupKeys = useMemo(() => allGroupKeys(tree.rows), [tree]);

    // What is open, paged and focused is kept for the tab, so a hull's record and Back (or Edit layout and back) returns to it
    // rather than the first draw.
    useEffect(() => { if (memoryKey !== undefined) keepGlanceLayout(memoryKey, { open, pages, active, seen: groupKeys }); }, [memoryKey, open, pages, active, groupKeys]);
    // Back from a hull's record: focus returns to the hull's row, once.
    useEffect(() => {
        if (memoryKey === undefined) return;
        const back = takeGlanceReturn(memoryKey);
        if (back === null) return;
        Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []).find((el) => el.dataset.glanceKey === back)?.focus();
    }, [memoryKey]);

    const kids = useMemo(() => childKeys(tree), [tree]);
    const focusNextRef = useRef<string | null>(null);

    const toggle = useCallback((key: string) => setOpen((o) => { const n = new Set(o); if (n.has(key)) n.delete(key); else n.add(key); return n; }), []);
    const more = useCallback((key: string) => setPages((p) => new Map(p).set(key, (p.get(key) ?? GLANCE_PAGE) + GLANCE_PAGE)), []);
    const pageOf = (key: string) => pages.get(key) ?? GLANCE_PAGE;

    // The one tab stop: the active item while it is drawn, else the first drawn.
    const drawn = drawnKeys(tree.rows, open, pageOf);
    const tabKey = active !== null && drawn.has(active) ? active : (drawn.values().next().value ?? null);

    const items = () => Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
    const focusItem = (el: HTMLElement | undefined) => { if (!el) return; setActive(el.dataset.glanceKey ?? null); el.focus(); };
    const levelOf = (el: HTMLElement) => Number(el.getAttribute('aria-level') ?? '1');

    useEffect(() => {
        const t = treeRef.current;
        if (!t) return;
        // The tree is one tab stop: a chip's link on that item's own row (a group's commander, a hull's owner) is the next Tab,
        // every other chip's link stays out of the tab order; a pointer opens any.
        for (const a of Array.from(t.querySelectorAll<HTMLElement>('[role="treeitem"] a[href]'))) a.tabIndex = a.closest<HTMLElement>('[role="treeitem"]')?.dataset.glanceKey === tabKey ? 0 : -1;
        // Show more steps to the first row it adds.
        const key = focusNextRef.current;
        if (key === null) return;
        focusNextRef.current = null;
        items().find((el) => el.dataset.glanceKey === key)?.focus();
    });

    const activate = (el: HTMLElement) => {
        const key = el.dataset.glanceKey ?? '';
        const parent = el.dataset.glanceMore;
        if (parent !== undefined) {
            const next = kids.get(parent)?.[pageOf(parent)];
            more(parent);
            if (next !== undefined) { setActive(next); focusNextRef.current = next; }
            return;
        }
        const hull = el.dataset.glanceHull;
        if (hull !== undefined) {
            // The shell closes this page to show the hull: keep the layout now, with this row to come back to.
            if (memoryKey !== undefined) keepGlanceLayout(memoryKey, { open, pages, active: key, seen: groupKeys }, key);
            onOpenHull?.(Number(hull));
            return;
        }
        if (el.hasAttribute('aria-expanded')) toggle(key);
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLUListElement>) => {
        const el = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
        if (!el || (e.target as HTMLElement) !== el) return;
        const all = items();
        const i = all.indexOf(el);
        const expanded = el.getAttribute('aria-expanded');
        switch (e.key) {
            case 'ArrowDown': focusItem(all[i + 1]); break;
            case 'ArrowUp': focusItem(all[i - 1]); break;
            case 'Home': focusItem(all[0]); break;
            case 'End': focusItem(all[all.length - 1]); break;
            case 'ArrowRight':
                if (expanded === 'false') toggle(el.dataset.glanceKey ?? '');
                else if (expanded === 'true' && all[i + 1] && levelOf(all[i + 1]) > levelOf(el)) focusItem(all[i + 1]);
                break;
            case 'ArrowLeft': {
                if (expanded === 'true') { toggle(el.dataset.glanceKey ?? ''); break; }
                const lv = levelOf(el);
                for (let j = i - 1; j >= 0; j--) if (levelOf(all[j]) < lv) { focusItem(all[j]); break; }
                break;
            }
            case 'Enter': case ' ': activate(el); break;
            default: return;
        }
        e.preventDefault();
    };

    const onClick = (e: React.MouseEvent<HTMLUListElement>) => {
        const target = e.target as HTMLElement;
        if (target.closest('a,button,input,select,textarea,[data-member-chip]')) return;
        const el = target.closest<HTMLElement>('[role="treeitem"]');
        if (!el) return;
        // A press in an open node's child list (the gap between its rows, the indent beside the rule) is no press on the node.
        const list = target.closest('[role="group"]');
        if (list && el.contains(list)) return;
        e.stopPropagation();
        setActive(el.dataset.glanceKey ?? null);
        activate(el);
    };

    const expandAll = () => setOpen((o) => expandOpen(tree, o, GLANCE_EXPAND_ROWS, pageOf));
    const collapseAll = () => { setOpen(new Set()); setActive(null); };

    const tab = (key: string) => (key === tabKey ? 0 : -1);
    const top = tree.rows.slice(0, pageOf('root'));
    const c = tree.counts;
    // The key names the sizes this tree draws, nothing else.
    const legend = HULL_SIZES.filter((s) => c.sizes[s] > 0);
    return (
        <div className="flex flex-col gap-3" data-testid={testId} data-glance="">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[12px] border border-line bg-panel/60 px-3 py-2.5" data-glance-root="">
                <span aria-hidden="true" className="flex h-9 w-9 items-center justify-center rounded-[8px] border border-line-strong bg-panel-2 font-mono text-[12px] font-semibold text-ink">{initialsOf(rootName)}</span>
                <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[15px] font-bold text-accent" data-capture="classified">{rootName}</span>
                    <span className="truncate text-[12px] text-ink-2" data-capture="classified">{rootLine}</span>
                </span>
                <span className="ms-auto flex items-baseline gap-1 text-[12px] text-ink-2"><span className="text-[17px] font-bold text-ink">{c.hulls.toLocaleString('en-GB')}</span>{c.hulls === 1 ? 'hull' : 'hulls'}</span>
                {groupKeys.size > 0 && (
                    <span className="flex items-center gap-1">
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={expandAll} data-testid="glance-expand-all">Expand all</ActionButton>
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={collapseAll} data-testid="glance-collapse-all">Collapse all</ActionButton>
                    </span>
                )}
                {act}
            </div>
            {legend.length > 0 && <ShipGlyphLegend sizes={legend} className="justify-end max-sm:hidden" />}
            {tree.rows.length === 0
                ? <p className="m-0 text-[13px] text-mute" data-glance-empty="">Nothing to show.</p>
                : (
                    <ul ref={treeRef} role="tree" aria-label={label} className="m-0 grid list-none items-start gap-3 p-0 lg:grid-cols-2 2xl:grid-cols-3" onKeyDown={onKeyDown} onClick={onClick}>
                        {top.map((r, i) => <Row key={r.key} row={r} level={1} pos={i + 1} size={tree.rows.length} open={open} pageOf={pageOf} tab={tab} onOpenHull={onOpenHull} />)}
                        {tree.rows.length > top.length && <MoreItem parent="root" level={1} shown={top.length} total={tree.rows.length} tab={tab} />}
                    </ul>
                )}
            {c.withheld > 0 && <p className="m-0 text-[12.5px] text-mute" data-glance-withheld="">{`${c.withheld.toLocaleString('en-GB')} kept private`}</p>}
        </div>
    );
}

interface RowProps {
    row: GlanceRow;
    level: number;
    pos: number;
    size: number;
    open: ReadonlySet<string>;
    pageOf: (key: string) => number;
    tab: (key: string) => number;
    onOpenHull?: (hullId: number) => void;
}

function Row(props: RowProps) {
    const { row } = props;
    if (row.kind === 'group') return <GroupItem {...props} group={row.group} />;
    if (row.kind === 'model') return <ModelItem {...props} row={row} />;
    return (
        <li role="treeitem" aria-level={props.level} aria-setsize={props.size} aria-posinset={props.pos} tabIndex={props.tab(row.key)} data-glance-key={row.key}
            className="flex items-center gap-2 rounded-[6px] py-1 pe-1 ps-2 text-[12.5px] text-mute outline-none focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11" data-glance-empty-slot="">
            <ShipGlyph size={row.size} empty />
            <span>{emptyWords(row.size, row.capability)}</span>
            {row.count > 1 && <span className="font-mono text-[11.5px]">{`×${row.count.toLocaleString('en-GB')}`}</span>}
        </li>
    );
}

function Chevron({ open }: { open: boolean }) {
    return <i aria-hidden="true" className={cx('fa-solid fa-chevron-right w-3 shrink-0 text-[10px] text-mute transition-transform motion-reduce:transition-none', open && 'rotate-90')} />;
}

function GroupItem({ group: g, level, pos, size, open, pageOf, tab, onOpenHull }: RowProps & { group: GlanceGroup }) {
    const has = g.rows.length > 0;
    const isOpen = has && open.has(g.key);
    const note = stateNote(g.counts.states);
    const shown = isOpen ? g.rows.slice(0, pageOf(g.key)) : [];
    const strip = !isOpen ? g.rows.filter((r): r is Extract<GlanceRow, { kind: 'model' }> => r.kind === 'model').slice(0, GLYPH_STRIP) : [];
    return (
        <li role="treeitem" aria-level={level} aria-setsize={size} aria-posinset={pos} aria-expanded={has ? isOpen : undefined} tabIndex={tab(g.key)} data-glance-key={g.key}
            data-glance-group="" className="min-w-0 rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <div className={cx('flex flex-col gap-1.5 rounded-[10px] border border-line border-l-2 bg-panel/40 px-3 py-2.5', has && 'cursor-pointer', g.hollow ? 'border-l-line-strong' : 'border-l-accent')}>
                <div className="flex items-baseline gap-2">
                    {has ? <Chevron open={isOpen} /> : <span aria-hidden="true" className="w-3 shrink-0" />}
                    <span className="min-w-0 truncate text-[13px] font-bold text-accent" data-glance-name="" data-capture="classified">{g.name}</span>
                    {g.type && <MonoLabel as="span" size="xs" tone="mute" className="tracking-[0.14em]" data-glance-type="" data-capture="classified">{g.type}</MonoLabel>}
                    {g.hollow && <MonoLabel as="span" size="xs" tone="risk" weight="semibold">Hollow</MonoLabel>}
                </div>
                <p className="m-0 flex flex-wrap items-center gap-x-1.5 ps-5 text-[12px] text-ink-2">
                    {g.commander !== undefined && (g.commander !== null
                        ? <><MemberChip userId={g.commander} density="inline" /><span>commanding ·</span></>
                        : <span>No commander set ·</span>)}
                    <span data-glance-line="">{groupLine(g)}</span>
                </p>
                {(note || strip.length > 0) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 ps-5">
                        {strip.length > 0 && <span aria-hidden="true" className="flex items-end gap-1.5 text-mute">{strip.map((m) => <ShipGlyph key={m.key} size={m.size} />)}</span>}
                        {note && <span className={cx('text-[11.5px] font-medium', note.state === 'ready' ? 'text-mute' : TONE_TEXT[GLANCE_STATE_TONE[note.state]])} data-glance-note="">{note.word}</span>}
                    </div>
                )}
                <StateBar states={g.counts.states} className="ms-5 w-auto" />
            </div>
            {isOpen && (
                <ul role="group" className="m-0 ms-3 mt-1.5 flex list-none flex-col gap-1.5 border-s border-line ps-3 pt-0.5">
                    {shown.map((r, i) => <Row key={r.key} row={r} level={level + 1} pos={i + 1} size={g.rows.length} open={open} pageOf={pageOf} tab={tab} onOpenHull={onOpenHull} />)}
                    {g.rows.length > shown.length && <MoreItem parent={g.key} level={level + 1} shown={shown.length} total={g.rows.length} tab={tab} />}
                </ul>
            )}
        </li>
    );
}

function ModelItem({ row, level, pos, size, open, pageOf, tab, onOpenHull }: RowProps & { row: Extract<GlanceRow, { kind: 'model' }> }) {
    const isOpen = open.has(row.key);
    const note = stateNote(row.states);
    const shown = isOpen ? row.hulls.slice(0, pageOf(row.key)) : [];
    return (
        <li role="treeitem" aria-level={level} aria-setsize={size} aria-posinset={pos} aria-expanded={isOpen} tabIndex={tab(row.key)} data-glance-key={row.key}
            data-glance-model="" className="rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <div className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5 py-1 pe-1 text-[12.5px] max-md:min-h-11" data-glance-model-row="">
                <Chevron open={isOpen} />
                <span className="flex w-[52px] justify-center text-ink-2"><ShipGlyph size={row.size} /></span>
                <span className="font-medium text-ink" data-glance-model-name="">{row.name}</span>
                <span className="font-mono text-[11.5px] text-ink-2" data-glance-count="">{`×${row.hulls.length.toLocaleString('en-GB')}`}</span>
                {note && note.state !== 'ready' && <span className={cx('text-[11.5px] font-medium', TONE_TEXT[GLANCE_STATE_TONE[note.state]])}>{note.word}</span>}
            </div>
            {isOpen && (
                <ul role="group" className="m-0 ms-7 flex list-none flex-col gap-0.5 border-s border-line p-0 ps-3">
                    {shown.map((h, i) => <HullItem key={h.key} hull={h} level={level + 1} pos={i + 1} size={row.hulls.length} tab={tab} opens={!!onOpenHull} />)}
                    {row.hulls.length > shown.length && <MoreItem parent={row.key} level={level + 1} shown={shown.length} total={row.hulls.length} tab={tab} />}
                </ul>
            )}
        </li>
    );
}

function HullItem({ hull: h, level, pos, size, tab, opens }: { hull: GlanceHull; level: number; pos: number; size: number; tab: (key: string) => number; opens: boolean }) {
    return (
        <li role="treeitem" aria-level={level} aria-setsize={size} aria-posinset={pos} tabIndex={tab(h.key)} data-glance-key={h.key} {...(opens ? { 'data-glance-hull': String(h.id) } : {})}
            className={cx('flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-[6px] px-1 py-0.5 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11', opens && 'cursor-pointer')}>
            <span className={cx('font-semibold', opens ? 'text-accent hover:underline' : 'text-ink')} data-glance-hull-name="" data-capture="classified">{h.name}</span>
            {h.mine ? <span className="text-mute">Yours</span> : h.orgOwned ? <span className="text-mute">Org-owned</span> : h.ownerId !== null ? <MemberChip userId={h.ownerId} density="inline" /> : null}
            {h.state !== 'ready' && <span className={cx('text-[11.5px] font-medium', TONE_TEXT[GLANCE_STATE_TONE[h.state]])}>{h.word}</span>}
        </li>
    );
}

function MoreItem({ parent, level, shown, total, tab }: { parent: string; level: number; shown: number; total: number; tab: (key: string) => number }) {
    const key = `${parent}|more`;
    const next = Math.min(GLANCE_PAGE, total - shown);
    return (
        <li role="treeitem" aria-level={level} tabIndex={tab(key)} data-glance-key={key} data-glance-more={parent}
            className="flex cursor-pointer items-center rounded-[6px] px-2 py-1 text-[12.5px] font-medium text-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11">
            {`Show ${next.toLocaleString('en-GB')} more · ${(total - shown).toLocaleString('en-GB')} not shown`}
        </li>
    );
}
