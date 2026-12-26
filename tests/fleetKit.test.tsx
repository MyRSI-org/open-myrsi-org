import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { ChoiceCard, Comb, CrewRing, DiagramCard, DiagramGrid, DiagramNewCard, DiagramTile, ElementFrame, LoanCard, PageBar, StatStrip, WeekGrid, blockSpan } from '../components/shared/ui';

// =============================================================================
// The Fleet kit parts; the module bar (the kit PageBar since consolidation 1), StatStrip funnel, Comb capacity, WeekGrid, and ChoiceCard's compact tiles
// and dashed chip.
// =============================================================================

describe('the record bar', () => {
    function Bar() {
        const [back, setBack] = useState(0);
        return <PageBar icon="fa-rocket" crumbs={[{ label: 'Fleet', onClick: () => setBack((n) => n + 1) }, { label: `Cutlass Black ${back}` }]} />;
    }
    it('the way back is a crumb, the page you are on the h1 and aria-current; no section row', () => {
        render(<Bar />);
        const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Cutlass Black 0$/);
        expect(within(crumbs).getByText('Cutlass Black 0')).toHaveAttribute('aria-current', 'page');
        fireEvent.click(within(crumbs).getByRole('button', { name: 'Fleet' }));
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Cutlass Black 1$/);
        expect(screen.getAllByRole('navigation')).toHaveLength(1);
    });
});

describe('StatStrip variant="funnel"', () => {
    it('an ordered list of narrowing cells, the chevrons hidden from assistive tech, words in place of a number', () => {
        render(<StatStrip variant="funnel" cells={[
            { key: 'a', label: 'On paper', value: 47, sub: 'hulls registered' },
            { key: 'b', label: 'Shared with the org', value: 31 },
            { key: 'c', label: 'Crewable tonight', value: 'Not assessed', tone: 'accent' },
        ]} />);
        const list = screen.getByRole('list');
        expect(list).toHaveAttribute('data-stat-variant', 'funnel');
        expect(screen.getAllByRole('listitem')).toHaveLength(3);
        expect(list.querySelectorAll('.fa-chevron-right')).toHaveLength(2);
        expect(list.querySelectorAll('[aria-hidden="true"] .fa-chevron-right')).toHaveLength(2);
        expect(screen.getByText('Not assessed')).toBeInTheDocument();
    });
});

describe('Comb capacity mode (a berth)', () => {
    it('"6 of 8", taken teeth then empty ones, never a percentage', () => {
        render(<Comb held={6} capacity={8} />);
        const img = screen.getByRole('img', { name: '6 of 8.' });
        expect(img.querySelectorAll('[data-tooth="taken"]')).toHaveLength(6);
        expect(img.querySelectorAll('[data-tooth="empty"]')).toHaveLength(2);
        expect(img.textContent).not.toMatch(/%/);
    });
    it('over capacity is a warning drawn in the extra teeth and said in words', () => {
        render(<Comb held={9} capacity={8} />);
        const img = screen.getByRole('img', { name: '9 of 8. 1 over capacity.' });
        expect(img).toHaveAttribute('data-over', 'true');
        expect(img.querySelectorAll('[data-tooth="over"]')).toHaveLength(1);
    });
    it('without capacity the level comb is unchanged', () => {
        render(<Comb held={3} level={5} />);
        expect(screen.getByRole('img', { name: /3 of 5\. 2 below level\./ })).toBeInTheDocument();
    });
});

