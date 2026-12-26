import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import type { DiagramTileView, DiagramView } from '../lib/fleet/diagrams';

// =============================================================================
// Fleet at a glance: the read-only structure tree. Its model (glanceModel: hulls by model with counts, empty slots by size
// and role, a ship kept private counted and never described, deep and wide nodes closed on the first draw, the first
// draw's row budget) and the tree (GlanceTree: the ARIA tree pattern's keys, a page at a time, a 2,000-hull fleet drawn as
// a few hundred elements, a hull opening its record).
// =============================================================================

vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ userId }: { userId?: number }) => <span data-member-chip="inline"><a href={`#member-${userId ?? ''}`}>{`Member ${userId ?? ''}`}</a></span>,
}));

const { default: GlanceTree, GlanceSummary } = await import('../components/views/fleet/diagrams/GlanceTree');
const M = await import('../components/views/fleet/diagrams/glanceModel');
const { forgetGlanceLayouts } = await import('../components/views/fleet/diagrams/glanceMemory');
const { default: ShipGlyph, ShipGlyphLegend } = await import('../components/shared/ui/surface/ShipGlyph');

let nextId = 1;
const hullTile = (model: { id: number; name: string }, extra: Record<string, unknown> = {}, size = 'small', capability = 'medical'): DiagramTileView => {
    const id = nextId++;
    return {
        kind: 'hull', reasons: [],
        hull: {
            id, ownerId: 7, owner: null, orgOwned: false, mine: false, name: `Hull ${id}`, claimLevel: 'visible', condition: 'flyable', berthId: null,
            coverUntil: null, coverLti: false, lentOut: false, inStorage: false, isPrimary: false, capability, size, archived: null, createdAt: null,
            ship: { id: model.id, name: model.name, manufacturer: 'Drake', role: null, career: null, size, crewMin: 1, crewMax: 2, cargoCapacity: 0, imageUrl: null },
            ...extra,
        },
    } as unknown as DiagramTileView;
};
const CUTLASS = { id: 2, name: 'Cutlass Red' };
const CARRACK = { id: 3, name: 'Carrack' };
const empty = (wantSize: 'small' | 'medium', wantCapability: 'medical' | 'escort' | null): DiagramTileView => ({ kind: 'empty', wantSize, wantCapability });
const WITHHELD: DiagramTileView = { kind: 'withheld' };
type GlanceRowT = import('../components/views/fleet/diagrams/glanceModel').GlanceRow;

const src = (key: string, parentKey: string | null, tiles: DiagramTileView[], extra: Partial<import('../components/views/fleet/diagrams/glanceModel').GlanceSource> = {}) =>
    ({ key, parentKey, name: key.toUpperCase(), type: 'Squadron', hollow: null, tiles, commander: null, ...extra });

beforeEach(() => { cleanup(); nextId = 1; forgetGlanceLayouts(); });