describe('WeekGrid', () => {
    const week = new Date(2026, 8, 14);
    const at = (d: number, hr: number) => new Date(week.getTime() + d * 86_400_000 + hr * 3_600_000).toISOString();

    it('blockSpan places a block across the days it covers and clips it to the span', () => {
        const start = week.getTime();
        expect(blockSpan(at(1, 0), at(3, 0), start, 7)).toEqual({ left: 1 / 7, width: 2 / 7 });
        expect(blockSpan(at(-2, 0), at(1, 0), start, 7)).toEqual({ left: 0, width: 1 / 7 });
        expect(blockSpan(at(8, 0), at(9, 0), start, 7)).toBeNull();
        expect(blockSpan('nope', at(1, 0), start, 7)).toBeNull();
    });

    it('a grid with one cell in the tab order; arrows move it; Enter opens a block or picks a free cell', () => {
        const onCell = vi.fn();
        const onOpen = vi.fn();
        render(<WeekGrid weekStart={week} caption="Hull bookings" onCell={onCell}
            rows={[{ key: 'a', label: 'ALBATROSS' }, { key: 'b', label: 'MERCY', tag: 'Needs work' }]}
            blocks={[{ key: 'x', row: 'a', startsAt: at(0, 20), endsAt: at(0, 23), label: 'Rusted Crown', state: 'held', onOpen }]} />);
        const grid = screen.getByRole('grid', { name: 'Hull bookings' });
        const cells = screen.getAllByRole('gridcell');
        expect(cells).toHaveLength(14);
        expect(cells.filter((c) => c.getAttribute('tabindex') === '0')).toHaveLength(1);
        expect(cells[0]).toHaveAccessibleName(/ALBATROSS, .*Booked: Rusted Crown/);
        fireEvent.keyDown(cells[0], { key: 'Enter' });
        expect(onOpen).toHaveBeenCalledTimes(1);
        fireEvent.keyDown(cells[0], { key: 'ArrowRight' });
        expect(document.activeElement).toBe(cells[1]);
        fireEvent.keyDown(cells[1], { key: 'Enter' });
        expect(onCell).toHaveBeenCalledWith('a', expect.any(Date));
        expect(grid.querySelector('[data-block-state="held"]')).not.toBeNull();
        expect(screen.getByText('Needs work')).toBeInTheDocument();
    });
});