describe('the model: what each node says, from the reads as they are', () => {
    it('ships aggregate by model with counts, empty slots by size and role; the subtree counts roll up', () => {
        const tree = M.buildGlance([
            src('wing', null, []),
            src('medevac', 'wing', [hullTile(CUTLASS), hullTile(CUTLASS, { condition: 'needs_work' }), hullTile(CARRACK, {}, 'large'), empty('medium', 'medical'), empty('medium', 'medical')]),
        ]);
        expect(tree.rows).toHaveLength(1);
        const wing = (tree.rows[0] as Extract<typeof tree.rows[0], { kind: 'group' }>).group;
        expect(M.groupLine(wing)).toBe('1 group · 3 hulls · 2 empty slots');
        const medevac = (wing.rows[0] as Extract<typeof tree.rows[0], { kind: 'group' }>).group;
        expect(medevac.rows.map((r) => r.kind === 'model' ? `${r.name}×${r.hulls.length}` : r.kind === 'empty' ? `empty ${r.size} ×${r.count}` : r.key))
            .toEqual(['Carrack×1', 'Cutlass Red×2', 'empty medium ×2']);
        expect(M.groupLine(medevac)).toBe('3 hulls · 2 empty slots · Medical');
        expect(M.stateNote(medevac.counts.states)).toEqual({ word: '1 needs work', state: 'needs_work' });
        expect(tree.counts).toMatchObject({ groups: 2, hulls: 3, slots: 2, withheld: 0 });
        expect(tree.counts.sizes.large).toBe(1);
        expect(tree.counts.sizes.small).toBe(2);
    });

    it('A hull that sits in two groups counts once in the band, the root and any group over both; each group still lists it', () => {
        const shared = hullTile(CUTLASS);
        const again = { ...shared } as DiagramTileView;
        const tree = M.buildGlance([
            src('wing', null, []),
            src('medevac', 'wing', [shared, hullTile(CARRACK, {}, 'large')]),
            src('escort', 'wing', [again]),
            src('alone', null, [{ ...shared } as DiagramTileView]),
        ]);
        expect(tree.counts).toMatchObject({ groups: 4, hulls: 2 });
        expect(tree.counts.sizes).toMatchObject({ small: 1, large: 1 });
        expect(tree.counts.states.ready).toBe(2);
        expect(tree.counts.roles.medical).toBe(2);
        const wing = (tree.rows[0] as Extract<GlanceRowT, { kind: 'group' }>).group;
        expect(M.groupLine(wing)).toBe('2 groups · 2 hulls');
        const kids = wing.rows.filter((r): r is Extract<GlanceRowT, { kind: 'group' }> => r.kind === 'group').map((r) => [r.group.key, r.group.counts.hulls]);
        expect(kids).toEqual([['medevac', 2], ['escort', 1]]);
    });

    it('a ship kept private is counted where its tile stands and never described: no model, size, role or state', () => {
        const tree = M.buildGlance([src('alpha', null, [hullTile(CUTLASS), WITHHELD, WITHHELD])]);
        const g = (tree.rows[0] as Extract<typeof tree.rows[0], { kind: 'group' }>).group;
        expect(g.rows).toHaveLength(1);
        expect(M.groupLine(g)).toBe('1 hull · 2 kept private · Medical');
        expect(tree.counts.withheld).toBe(2);
        expect(tree.counts.hulls).toBe(1);
        expect(Object.values(tree.counts.sizes).reduce((a, b) => a + b, 0)).toBe(1);
        expect(Object.values(tree.counts.states).reduce((a, b) => a + b, 0)).toBe(1);
        expect(tree.counts.roles).toEqual({ medical: 1 });
    });

    it('a stored formation: its groups in their order, loose slots under "Not in a group", a command group\'s commander only', () => {
        const view = {
            id: 'd', name: 'Standing fleet', kind: 'formation', isTemplate: false, fromTemplate: null, updatedAt: null,
            layout: { status: 'ok', withheld: 1, elements: [
                { id: 'b', name: 'BRAVO', purpose: '', col: 0, row: 4, cols: 4, rows: 2, sortOrder: 1, group: { id: 9, name: 'Medevac', commanderId: 12 }, hollow: false },
                { id: 'a', name: 'ALPHA', purpose: 'Search', col: 0, row: 0, cols: 4, rows: 2, sortOrder: 0, group: null, hollow: null },
            ], nodes: [
                { id: 'n1', elementId: 'a', col: 0, row: 0, sortOrder: 0, tile: hullTile(CUTLASS) },
                { id: 'n2', elementId: 'b', col: 0, row: 4, sortOrder: 0, tile: WITHHELD },
                { id: 'n3', elementId: null, col: 9, row: 9, sortOrder: 0, tile: empty('small', 'escort') },
            ] },
        } as unknown as DiagramView;
        const tree = M.glanceOfFormation(view);
        expect(tree?.rows.map((r) => r.kind === 'group' ? `${r.group.name}:${r.group.commander === undefined ? '-' : r.group.commander}:${r.group.type ?? ''}` : r.key))
            .toEqual(['ALPHA:-:Search', 'BRAVO:12:', 'Not in a group:-:']);
        expect(tree?.counts).toMatchObject({ hulls: 1, slots: 1, withheld: 1 });
        expect(M.glanceOfFormation({ ...view, layout: { status: 'unavailable' } } as unknown as DiagramView)).toBeNull();
    });

    it('a ship the operation cannot have because it is on loan then is a blocker in risk, never the mild On loan', () => {
        const blocked = hullTile(CUTLASS);
        (blocked as unknown as { reasons: string[] }).reasons = ['on_loan'];
        expect(M.glanceStateOf(blocked as Extract<DiagramTileView, { kind: 'hull' }>)).toEqual({ state: 'down', word: 'On loan then' });
        expect(M.GLANCE_STATE_TONE.down).toBe('risk');
        // A ship only lent out stays On loan.
        expect(M.glanceStateOf(hullTile(CUTLASS, { lentOut: true }) as Extract<DiagramTileView, { kind: 'hull' }>)).toEqual({ state: 'loan', word: 'On loan' });
        // Beside a ship needing work, the node says the blocker, not the work.
        const g = (M.buildGlance([src('g', null, [blocked, hullTile(CARRACK, { condition: 'needs_work' }, 'large')])]).rows[0] as Extract<GlanceRowT, { kind: 'group' }>).group;
        expect(M.stateNote(g.counts.states)).toEqual({ word: '1 unavailable', state: 'down' });
    });

    it('a reading\'s ships kept private are under nothing: counted at the root alone', () => {
        const tree = M.glanceOfPlaces([{ key: 'g:1', parentKey: null, kind: 'group', name: 'Medical', type: 'Flight', commanderId: null, site: null, hollow: null, tiles: [] }], [], 3);
        expect(tree.counts.withheld).toBe(3);
        expect((tree.rows[0] as Extract<typeof tree.rows[0], { kind: 'group' }>).group.counts.withheld).toBe(0);
    });

    it('depth: groups at chain depth 2 and below start closed; level one and two start open', () => {
        const tree = M.buildGlance([src('l0', null, [hullTile(CUTLASS)]), src('l1', 'l0', [hullTile(CUTLASS)]), src('l2', 'l1', [hullTile(CUTLASS)])]);
        expect([...M.initialOpen(tree)].sort()).toEqual(['l0', 'l1']);
    });

    it('size: a node with more than 12 rows starts closed; the first draw opens groups only while their rows fit its budget', () => {
        const models = Array.from({ length: M.GLANCE_WIDE + 1 }, (_, i) => hullTile({ id: 100 + i, name: `Model ${i}` }));
        const tree = M.buildGlance([src('wide', null, models), src('narrow', null, [hullTile(CUTLASS)])]);
        expect(M.initialOpen(tree).has('wide')).toBe(false);
        // However large the first draw's budget, a node of more than 12 rows starts closed with its counts.
        expect(M.initialOpen(tree, 1000).has('wide')).toBe(false);
        expect(M.initialOpen(tree, 1000).has('narrow')).toBe(true);
        expect(M.initialOpen(tree).has('narrow')).toBe(true);
        const many = Array.from({ length: 10 }, (_, g) => src(`g${g}`, null, Array.from({ length: 10 }, (__, i) => hullTile({ id: 1000 + g * 10 + i, name: `M${g}-${i}` }))));
        const open = M.initialOpen(M.buildGlance(many));
        expect(open.size).toBe(Math.floor(M.GLANCE_FIRST_ROWS / 10));
    });
});

/** A fleet of 2,000 hulls: 40 wings, each of 5 squadrons of 10 hulls over 8 models. */
function bigFleet() {
    const sources = [];
    for (let w = 0; w < 40; w++) {
        sources.push(src(`w${w}`, null, []));
        for (let s = 0; s < 5; s++) sources.push(src(`w${w}s${s}`, `w${w}`, Array.from({ length: 10 }, (_, i) => hullTile({ id: 500 + ((w + s + i) % 8), name: `Model ${(w + s + i) % 8}` }))));
    }
    return M.buildGlance(sources);
}

describe('the tree: a deep and very large fleet', () => {
    it('2,000 hulls: the first draw is a few hundred elements, a page of top groups and a Show more', () => {
        const tree = bigFleet();
        expect(tree.counts.hulls).toBe(2000);
        const { container } = render(<GlanceTree tree={tree} label="Big fleet" rootName="Org" rootLine="Big · Chain of command" />);
        expect(container.querySelectorAll('*').length).toBeLessThan(500);
        const top = screen.getByRole('tree').querySelectorAll(':scope > [role="treeitem"][aria-level="1"]');
        expect(top.length).toBe(M.GLANCE_PAGE + 1);
        expect(screen.getByText(`Show ${M.GLANCE_PAGE} more · ${40 - M.GLANCE_PAGE} not shown`)).toBeTruthy();
    });

    it('Expand all opens, a press at a time, breadth first only what its row budget holds: a press never draws thousands of elements', () => {
        const tree = bigFleet();
        const { container } = render(<GlanceTree tree={tree} label="Big fleet" rootName="Org" rootLine="Big" />);
        const items = () => container.querySelectorAll('[role="treeitem"]').length;
        const before = items();
        fireEvent.click(screen.getByTestId('glance-expand-all'));
        const first = items();
        expect(first - before).toBeLessThanOrEqual(M.GLANCE_EXPAND_ROWS);
        expect(first - before).toBeGreaterThan(M.GLANCE_EXPAND_ROWS / 2);
        expect(container.querySelectorAll('*').length).toBeLessThan(2000);
        // No named hull is drawn until its model opens; no open node draws more than a page and its Show more.
        expect(container.querySelectorAll('[data-glance-hull-name]').length).toBe(0);
        for (const g of Array.from(container.querySelectorAll('[role="group"]'))) expect(g.querySelectorAll(':scope > [role="treeitem"]').length).toBeLessThanOrEqual(M.GLANCE_PAGE + 1);
        // The next press starts from what is open: it opens more, again within its budget.
        fireEvent.click(screen.getByTestId('glance-expand-all'));
        expect(items()).toBeGreaterThan(first);
        expect(items() - first).toBeLessThanOrEqual(M.GLANCE_EXPAND_ROWS);
    });

    it('an ordinary fleet (10 squadrons of 8 models): what one press leaves closed, the next press opens', () => {
        const tree = M.buildGlance(Array.from({ length: 10 }, (_, g) => src(`s${g}`, null, Array.from({ length: 8 }, (__, i) => hullTile({ id: 100 + g * 8 + i, name: `M${g}-${i}` })))));
        const { container } = render(<GlanceTree tree={tree} label="Ordinary" rootName="Org" rootLine="Ordinary" />);
        const closed = () => container.querySelectorAll('[data-glance-group][aria-expanded="false"]').length;
        fireEvent.click(screen.getByTestId('glance-expand-all'));
        expect(closed()).toBeLessThan(10);
        fireEvent.click(screen.getByTestId('glance-expand-all'));
        expect(closed()).toBe(0);
        // A model opened by hand stays open through a press.
        const model = container.querySelector('[data-glance-model]') as HTMLElement;
        fireEvent.click(model.querySelector('[data-glance-model-row]') as HTMLElement);
        expect(model.getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(screen.getByTestId('glance-expand-all'));
        expect(model.getAttribute('aria-expanded')).toBe('true');
    });

    it('Expand all opens every group of a fleet its budget holds, the deep ones included', () => {
        const tree = M.buildGlance([src('wing', null, []), src('medevac', 'wing', [hullTile(CUTLASS)]), src('deep', 'medevac', [hullTile(CARRACK, {}, 'large')])]);
        const { container } = render(<GlanceTree tree={tree} label="Small" rootName="Org" rootLine="Small" />);
        expect([...container.querySelectorAll('[aria-expanded="true"][data-glance-group]')].map((e) => e.getAttribute('data-glance-key'))).toEqual(['wing', 'medevac']);
        fireEvent.click(screen.getByTestId('glance-expand-all'));
        expect([...container.querySelectorAll('[aria-expanded="true"][data-glance-group]')].map((e) => e.getAttribute('data-glance-key'))).toEqual(['wing', 'medevac', 'deep']);
        fireEvent.click(screen.getByTestId('glance-collapse-all'));
        expect(container.querySelectorAll('[aria-expanded="true"]')).toHaveLength(0);
    });
});

describe('the tree: the ARIA tree pattern', () => {
    const small = () => M.buildGlance([
        src('wing', null, []),
        src('medevac', 'wing', [hullTile(CUTLASS), hullTile(CUTLASS), hullTile(CARRACK, {}, 'large')], { commander: 12 }),
        src('deep', 'medevac', [hullTile(CUTLASS)]),
    ]);
    const item = (name: string) => screen.getByText(name).closest('[role="treeitem"]') as HTMLElement;

    it('one tab stop; Up and Down move; Right opens and steps in; Left closes and steps out; Home and End', () => {
        render(<GlanceTree tree={small()} label="Small" rootName="Org" rootLine="Small" />);
        const tree = screen.getByRole('tree');
        expect(tree.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);
        const wing = item('WING');
        expect(wing.getAttribute('tabindex')).toBe('0');
        wing.focus();
        fireEvent.keyDown(wing, { key: 'ArrowDown' });
        const medevac = item('MEDEVAC');
        expect(document.activeElement).toBe(medevac);
        // DEEP is at depth 2: closed.
        const deep = item('DEEP');
        expect(deep.getAttribute('aria-expanded')).toBe('false');
        deep.focus();
        fireEvent.keyDown(deep, { key: 'ArrowRight' });
        expect(item('DEEP').getAttribute('aria-expanded')).toBe('true');
        fireEvent.keyDown(item('DEEP'), { key: 'ArrowRight' });
        expect((document.activeElement as HTMLElement).dataset.glanceModel).toBe('');
        fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowLeft' });
        expect(document.activeElement).toBe(item('DEEP'));
        fireEvent.keyDown(item('DEEP'), { key: 'ArrowLeft' });
        expect(item('DEEP').getAttribute('aria-expanded')).toBe('false');
        fireEvent.keyDown(item('DEEP'), { key: 'Home' });
        expect(document.activeElement).toBe(item('WING'));
        fireEvent.keyDown(item('WING'), { key: 'End' });
        // The last item drawn: MEDEVAC's own models come after the group under it.
        expect((document.activeElement as HTMLElement).textContent).toContain('Cutlass Red×2');
    });

    it('a model opens to its named hulls; Enter on a hull opens its record; a hull kept private is never named', () => {
        const onOpenHull = vi.fn();
        const tree = M.buildGlance([src('alpha', null, [hullTile(CUTLASS), hullTile(CUTLASS, { mine: true }), WITHHELD])]);
        render(<GlanceTree tree={tree} label="Alpha" rootName="Org" rootLine="Alpha" onOpenHull={onOpenHull} />);
        const model = screen.getByText('Cutlass Red').closest('[role="treeitem"]') as HTMLElement;
        expect(within(model).getByText('×2')).toBeTruthy();
        fireEvent.keyDown(model, { key: 'Enter' });
        expect(model.getAttribute('aria-expanded')).toBe('true');
        expect(screen.getByText('Yours')).toBeTruthy();
        const hull = screen.getByText('Hull 1').closest('[role="treeitem"]') as HTMLElement;
        fireEvent.keyDown(hull, { key: 'Enter' });
        expect(onOpenHull).toHaveBeenCalledWith(1);
        expect(screen.getByText('1 kept private')).toBeTruthy();
        expect(screen.getAllByRole('treeitem')).toHaveLength(4);
    });

    it('a node with more rows than a page draws a page, and Show more the next', () => {
        const models = Array.from({ length: M.GLANCE_PAGE + 3 }, (_, i) => hullTile({ id: 100 + i, name: `Model ${String(i).padStart(2, '0')}` }));
        render(<GlanceTree tree={M.buildGlance([src('wide', null, models)])} label="Wide" rootName="Org" rootLine="Wide" />);
        const wide = item('WIDE');
        expect(wide.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(wide);
        expect(wide.querySelectorAll('[data-glance-model]').length).toBe(M.GLANCE_PAGE);
        const moreRow = screen.getByText('Show 3 more · 3 not shown').closest('[role="treeitem"]') as HTMLElement;
        fireEvent.keyDown(moreRow, { key: 'Enter' });
        expect(wide.querySelectorAll('[data-glance-model]').length).toBe(M.GLANCE_PAGE + 3);
        expect(screen.queryByText(/not shown/)).toBeNull();
    });

    it('the tree stays one tab stop: a click moves it, Show more steps to the first row it adds, a chip\'s link off the tab stop is out of the tab order', () => {
        const models = Array.from({ length: M.GLANCE_PAGE + 2 }, (_, i) => hullTile({ id: 100 + i, name: `Model ${String(i).padStart(2, '0')}` }));
        render(<GlanceTree tree={M.buildGlance([src('wide', null, models, { commander: 12 }), src('next', null, [hullTile(CUTLASS)], { commander: 13 })])} label="Wide" rootName="Org" rootLine="Wide" />);
        const stops = () => Array.from(screen.getByRole('tree').querySelectorAll('[role="treeitem"][tabindex="0"]'));
        const link = (name: string) => screen.getByText(name) as HTMLAnchorElement;
        expect(stops()).toEqual([item('WIDE')]);
        // The tab stop's own commander is the next Tab (the keyboard's way to that member); another group's is not.
        expect(link('Member 12').tabIndex).toBe(0);
        expect(link('Member 13').tabIndex).toBe(-1);
        fireEvent.click(item('NEXT'));
        expect(stops()).toEqual([item('NEXT')]);
        expect(link('Member 12').tabIndex).toBe(-1);
        expect(link('Member 13').tabIndex).toBe(0);
        fireEvent.click(item('WIDE'));
        expect(stops()).toEqual([item('WIDE')]);
        const moreRow = screen.getByText('Show 2 more · 2 not shown').closest('[role="treeitem"]') as HTMLElement;
        moreRow.focus();
        fireEvent.keyDown(moreRow, { key: 'Enter' });
        expect(document.activeElement).toBe(item(`Model ${M.GLANCE_PAGE}`));
        expect(stops()).toEqual([document.activeElement]);
        // Off the group's row, its commander leaves the tab order.
        expect(link('Member 12').tabIndex).toBe(-1);
    });

    it('a hull row on the tab stop gives its owner\'s chip the next Tab; the rows not on it keep theirs out', () => {
        render(<GlanceTree tree={M.buildGlance([src('alpha', null, [hullTile(CUTLASS, { ownerId: 21 }), hullTile(CUTLASS, { ownerId: 22 })])])} label="A" rootName="Org" rootLine="A" onOpenHull={vi.fn()} />);
        const modelRow = document.querySelector('[data-glance-model-row]') as HTMLElement;
        fireEvent.click(modelRow);
        const model = modelRow.closest('[role="treeitem"]') as HTMLElement;
        model.focus();
        fireEvent.keyDown(model, { key: 'ArrowDown' });
        const hull1 = item('Hull 1');
        expect(document.activeElement).toBe(hull1);
        expect((within(hull1).getByText('Member 21') as HTMLAnchorElement).tabIndex).toBe(0);
        expect((screen.getByText('Member 22') as HTMLAnchorElement).tabIndex).toBe(-1);
    });

    it('an opened model draws a page of its hulls, never all of them; Show more steps to the first hull it adds', () => {
        const onOpenHull = vi.fn();
        render(<GlanceTree tree={M.buildGlance([src('reserve', null, Array.from({ length: 30 }, () => hullTile(CUTLASS)))])} label="R" rootName="Org" rootLine="R" onOpenHull={onOpenHull} />);
        const model = document.querySelector('[data-glance-model]') as HTMLElement;
        expect(model.querySelector('[data-glance-count]')?.textContent).toBe('×30');
        fireEvent.click(model.querySelector('[data-glance-model-row]') as HTMLElement);
        expect(model.querySelectorAll('[data-glance-hull-name]')).toHaveLength(M.GLANCE_PAGE);
        const moreRow = within(model).getByText(`Show ${M.GLANCE_PAGE} more · ${30 - M.GLANCE_PAGE} not shown`).closest('[role="treeitem"]') as HTMLElement;
        moreRow.focus();
        fireEvent.keyDown(moreRow, { key: 'Enter' });
        expect(model.querySelectorAll('[data-glance-hull-name]')).toHaveLength(2 * M.GLANCE_PAGE);
        expect(document.activeElement).toBe(item(`Hull ${M.GLANCE_PAGE + 1}`));
        expect(within(model).getByText(`Show ${30 - 2 * M.GLANCE_PAGE} more · ${30 - 2 * M.GLANCE_PAGE} not shown`)).toBeTruthy();
        expect(onOpenHull).not.toHaveBeenCalled();
    });
});

const item = (name: string) => screen.getByText(name).closest('[role="treeitem"]') as HTMLElement;

describe('the tree: a press, a phone, the report picture and the way back', () => {
    const formation = () => M.glanceOfFormation({
        id: 'd', name: 'Standing fleet', kind: 'formation', isTemplate: false, fromTemplate: null, updatedAt: null,
        layout: { status: 'ok', withheld: 0, elements: [{ id: 'a', name: 'ALPHA', purpose: 'Deep recon of Pyro jump', col: 0, row: 0, cols: 4, rows: 2, sortOrder: 0, group: null, hollow: false }],
            nodes: [
                { id: 'n1', elementId: 'a', col: 0, row: 0, sortOrder: 0, tile: hullTile(CUTLASS) },
                { id: 'n2', elementId: 'a', col: 1, row: 0, sortOrder: 1, tile: hullTile(CARRACK, {}, 'large') },
                { id: 'n3', elementId: 'a', col: 2, row: 0, sortOrder: 2, tile: empty('medium', 'medical') },
            ] },
    } as unknown as DiagramView)!;
    const group = () => document.querySelector('[data-glance-key="e:a"]') as HTMLElement;

    it('a press in an open node\'s child list (the gap between rows, the indent) leaves it open; a press on its own row closes it', () => {
        render(<GlanceTree tree={formation()} label="F" rootName="Org" rootLine="F" />);
        expect(group().getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(group().querySelector(':scope > ul[role="group"]') as HTMLElement);
        expect(group().getAttribute('aria-expanded')).toBe('true');
        // The same for an open model's list of hulls.
        const model = group().querySelector('[data-glance-model]') as HTMLElement;
        fireEvent.click(model.querySelector('[data-glance-model-row]') as HTMLElement);
        expect(model.getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(model.querySelector(':scope > ul[role="group"]') as HTMLElement);
        expect(model.getAttribute('aria-expanded')).toBe('true');
        expect(group().getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(screen.getByText('ALPHA'));
        expect(group().getAttribute('aria-expanded')).toBe('false');
    });

    it('on a phone every row stands at the 44px touch floor: a model, a hull, an empty slot and Show more', () => {
        const models = Array.from({ length: M.GLANCE_PAGE + 1 }, (_, i) => hullTile({ id: 100 + i, name: `Model ${String(i).padStart(2, '0')}` }));
        render(<GlanceTree tree={M.buildGlance([src('wide', null, [...models, empty('small', null)])])} label="W" rootName="Org" rootLine="W" onOpenHull={vi.fn()} />);
        fireEvent.click(screen.getByText('WIDE'));
        const modelRow = document.querySelector('[data-glance-model-row]') as HTMLElement;
        fireEvent.click(modelRow);
        const rows = [
            modelRow,
            screen.getByText('Hull 1').closest('[role="treeitem"]') as HTMLElement,
            document.querySelector('[data-glance-more]') as HTMLElement,
        ];
        fireEvent.keyDown(rows[2], { key: 'Enter' });
        rows.push(document.querySelector('[data-glance-empty-slot]') as HTMLElement);
        for (const r of rows) expect(r).toHaveClass('max-md:min-h-11', 'items-center');
    });

    it('the report picture: a group\'s name, its purpose and a hull\'s name are marked classified, as the tiles mark them', () => {
        render(<GlanceTree tree={formation()} label="F" rootName="Org" rootLine="F" />);
        fireEvent.click(group().querySelector('[data-glance-model-row]') as HTMLElement);
        for (const text of ['ALPHA', 'Deep recon of Pyro jump', 'Hull 2']) {
            expect(screen.getByText(text)).toHaveAttribute('data-capture', 'classified');
        }
    });

    it('the way back: a tree drawn again under its key has the same groups open, the same pages and the same tab stop', () => {
        const models = Array.from({ length: M.GLANCE_PAGE + 3 }, (_, i) => hullTile({ id: 100 + i, name: `Model ${String(i).padStart(2, '0')}` }));
        const tree = M.buildGlance([src('wide', null, models), src('next', null, [hullTile(CUTLASS)])]);
        render(<GlanceTree tree={tree} label="W" rootName="Org" rootLine="W" memoryKey="1|d|formation" />);
        fireEvent.click(item('NEXT'));
        expect(item('NEXT').getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(item('WIDE'));
        fireEvent.keyDown(screen.getByText(/not shown/).closest('[role="treeitem"]') as HTMLElement, { key: 'Enter' });
        expect(item('WIDE').querySelectorAll('[data-glance-model]').length).toBe(M.GLANCE_PAGE + 3);
        cleanup();
        // A group the kept tree did not know opens as the first draw would open it.
        const grown = M.buildGlance([src('wide', null, models), src('next', null, [hullTile(CUTLASS)]), src('added', null, [hullTile(CUTLASS)])]);
        render(<GlanceTree tree={grown} label="W" rootName="Org" rootLine="W" memoryKey="1|d|formation" />);
        expect(item('NEXT').getAttribute('aria-expanded')).toBe('false');
        expect(item('WIDE').getAttribute('aria-expanded')).toBe('true');
        expect(item('WIDE').querySelectorAll('[data-glance-model]').length).toBe(M.GLANCE_PAGE + 3);
        expect(item('ADDED').getAttribute('aria-expanded')).toBe('true');
        expect(Array.from(screen.getByRole('tree').querySelectorAll('[tabindex="0"]'))).toEqual([item(`Model ${M.GLANCE_PAGE}`)]);
        cleanup();
        // Another key is another tree: it opens as the first draw.
        render(<GlanceTree tree={tree} label="W" rootName="Org" rootLine="W" memoryKey="1|d|command" />);
        expect(item('NEXT').getAttribute('aria-expanded')).toBe('true');
        expect(item('WIDE').getAttribute('aria-expanded')).toBe('false');
    });

    it('a hull\'s record and Back: the tree is gone meanwhile, and returns as it was left, focus on the hull\'s row once', () => {
        const tree = () => M.buildGlance([src('alpha', null, [hullTile(CUTLASS)]), src('bravo', null, [hullTile(CARRACK, {}, 'large'), hullTile(CUTLASS), hullTile(CUTLASS)])]);
        const onOpenHull = vi.fn();
        const draw = () => { nextId = 1; render(<GlanceTree tree={tree()} label="F" rootName="Org" rootLine="F" onOpenHull={onOpenHull} memoryKey="1|d|formation" />); };
        draw();
        expect(item('ALPHA').getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(screen.getByText('ALPHA'));
        const cutlass = () => within(item('BRAVO')).getByText('Cutlass Red').closest('[role="treeitem"]') as HTMLElement;
        fireEvent.click(within(cutlass()).getByText('Cutlass Red'));
        expect(cutlass().getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(screen.getByText('Hull 4'));
        expect(onOpenHull).toHaveBeenCalledWith(4);
        // The shell shows the hull's record in the page's place: the tree is gone, then drawn again on Back.
        cleanup();
        draw();
        expect(item('ALPHA').getAttribute('aria-expanded')).toBe('false');
        expect(cutlass().getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(item('Hull 4'));
        expect(Array.from(screen.getByRole('tree').querySelectorAll('[role="treeitem"][tabindex="0"]'))).toEqual([item('Hull 4')]);
        // Drawn again with no hull opened since (Edit layout and back), it keeps the layout and takes no focus.
        cleanup();
        draw();
        expect(cutlass().getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(document.body);
    });
});

describe('the band: the fleet in one line of figures', () => {
    it('hulls, kept private and empty slots; by size; the state bar in words; roles', () => {
        const tree = M.buildGlance([src('a', null, [hullTile(CUTLASS), hullTile(CARRACK, { condition: 'in_repair' }, 'large', 'transport_salvage'), empty('small', null), WITHHELD])]);
        render(<GlanceSummary counts={tree.counts} />);
        expect(screen.getByLabelText('What is on this diagram').textContent).toContain('1 kept private · 1 empty slot');
        expect(screen.getByRole('img', { name: '1 ready, 1 in repair' })).toBeTruthy();
        expect(document.querySelector('[data-summary-size="large"]')?.textContent).toBe('1 Large');
        expect(document.querySelector('[data-summary-role="transport_salvage"]')?.textContent).toBe('1 Transport & salvage');
    });
});

describe('the ship glyph (a static kit part): drawn length is hull size', () => {
    const SIZES = ['vehicle', 'snub', 'small', 'medium', 'large', 'capital'] as const;

    it('each size is drawn longer than the one below it; a size not known is the diamond, never a guessed ship', () => {
        const { container } = render(<span>{SIZES.map((s) => <ShipGlyph key={s} size={s} />)}<ShipGlyph size={null} /></span>);
        const widths = Array.from(container.querySelectorAll('svg')).map((s) => Number(s.getAttribute('width')));
        for (let i = 1; i < 6; i++) expect(widths[i]).toBeGreaterThan(widths[i - 1]);
        const unknown = container.querySelectorAll('svg')[6];
        expect(unknown.getAttribute('data-ship-glyph')).toBe('unknown');
        expect(unknown.querySelector('path')?.getAttribute('d')).not.toBe(container.querySelectorAll('svg')[0].querySelector('path')?.getAttribute('d'));
    });

    it('an empty slot is the outline dashed; unnamed it is hidden from assistive tech, named it is an image', () => {
        const { container } = render(<span><ShipGlyph size="medium" empty /><ShipGlyph size="large" label="Large" /></span>);
        const [slot, named] = Array.from(container.querySelectorAll('svg'));
        expect(slot.querySelector('path')?.getAttribute('fill')).toBe('none');
        expect(slot.querySelector('path')?.getAttribute('stroke-dasharray')).toBe('2 2');
        expect(slot.getAttribute('aria-hidden')).toBe('true');
        expect(named.getAttribute('aria-hidden')).toBeNull();
        expect(screen.getByRole('img', { name: 'Large' })).toBe(named);
        cleanup();
        render(<ShipGlyphLegend sizes={['large', 'snub']} />);
        expect(screen.getAllByRole('img').map((i) => i.getAttribute('aria-label'))).toEqual(['Snub', 'Large']);
    });

    it('the tree\'s key names the sizes it draws and no other', () => {
        const tree = M.buildGlance([src('a', null, [hullTile(CUTLASS), hullTile(CARRACK, {}, 'large')])]);
        render(<GlanceTree tree={tree} label="A" rootName="Org" rootLine="A" />);
        const key = document.querySelector('[data-glyph-legend]') as HTMLElement;
        expect(within(key).getAllByRole('img').map((i) => i.getAttribute('aria-label'))).toEqual(['Small', 'Large']);
    });
});