describe('LoanCard', () => {
    it('the five facts, "Not recorded" for what the record does not hold, the note quoted and marked', () => {
        render(<LoanCard hull="MERCY" model="Drake Cutlass Red" lentBy="M. Sovik" heldBy={null} outSince="8 Sep" dueBack={null} wentOut={{ word: 'Flyable', tone: 'ok' }}
            note={{ text: 'Please refuel.', fromOwner: true }} />);
        const card = screen.getByRole('article', { name: 'MERCY' });
        expect([...card.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['Lent by', 'Held by', 'Out since', 'Due back', 'Went out']);
        expect(card.querySelector('[data-loan-fact="held"] dd')).toHaveTextContent('Not recorded');
        expect(card.querySelector('[data-loan-fact="due"] dd')).toHaveTextContent('Not recorded');
        expect(card.querySelector('[data-loan-fact="went"] dd')).toHaveClass('text-ok');
        const note = card.querySelector('[data-loan-note]') as HTMLElement;
        expect(note).toHaveAttribute('data-capture', 'classified');
        expect(note).toHaveTextContent('Handover note from the owner: Please refuel.');
        expect(note.querySelector('q')).toHaveTextContent('Please refuel.');
        // The card's head is the accent.
        expect(screen.getByRole('heading', { name: 'MERCY' }).className).toMatch(/\btext-accent\b/);
    });

    it('overdue says how long in warn and marks the card; not overdue says nothing of it', () => {
        const { rerender } = render(<LoanCard hull="MERCY" lentBy="a" heldBy="b" outSince="x" dueBack="y" wentOut={null} overdueDays={2} />);
        expect(screen.getByRole('article', { name: 'MERCY, 2 days overdue' })).toHaveAttribute('data-overdue', 'true');
        expect(screen.getByText('2 days overdue')).toHaveClass('text-warn');
        expect(screen.getByText('y')).toHaveClass('text-warn');
        rerender(<LoanCard hull="MERCY" lentBy="a" heldBy="b" outSince="x" dueBack="y" wentOut={null} overdueDays={0} />);
        expect(screen.getByText('Overdue')).toBeInTheDocument();
        rerender(<LoanCard hull="MERCY" lentBy="a" heldBy="b" outSince="x" dueBack="y" wentOut={null} />);
        expect(screen.queryByText(/overdue/i)).toBeNull();
        expect(screen.getByRole('article')).not.toHaveAttribute('data-overdue');
    });

    it('draws only the acts it is given, the first primary; none given, no act column', () => {
        const onReturn = vi.fn();
        const { container, rerender } = render(<LoanCard hull="MERCY" lentBy="a" heldBy="b" outSince="x" dueBack="y" wentOut={null}
            acts={[{ key: 'return', label: 'Record the return', onClick: onReturn }, { key: 'extend', label: 'Extend the loan', onClick: () => undefined }]} />);
        expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Record the return', 'Extend the loan']);
        fireEvent.click(screen.getByRole('button', { name: 'Record the return' }));
        expect(onReturn).toHaveBeenCalledTimes(1);
        rerender(<LoanCard hull="MERCY" lentBy="a" heldBy="b" outSince="x" dueBack="y" wentOut={null} />);
        expect(screen.queryAllByRole('button')).toHaveLength(0);
        expect(container.querySelector('[data-loan-acts]')).toBeNull();
    });
});

describe('DiagramCard', () => {
    it('the name is the head (the accent, marked) and the one way in; the picture says the counts and is hidden from assistive tech', () => {
        const onOpen = vi.fn();
        const { container } = render(<DiagramCard name="Escort wing" kind="Formation" line="2 hulls · 1 empty slot · 3 kept private" marks={{ ships: 2, slots: 1, withheld: 3 }} onOpen={onOpen} />);
        const h3 = screen.getByRole('heading', { level: 3, name: 'Escort wing' });
        expect(h3).toHaveClass('text-accent');
        expect(h3).toHaveAttribute('data-capture', 'classified');
        expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Escort wing']);
        fireEvent.click(screen.getByRole('button', { name: 'Escort wing' }));
        expect(onOpen).toHaveBeenCalledTimes(1);
        const pic = container.querySelector('[data-diagram-picture]') as HTMLElement;
        expect(pic).toHaveAttribute('aria-hidden', 'true');
        expect(pic.querySelectorAll('[data-mark="ship"]')).toHaveLength(2);
        expect(pic.querySelectorAll('[data-mark="slot"]')).toHaveLength(1);
        expect(pic.querySelectorAll('[data-mark="kept"]')).toHaveLength(3);
        expect(screen.getByText('2 hulls · 1 empty slot · 3 kept private')).toBeInTheDocument();
    });

    it('the picture stops at eight marks (one row), each kind keeping one; lit only when told; no acts given, no act row', () => {
        const { container, rerender } = render(<DiagramCard name="Big" kind="Task" line="40 hulls" marks={{ ships: 40, slots: 5, withheld: 5 }} />);
        expect(container.querySelectorAll('[data-mark]')).toHaveLength(8);
        // Each kind keeps a mark: six hulls, one empty slot, one kept private.
        expect(['ship', 'slot', 'kept'].map((k) => container.querySelectorAll('[data-mark="' + k + '"]').length)).toEqual([6, 1, 1]);
        expect(container.querySelector('[data-diagram-card]')).not.toHaveAttribute('data-lit');
        expect(container.querySelector('[data-diagram-acts]')).toBeNull();
        expect(screen.queryAllByRole('button')).toHaveLength(0);
        const onRename = vi.fn();
        rerender(<DiagramCard name="Big" kind="Task" line="40 hulls" marks={{ ships: 40, slots: 5, withheld: 5 }} lit acts={[{ key: 'rename', label: 'Rename', onClick: onRename }]} />);
        expect(container.querySelector('[data-diagram-card]')).toHaveAttribute('data-lit', 'true');
        fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
        expect(onRename).toHaveBeenCalledTimes(1);
    });

    it('New diagram is one button with 1m’s words', () => {
        const onClick = vi.fn();
        render(<DiagramNewCard onClick={onClick} />);
        const b = screen.getByRole('button');
        expect(b).toHaveTextContent("New diagramBlank, from a template, or from an operation's ORBAT");
        fireEvent.click(b);
        expect(onClick).toHaveBeenCalledTimes(1);
    });
});

describe('DiagramGrid, ElementFrame, DiagramTile and CrewRing', () => {
    it('a group is a labelled area whose head is the accent (marked); its tiles sit at their cells, relative to it', () => {
        render(
            <DiagramGrid cols={10} rows={6} label="RUSTED CROWN">
                <ElementFrame area={{ col: 2, row: 1, cols: 6, rows: 3 }} name="ALPHA" purpose="Search" line="6 of 8 crew" lineTone="warn">
                    <DiagramTile area={{ col: 4, row: 2, cols: 3, rows: 2 }} origin={{ col: 2, row: 1 }} kind="hull" name="ALBATROSS" model="RSI Carrack · Large"
                        rung="Pledge" state={{ word: 'Needs medic', tone: 'warn' }} crew={{ have: 2, of: 4 }} data-testid="t1" />
                </ElementFrame>
            </DiagramGrid>,
        );
        expect(screen.getByRole('group', { name: 'RUSTED CROWN' })).toBeInTheDocument();
        const head = screen.getByRole('heading', { level: 3 });
        expect(head).toHaveTextContent('ALPHA · Search · 6 of 8 crew');
        expect(head).toHaveClass('text-accent');
        expect(within(head).getByText('ALPHA')).toHaveAttribute('data-capture', 'classified');
        expect(screen.getByRole('group', { name: 'ALPHA · Search · 6 of 8 crew' })).toBeInTheDocument();
        const t = screen.getByTestId('t1');
        expect([t.style.getPropertyValue('--c'), t.style.getPropertyValue('--r'), t.style.getPropertyValue('--w'), t.style.getPropertyValue('--h')]).toEqual(['2', '1', '3', '2']);
        expect(within(t).getByRole('img', { name: '2 of 4 crew' })).toHaveTextContent('2/4');
        expect(t).toHaveTextContent('Needs medic');
        // No control given: a drawing, never a greyed button.
        expect(screen.queryAllByRole('button')).toHaveLength(0);
    });

    it('a part given a control is one button; an empty slot says its want; a ship kept private says nothing else', () => {
        const onClick = vi.fn();
        render(
            <DiagramGrid cols={6} rows={3} label="D">
                <DiagramTile area={{ col: 0, row: 0, cols: 1, rows: 1 }} kind="empty" want="Escort · Small" hint="Drop a ship or ask for one" control={{ onClick }} data-testid="e" />
                <DiagramTile area={{ col: 2, row: 0, cols: 1, rows: 1 }} kind="withheld" data-testid="w" />
            </DiagramGrid>,
        );
        fireEvent.click(screen.getByRole('button'));
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('e')).toHaveTextContent('Escort · SmallDrop a ship or ask for one');
        expect(screen.getByTestId('w').textContent).toBe('Kept private');
    });

    it('the crew ring: full is ok, short is warn; a crew the catalogue does not know draws no ring', () => {
        const { container, rerender } = render(<CrewRing have={4} of={4} />);
        expect(container.querySelector('[data-crew-ring]')).toHaveAttribute('data-tone', 'ok');
        rerender(<CrewRing have={1} of={4} />);
        expect(container.querySelector('[data-crew-ring]')).toHaveAttribute('data-tone', 'warn');
        rerender(<CrewRing have={1} of={null} />);
        expect(container.querySelector('[data-crew-ring]')).toBeNull();
    });
});

describe('ChoiceCard additions', () => {
    it('compact tiles are still one radio group (no dot), and a dashed chip is still a choice', () => {
        const onChange = vi.fn();
        const { container } = render(
            <>
                <ChoiceCard name="c" legend="Claim" density="compact" columns={4} value="visible" onChange={onChange}
                    options={[{ value: 'private', title: 'Private', icon: 'fa-lock' }, { value: 'visible', title: 'Visible', icon: 'fa-eye' }]} />
                <ChoiceCard name="b" legend="Berth" variant="chip" value={null} onChange={onChange} options={[{ value: 'none', title: 'Somewhere else', dashed: true }]} />
            </>,
        );
        expect(screen.getAllByRole('radio')).toHaveLength(3);
        expect(screen.getByLabelText('Visible')).toBeChecked();
        expect(container.querySelector('[data-choice="private"] .rounded-full.border')).toBeNull();
        expect(container.querySelector('[data-choice="none"]')?.className).toMatch(/border-dashed/);
        fireEvent.click(screen.getByLabelText('Somewhere else'));
        expect(onChange).toHaveBeenCalledWith('none');
    });
});
