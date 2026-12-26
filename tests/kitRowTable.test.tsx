import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, within } from '@testing-library/react';
import React, { useState } from 'react';
import RowTable, { Column } from '../components/shared/ui/surface/RowTable';

// RowTable. Behaviour only: roles, keyboard paths, aria state, the one shared grid
// template, what a pointer does vs the keyboard. jsdom does not lay out, so the band
// switch (`--rt-cols-*`) and the scroll floor are asserted as the values the component
// publishes, not as computed widths.

interface Ship {
    id: string;
    name: string;
    role: string;
    crew: number;
    status: string;
}

const SHIPS: Ship[] = [
    { id: 'a', name: 'Carrack Meridian', role: 'Explorer', crew: 6, status: 'Ready' },
    { id: 'b', name: 'Hercules C2', role: 'Freight', crew: 3, status: 'Docked' },
    { id: 'c', name: 'Hammerhead', role: 'Escort', crew: 9, status: 'Refit' },
];

const COLUMNS: Column<Ship>[] = [
    { key: 'name', header: 'Name', width: '2fr', sortable: true, render: (s) => s.name },
    { key: 'role', header: 'Role', width: '120px', hideBelow: 'md', render: (s) => s.role },
    { key: 'crew', header: 'Crew', width: '80px', numeric: true, sortable: true, render: (s) => s.crew },
    { key: 'status', header: 'Status', width: '96px', render: (s) => s.status },
];

const rowKey = (s: Ship) => s.id;

const bodyRows = (table: HTMLElement) => {
    const groups = within(table).getAllByRole('rowgroup');
    return within(groups[1]).getAllByRole('row');
};

describe('RowTable — structure', () => {
    it('is an ARIA table named by the caption, with columnheaders and cells', () => {
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        const table = getByRole('table', { name: 'Fleet' });
        const headers = within(table).getAllByRole('columnheader');
        expect(headers.map((h) => h.textContent)).toEqual(['Name', 'Role', 'Crew', 'Status']);
        const rows = bodyRows(table);
        expect(rows).toHaveLength(3);
        expect(within(rows[0]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Carrack Meridian', 'Explorer', '6', 'Ready']);
    });

    it('header and every row read the one grid template the root publishes per band', () => {
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        const table = getByRole('table');
        const [header] = within(within(table).getAllByRole('rowgroup')[0]).getAllByRole('row');
        const rows = bodyRows(table);
        const templates = new Set([header, ...rows].map((r) => r.style.gridTemplateColumns));
        expect(templates.size).toBe(1);
        expect([...templates][0]).toBe('var(--rt-cols)');
        // The templates are built from columns[].width: Role (hideBelow md) is absent at sm,
        // present from md; the phone template is a single stacked track.
        expect(table.style.getPropertyValue('--rt-cols-base')).toBe('minmax(0,1fr)');
        expect(table.style.getPropertyValue('--rt-cols-sm')).toBe('2fr 80px 96px');
        expect(table.style.getPropertyValue('--rt-cols-md')).toBe('2fr 120px 80px 96px');
        expect(table.style.getPropertyValue('--rt-cols-xl')).toBe('2fr 120px 80px 96px');
    });

    it('carries the [data-row-floor] scroll floor, one value per band, on rows not the plane', () => {
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        const table = getByRole('table');
        expect(table.hasAttribute('data-row-floor')).toBe(true);
        // sm: gutters 2.25 + 2fr→10 + 80px→5 + 96px→6 + two gaps 1.5 = 24.75rem; md adds 120px→7.5 and a gap.
        expect(table.style.getPropertyValue('--row-floor-base')).toBe('24.75rem');
        expect(table.style.getPropertyValue('--row-floor-md')).toBe('33rem');
        expect(table.style.getPropertyValue('--row-floor-2xl')).toBe('33rem');
        const rows = bodyRows(table);
        expect(rows[0].className).toContain('min-w-[max(100%,var(--row-floor))]');
        expect(table.className).not.toContain('min-w-[max(100%,var(--row-floor))]');
    });

    it('applies the density: 56px house rows, 44px compact', () => {
        const house = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        expect(bodyRows(house.getByRole('table'))[0].className).toContain('h-14');
        house.unmount();
        const compact = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" density="compact" />);
        expect(bodyRows(compact.getByRole('table'))[0].className).toContain('h-11');
    });

    it('numeric cells are mono tabular and never truncate; text cells truncate', () => {
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        const cells = within(bodyRows(getByRole('table'))[0]).getAllByRole('cell');
        const crew = cells[2];
        expect(crew.className).toContain('font-mono');
        expect(crew.className).toContain('tabular-nums');
        expect(crew.className).toContain('text-right');
        expect(crew.className).not.toContain('truncate');
        expect(cells[0].className).toContain('truncate');
    });

    it('hides banded and middle columns with the same classes on header and cell, phone keeps first + last', () => {
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        const table = getByRole('table');
        const headers = within(table).getAllByRole('columnheader');
        const cells = within(bodyRows(table)[0]).getAllByRole('cell');
        // Role: hideBelow md — hidden below md (which covers the phone too).
        expect(headers[1].className).toContain('max-md:hidden');
        expect(cells[1].className).toContain('max-md:hidden');
        // Crew: a middle column with no band — hidden on the phone only.
        expect(headers[2].className).toContain('max-sm:hidden');
        expect(cells[2].className).toContain('max-sm:hidden');
        // Name and Status are the phone pair: never hidden.
        for (const i of [0, 3]) {
            expect(headers[i].className).not.toMatch(/hidden/);
            expect(cells[i].className).not.toMatch(/hidden/);
        }
    });

    // Two columns may claim the phone pair with `phone: true`: the queue's desktop order puts STATUS first
    // and AGE last, which said nothing on a phone; STATUS + SERVICE is the identifying pair there.
    it('two columns claiming the phone pair are it; the first and last columns hide on the phone instead', () => {
        const columns: Column<Ship>[] = [
            { key: 'crew', header: 'Crew', width: '80px', numeric: true, render: (s) => s.crew },
            { key: 'name', header: 'Name', width: '2fr', phone: true, render: (s) => s.name },
            { key: 'status', header: 'Status', width: '96px', phone: true, render: (s) => s.status },
            { key: 'role', header: 'Role', width: '120px', render: (s) => s.role },
        ];
        const { getByRole } = render(<RowTable columns={columns} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        const table = getByRole('table');
        const headers = within(table).getAllByRole('columnheader');
        const cells = within(bodyRows(table)[0]).getAllByRole('cell');
        for (const i of [1, 2]) {
            expect(headers[i].className).not.toMatch(/hidden/);
            expect(cells[i].className).not.toMatch(/hidden/);
        }
        for (const i of [0, 3]) {
            expect(headers[i].className).toContain('max-sm:hidden');
            expect(cells[i].className).toContain('max-sm:hidden');
        }
    });

    it('renders the empty state as a row when there are no rows', () => {
        const { getByRole, getByText } = render(
            <RowTable columns={COLUMNS} rows={[]} rowKey={rowKey} caption="Fleet" emptyState="No ships match." />,
        );
        expect(getByText('No ships match.')).toHaveAttribute('role', 'cell');
        expect(bodyRows(getByRole('table'))).toHaveLength(1);
    });

    it('marks the selected row as the current one, and only that row', () => {
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" selectedKey="b" />);
        const rows = bodyRows(getByRole('table'));
        expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual([null, 'true', null]);
    });

    it('appends rowClassName to the row so the withheld row can be styled from outside', () => {
        const { getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" rowClassName={(s) => (s.id === 'c' ? 'is-withheld' : undefined)} />,
        );
        const rows = bodyRows(getByRole('table'));
        expect(rows[2].className).toContain('is-withheld');
        expect(rows[0].className).not.toContain('is-withheld');
    });

    it("rowTestId names each data row, so one row's cells read together", () => {
        const { getByRole, getByTestId } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" rowTestId={(s) => `ship-row-${s.id}`} />,
        );
        const rows = bodyRows(getByRole('table'));
        expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(SHIPS.map((s) => `ship-row-${s.id}`));
        expect(getByTestId('ship-row-a')).toHaveAttribute('role', 'row');
    });
});

describe('RowTable — sort', () => {
    it('prints the sort in words above the table and links it as the description', () => {
        const { getByRole, getByText } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" sort={{ key: 'name', dir: 'asc', label: 'Sorted by name, A to Z' }} onSort={() => undefined} />,
        );
        const table = getByRole('table', { description: 'Sorted by name, A to Z' });
        expect(table).toBeInTheDocument();
        expect(getByText('Sorted by name, A to Z').className).toContain('font-mono');
    });

    it('sets aria-sort on the active columnheader, none on the other sortable ones, nothing on the rest', () => {
        const { getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" sort={{ key: 'crew', dir: 'desc', label: 'Sorted by crew, largest first' }} onSort={() => undefined} />,
        );
        const headers = within(getByRole('table')).getAllByRole('columnheader');
        expect(headers[0].getAttribute('aria-sort')).toBe('none');
        expect(headers[2].getAttribute('aria-sort')).toBe('descending');
        expect(headers[3].hasAttribute('aria-sort')).toBe(false);
        // The active header is the accent one and carries the direction glyph.
        expect(within(headers[2]).getByRole('button').className).toContain('text-accent');
        expect(headers[2].querySelector('.fa-arrow-down')).not.toBeNull();
        expect(within(headers[0]).getByRole('button').className).not.toContain('text-accent');
    });

    it('the sort button calls onSort with the column key; non-sortable headers have no button', () => {
        const onSort = vi.fn();
        const { getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" sort={{ key: 'name', dir: 'asc', label: 'Sorted by name' }} onSort={onSort} />,
        );
        const headers = within(getByRole('table')).getAllByRole('columnheader');
        fireEvent.click(within(headers[2]).getByRole('button', { name: 'Crew' }));
        expect(onSort).toHaveBeenCalledTimes(1);
        expect(onSort).toHaveBeenCalledWith('crew');
        expect(within(headers[3]).queryByRole('button')).toBeNull();
    });

    it('renders no sort buttons at all without onSort, even for sortable columns', () => {
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        const headers = within(getByRole('table')).getAllByRole('columnheader');
        expect(within(headers[0]).queryByRole('button')).toBeNull();
        expect(headers[0].hasAttribute('aria-sort')).toBe(false);
    });
});

describe('RowTable — expand', () => {
    const renderExpanded = (s: Ship) => <p>Detail for {s.name}</p>;

    it('toggles aria-expanded and renders the region in place as the next row, nothing else changes', () => {
        const { getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" renderExpanded={renderExpanded} />,
        );
        const table = getByRole('table');
        expect(bodyRows(table)).toHaveLength(3);
        const toggle = within(bodyRows(table)[1]).getByRole('button', { name: 'Expand row' });
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(toggle.hasAttribute('aria-controls')).toBe(false);

        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(toggle.getAttribute('aria-label')).toBe('Collapse row');
        const rows = bodyRows(table);
        expect(rows).toHaveLength(4);
        const region = rows[2];
        expect(region.id).toBe(toggle.getAttribute('aria-controls'));
        expect(region).toHaveTextContent('Detail for Hercules C2');
        expect(region.className).toContain('animate-rise');
        // The other rows are untouched.
        expect(within(rows[0]).getByRole('button', { name: 'Expand row' }).getAttribute('aria-expanded')).toBe('false');
        expect(within(rows[3]).getByRole('button', { name: 'Expand row' })).toBeInTheDocument();

        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(bodyRows(table)).toHaveLength(3);
    });

    it('the region lists the columns hidden at narrow widths as a <dl>, each with its own band', () => {
        const { getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" renderExpanded={renderExpanded} />,
        );
        const table = getByRole('table');
        fireEvent.click(within(bodyRows(table)[0]).getByRole('button', { name: 'Expand row' }));
        const region = bodyRows(table)[1];
        const dl = region.querySelector('dl');
        expect(dl).not.toBeNull();
        const terms = Array.from(dl?.querySelectorAll('dt') ?? []).map((t) => t.textContent);
        // Role (hideBelow md) and Crew (a middle column, hidden on the phone); the pair never.
        expect(terms).toEqual(['Role', 'Crew']);
        const entries = Array.from(dl?.children ?? []);
        expect(entries[0].className).toContain('md:hidden');
        expect(entries[1].className).toContain('sm:hidden');
        expect(dl?.className).toContain('md:hidden');
        expect(region.querySelectorAll('dd')[1]).toHaveTextContent('6');
    });

    it('the expand button is its own affordance: it never fires onRowClick', () => {
        const onRowClick = vi.fn();
        const { getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" renderExpanded={renderExpanded} onRowClick={onRowClick} />,
        );
        const row = bodyRows(getByRole('table'))[0];
        const toggle = within(row).getByRole('button', { name: 'Expand row' });
        fireEvent.click(toggle);
        fireEvent.keyDown(toggle, { key: 'Enter' });
        fireEvent.keyDown(toggle, { key: ' ' });
        expect(onRowClick).not.toHaveBeenCalled();
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
    });

    it('is controlled by expandedKey when given, reporting the key and null through onExpand', () => {
        const onExpand = vi.fn();
        function Harness() {
            const [key, setKey] = useState<string | null>('a');
            return (
                <RowTable
                    columns={COLUMNS}
                    rows={SHIPS}
                    rowKey={rowKey}
                    caption="Fleet"
                    renderExpanded={renderExpanded}
                    expandedKey={key}
                    onExpand={(k) => { onExpand(k); setKey(k); }}
                />
            );
        }
        const { getByRole } = render(<Harness />);
        const table = getByRole('table');
        expect(bodyRows(table)).toHaveLength(4);
        expect(bodyRows(table)[1]).toHaveTextContent('Detail for Carrack Meridian');

        fireEvent.click(within(bodyRows(table)[0]).getByRole('button', { name: 'Collapse row' }));
        expect(onExpand).toHaveBeenLastCalledWith(null);
        expect(bodyRows(table)).toHaveLength(3);

        fireEvent.click(within(bodyRows(table)[2]).getByRole('button', { name: 'Expand row' }));
        expect(onExpand).toHaveBeenLastCalledWith('c');
        expect(bodyRows(table)[3]).toHaveTextContent('Detail for Hammerhead');
    });

    it('a controlled table does not open on its own when the parent ignores onExpand', () => {
        const { getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" renderExpanded={renderExpanded} expandedKey={null} />,
        );
        const table = getByRole('table');
        fireEvent.click(within(bodyRows(table)[0]).getByRole('button', { name: 'Expand row' }));
        expect(bodyRows(table)).toHaveLength(3);
    });
});

describe('RowTable — row activation', () => {
    it('rows are focusable only when onRowClick is given', () => {
        const plain = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        expect(bodyRows(plain.getByRole('table'))[0].hasAttribute('tabindex')).toBe(false);
        plain.unmount();
        const live = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" onRowClick={() => undefined} />);
        expect(bodyRows(live.getByRole('table'))[0].getAttribute('tabindex')).toBe('0');
    });

    it('click, Enter and Space on a focused row all call onRowClick with that row', () => {
        const onRowClick = vi.fn();
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" onRowClick={onRowClick} />);
        const rows = bodyRows(getByRole('table'));

        fireEvent.click(rows[0]);
        expect(onRowClick).toHaveBeenLastCalledWith(SHIPS[0]);

        rows[1].focus();
        expect(document.activeElement).toBe(rows[1]);
        fireEvent.keyDown(rows[1], { key: 'Enter' });
        expect(onRowClick).toHaveBeenLastCalledWith(SHIPS[1]);

        const space = fireEvent.keyDown(rows[2], { key: ' ' });
        expect(onRowClick).toHaveBeenLastCalledWith(SHIPS[2]);
        // Space is consumed so the scrollport does not page.
        expect(space).toBe(false);
        expect(onRowClick).toHaveBeenCalledTimes(3);
    });

    it('other keys on a row do nothing', () => {
        const onRowClick = vi.fn();
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" onRowClick={onRowClick} />);
        fireEvent.keyDown(bodyRows(getByRole('table'))[0], { key: 'ArrowDown' });
        fireEvent.keyDown(bodyRows(getByRole('table'))[0], { key: 'Tab' });
        expect(onRowClick).not.toHaveBeenCalled();
    });
});

describe('RowTable — tail', () => {
    it('states the honest count and offers Load more while rows remain', () => {
        const onLoadMore = vi.fn();
        const { getByText, getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={94} onLoadMore={onLoadMore} />,
        );
        expect(getByText('Rows 1–3 of 94')).toBeInTheDocument();
        fireEvent.click(getByRole('button', { name: 'Load more' }));
        expect(onLoadMore).toHaveBeenCalledTimes(1);
    });

    // The kit does not compare the two numbers it prints. `total` is usually a server snapshot
    // and the loaded count a live client-side length; the moment realtime grows the list under a
    // frozen count, `loaded < total` goes false while the server still holds more — so the CALLER
    // owns "is there more", and Load more renders iff `onLoadMore` is given.
    it('Load more is the caller\'s call: it renders iff onLoadMore is given, whatever the tail\'s numbers say', () => {
        const full = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={3} onLoadMore={() => undefined} />,
        );
        expect(full.getByText('Rows 1–3 of 3')).toBeInTheDocument();
        expect(full.getByRole('button', { name: 'Load more' })).toBeInTheDocument();
        full.unmount();
        // More rows than the total on screen (the count fell behind) — still the caller's call.
        const ahead = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={2} onLoadMore={() => undefined} />,
        );
        expect(ahead.getByRole('button', { name: 'Load more' })).toBeInTheDocument();
        ahead.unmount();
        const done = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={94} />);
        expect(done.getByText('Rows 1–3 of 94')).toBeInTheDocument();
        expect(done.queryByRole('button', { name: 'Load more' })).toBeNull();
        done.unmount();
        const empty = render(<RowTable columns={COLUMNS} rows={[]} rowKey={rowKey} caption="Fleet" total={0} />);
        expect(empty.getByText('Rows 0 of 0')).toBeInTheDocument();
        expect(empty.queryByRole('button', { name: 'Load more' })).toBeNull();
    });

    it('renders no tail without total', () => {
        const { queryByText } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" onLoadMore={() => undefined} />);
        expect(queryByText(/^Rows /)).toBeNull();
    });

    // The honest tail under a client-side narrowing: `rows` is what a search left on screen,
    // `loaded` is what was actually fetched. Both halves of the tail read the right number; a
    // narrowing never hides the button (the fetch is real).
    it('with `loaded` differing from the rows on screen, reads "N shown · M of total loaded" and keeps Load more', () => {
        const onLoadMore = vi.fn();
        const { getByText, getByRole, queryByText } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={312} loaded={250} onLoadMore={onLoadMore} />,
        );
        expect(getByText('3 shown · 250 of 312 loaded')).toBeInTheDocument();
        expect(queryByText(/^Rows /)).toBeNull();
        fireEvent.click(getByRole('button', { name: 'Load more' }));
        expect(onLoadMore).toHaveBeenCalledTimes(1);
    });

    it('with `loaded` equal to the rows, the tail is the plain "Rows 1–N of total"', () => {
        const { getByText } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={94} loaded={3} onLoadMore={() => undefined} />,
        );
        expect(getByText('Rows 1–3 of 94')).toBeInTheDocument();
    });

    it('`loaded` is a display count only: three of ninety-four shown, all ninety-four loaded, and Load more still follows onLoadMore alone', () => {
        const offered = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={94} loaded={94} onLoadMore={() => undefined} />,
        );
        expect(offered.getByText('3 shown · 94 of 94 loaded')).toBeInTheDocument();
        expect(offered.getByRole('button', { name: 'Load more' })).toBeInTheDocument();
        offered.unmount();
        const complete = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={94} loaded={94} />,
        );
        expect(complete.getByText('3 shown · 94 of 94 loaded')).toBeInTheDocument();
        expect(complete.queryByRole('button', { name: 'Load more' })).toBeNull();
    });

    it('a narrowing that leaves nothing on screen still counts what was loaded', () => {
        const { getByText, getByRole } = render(
            <RowTable columns={COLUMNS} rows={[]} rowKey={rowKey} caption="Fleet" total={94} loaded={50} onLoadMore={() => undefined} emptyState="Nothing matches." />,
        );
        expect(getByText('0 shown · 50 of 94 loaded')).toBeInTheDocument();
        expect(getByRole('button', { name: 'Load more' })).toBeInTheDocument();
    });

    it('`loadingMore` spins Load more and makes it inert, the label unchanged', () => {
        const onLoadMore = vi.fn();
        const { getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={94} onLoadMore={onLoadMore} loadingMore />,
        );
        const button = getByRole('button', { name: 'Load more' });
        expect(button).toHaveAttribute('aria-busy', 'true');
        expect(button).toBeDisabled();
        expect(button.querySelector('.animate-spin')).not.toBeNull();
        fireEvent.click(button);
        expect(onLoadMore).not.toHaveBeenCalled();
    });

    it('without `loadingMore`, Load more is live and carries no busy state', () => {
        const { getByRole } = render(
            <RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" total={94} onLoadMore={() => undefined} />,
        );
        const button = getByRole('button', { name: 'Load more' });
        expect(button).not.toHaveAttribute('aria-busy');
        expect(button).not.toBeDisabled();
    });

    // Load more goes inert while a page is in flight and unmounts with the last page, and either
    // one drops a keyboard reader's focus to <body> — the top of a 200-row page. The tail is the
    // polite live region that announces the landed count, and it takes focus when a load settles
    // so the reader's place is kept and the count is what they hear next.
    const tailProps = { columns: COLUMNS, rows: SHIPS, rowKey, caption: 'Fleet', total: 94 };

    it('the tail is a polite live region the keyboard can be sent to', () => {
        const { getByRole } = render(<RowTable {...tailProps} onLoadMore={() => undefined} />);
        const tail = getByRole('status');
        expect(tail.tagName).toBe('P');
        expect(tail).toHaveAttribute('aria-live', 'polite');
        expect(tail).toHaveAttribute('tabindex', '-1');
        expect(tail).toHaveTextContent('Rows 1–3 of 94');
    });

    it('when the last page lands and Load more unmounts, focus moves to the tail instead of falling to <body>', () => {
        const { getByRole, queryByRole, rerender } = render(<RowTable {...tailProps} onLoadMore={() => undefined} />);
        const button = getByRole('button', { name: 'Load more' });
        button.focus();
        expect(document.activeElement).toBe(button);
        // In flight: the button goes inert under the reader's focus.
        rerender(<RowTable {...tailProps} onLoadMore={() => undefined} loadingMore />);
        expect(getByRole('button', { name: 'Load more' })).toBeDisabled();
        // The last page: the caller withdraws Load more and the load settles in the same render.
        rerender(<RowTable {...tailProps} rows={SHIPS} total={3} loadingMore={false} />);
        expect(queryByRole('button', { name: 'Load more' })).toBeNull();
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement).toBe(getByRole('status'));
        expect(getByRole('status')).toHaveTextContent('Rows 1–3 of 3');
    });

    it('when a page lands with more to come, focus still moves from the inert button to the tail', () => {
        const { getByRole, rerender } = render(<RowTable {...tailProps} onLoadMore={() => undefined} />);
        getByRole('button', { name: 'Load more' }).focus();
        rerender(<RowTable {...tailProps} onLoadMore={() => undefined} loadingMore />);
        rerender(<RowTable {...tailProps} onLoadMore={() => undefined} loadingMore={false} />);
        expect(document.activeElement).toBe(getByRole('status'));
        // The button is back, live, one Tab away.
        expect(getByRole('button', { name: 'Load more' })).not.toBeDisabled();
    });

    it('a reader who moved elsewhere while the page was in flight keeps their place', () => {
        const { getByRole, getByLabelText, rerender } = render(
            <div>
                <input aria-label="Search" />
                <RowTable {...tailProps} onLoadMore={() => undefined} />
            </div>,
        );
        getByRole('button', { name: 'Load more' }).focus();
        rerender(
            <div>
                <input aria-label="Search" />
                <RowTable {...tailProps} onLoadMore={() => undefined} loadingMore />
            </div>,
        );
        getByLabelText('Search').focus();
        rerender(
            <div>
                <input aria-label="Search" />
                <RowTable {...tailProps} loadingMore={false} />
            </div>,
        );
        expect(document.activeElement).toBe(getByLabelText('Search'));
    });

    it('a mount that is not a settled load moves no focus', () => {
        render(<RowTable {...tailProps} onLoadMore={() => undefined} />);
        expect(document.activeElement).toBe(document.body);
    });
});

describe('what the fidelity found', () => {
    /**
     * A row is a target, but a control INSIDE a cell (a link to the member, a "Reassign"
     * button, a checkbox) is its own. Before the guard, a click on that control also
     * activated the row underneath it — two navigations from one click. The row now
     * yields to any interactive element between the click and itself; a click on plain
     * cell content still opens the row.
     */
    it('a click on a control inside a cell does not also activate the row', () => {
        const onRowClick = vi.fn();
        const onReassign = vi.fn();
        const columns: Column<Ship>[] = [
            ...COLUMNS,
            {
                key: 'actions',
                header: 'Actions',
                width: '120px',
                render: (s) => (
                    <>
                        <a href={`#ship-${s.id}`}>Open</a>
                        <button type="button" onClick={() => onReassign(s.id)}>Reassign</button>
                        <input type="checkbox" aria-label={`Select ${s.name}`} />
                        <span role="button" tabIndex={0}>Custom</span>
                    </>
                ),
            },
        ];
        const { getByRole } = render(<RowTable columns={columns} rows={SHIPS} rowKey={rowKey} caption="Fleet" onRowClick={onRowClick} />);
        const row = bodyRows(getByRole('table'))[0];
        fireEvent.click(within(row).getByRole('link', { name: 'Open' }));
        fireEvent.click(within(row).getByRole('button', { name: 'Reassign' }));
        fireEvent.click(within(row).getByRole('checkbox'));
        fireEvent.click(within(row).getByRole('button', { name: 'Custom' }));
        expect(onReassign).toHaveBeenCalledWith('a');
        expect(onRowClick).not.toHaveBeenCalled();
        // Plain content in the same row is still the row.
        fireEvent.click(within(row).getByText('Carrack Meridian'));
        expect(onRowClick).toHaveBeenCalledTimes(1);
        expect(onRowClick).toHaveBeenCalledWith(SHIPS[0]);
    });

    it('the scroll plane is a named region the keyboard can reach, so a wide table scrolls without a mouse', () => {
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        const region = getByRole('region', { name: 'Fleet' });
        expect(region.getAttribute('tabindex')).toBe('0');
        expect(region.className).toContain('overflow-x-auto');
    });
});

describe('RowTable — the withheld row', () => {
    type Entry = Ship | { id: string; withheld: { reason: string; level?: string; date?: string } };
    const ENTRIES: Entry[] = [
        SHIPS[0],
        { id: 'w1', withheld: { reason: 'Above your clearance', level: 'L5', date: '2026-09-11T08:40:00Z' } },
        SHIPS[1],
    ];
    const entryColumns: Column<Entry>[] = COLUMNS.map((c) => ({ ...c, render: (e: Entry) => ('name' in e ? c.render(e) : '') }));
    const entryKey = (e: Entry) => e.id;
    const withheld = (e: Entry) => ('withheld' in e ? e.withheld : null);

    it('keeps its place: the hatched row renders in position, counted, with no cells of the record', () => {
        const onRowClick = vi.fn();
        const { getByRole, getByText } = render(
            <RowTable columns={entryColumns} rows={ENTRIES} rowKey={entryKey} caption="Contact log" withheld={withheld} onRowClick={onRowClick} total={6} onLoadMore={() => undefined} />,
        );
        const rows = bodyRows(getByRole('table'));
        expect(rows).toHaveLength(3);
        const row = rows[1];
        expect(row.textContent).toContain('Withheld');
        expect(row.textContent).toContain('Above your clearance');
        expect(row.querySelector('.sf-hatch')).not.toBeNull();
        // One cell spanning every track — not a row of empty cells.
        const cells = within(row).getAllByRole('cell');
        expect(cells).toHaveLength(1);
        expect(cells[0].getAttribute('aria-colspan')).toBe(String(COLUMNS.length));
        // It is not a target: nothing to click, nothing to focus, nothing to expand.
        expect(row.hasAttribute('tabindex')).toBe(false);
        fireEvent.click(row);
        expect(onRowClick).not.toHaveBeenCalled();
        // The tail counts it.
        expect(getByText('Rows 1–3 of 6')).toBeInTheDocument();
    });

    it('a row the resolver passes over renders its columns as usual', () => {
        const { getByRole } = render(<RowTable columns={entryColumns} rows={ENTRIES} rowKey={entryKey} caption="Contact log" withheld={withheld} />);
        const rows = bodyRows(getByRole('table'));
        expect(within(rows[0]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Carrack Meridian', 'Explorer', '6', 'Ready']);
        expect(within(rows[2]).getAllByRole('cell')).toHaveLength(4);
    });

    it('without a resolver, nothing is withheld', () => {
        const { getByRole } = render(<RowTable columns={entryColumns} rows={ENTRIES} rowKey={entryKey} caption="Contact log" />);
        const rows = bodyRows(getByRole('table'));
        expect(rows[1].querySelector('.sf-hatch')).toBeNull();
        expect(within(rows[1]).getAllByRole('cell')).toHaveLength(4);
    });

    it('prints the withheld row\'s date in the viewer\'s prefs — the same zone and format as the sibling rows', () => {
        // Twenty minutes before midnight UTC: the one field Intel's allowlist sends is a date,
        // and which calendar day it lands on depends on the zone it is printed in.
        const late: Entry[] = [SHIPS[0], { id: 'w2', withheld: { reason: 'Above your clearance', date: '2026-09-11T23:40:00Z' } }];
        const utc = render(
            <RowTable columns={entryColumns} rows={late} rowKey={entryKey} caption="Contact log" withheld={withheld} prefs={{ timezone: 'UTC', dateFormat: 'iso_24h' }} />,
        );
        const time = bodyRows(utc.getByRole('table'))[1].querySelector('time');
        expect(time).not.toBeNull();
        expect(time).toHaveAttribute('datetime', '2026-09-11T23:40:00Z');
        expect(time).toHaveTextContent('2026-09-11');
        utc.unmount();

        // The viewer in Auckland (UTC+12 in September) is already on the 12th.
        const nz = render(
            <RowTable columns={entryColumns} rows={late} rowKey={entryKey} caption="Contact log" withheld={withheld} prefs={{ timezone: 'Pacific/Auckland', dateFormat: 'iso_24h' }} />,
        );
        expect(bodyRows(nz.getByRole('table'))[1].querySelector('time')).toHaveTextContent('2026-09-12');
    });

    it('ignores a selectedKey or expandedKey that addresses a withheld row: nothing to open, so never current, never expanded', () => {
        const { getByRole } = render(
            <RowTable
                columns={entryColumns}
                rows={ENTRIES}
                rowKey={entryKey}
                caption="Contact log"
                withheld={withheld}
                selectedKey="w1"
                expandedKey="w1"
                renderExpanded={(e) => <p>Detail for {e.id}</p>}
            />,
        );
        const table = getByRole('table');
        const rows = bodyRows(table);
        // Three rows, not four: no region follows the withheld row.
        expect(rows).toHaveLength(3);
        expect(rows[1].hasAttribute('aria-current')).toBe(false);
        expect(within(rows[1]).queryByRole('button')).toBeNull();
        expect(table.textContent).not.toContain('Detail for');
        // The data rows still carry their chevrons, so the table as a whole is expandable.
        expect(within(rows[0]).getByRole('button', { name: 'Expand row' })).toBeInTheDocument();
    });
});

describe('RowTable — the group row', () => {
    type Item = { kind: 'head'; id: string; title: string } | ({ kind: 'ship' } & Ship);
    const ITEMS: Item[] = [
        { kind: 'head', id: 'h1', title: 'Rescue 3' },
        { kind: 'ship', ...SHIPS[0] },
        { kind: 'ship', ...SHIPS[1] },
        { kind: 'head', id: 'h2', title: 'Salvage' },
        { kind: 'ship', ...SHIPS[2] },
    ];
    const cols: Column<Item>[] = COLUMNS.map((c) => ({ ...c, render: (i: Item) => (i.kind === 'ship' ? c.render(i) : null) }));
    const head = (i: Item) => (i.kind === 'head' ? <span>{`Unit ${i.title}`}</span> : null);

    it('draws a head whole across every track, in place, with no cells of the columns', () => {
        const { getByRole } = render(<RowTable columns={cols} rows={ITEMS} rowKey={(i) => i.id} caption="Roster" groupRow={head} />);
        const rows = bodyRows(getByRole('table'));
        expect(rows).toHaveLength(5);
        expect(rows[0]).toHaveAttribute('data-group-row');
        const cells = within(rows[0]).getAllByRole('cell');
        expect(cells).toHaveLength(1);
        expect(cells[0]).toHaveAttribute('aria-colspan', String(COLUMNS.length));
        expect(cells[0]).toHaveTextContent('Unit Rescue 3');
        // The data rows keep their columns.
        expect(within(rows[1]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Carrack Meridian', 'Explorer', '6', 'Ready']);
        expect(rows[3]).toHaveTextContent('Unit Salvage');
    });

    it('a head is not a data row: no click, no focus stop, never current — its own controls are its own', () => {
        const onRowClick = vi.fn();
        const onHead = vi.fn();
        const withButton = (i: Item) => (i.kind === 'head' ? <button type="button" onClick={onHead}>{`Select ${i.title}`}</button> : null);
        const { getByRole } = render(
            <RowTable columns={cols} rows={ITEMS} rowKey={(i) => i.id} caption="Roster" groupRow={withButton} onRowClick={onRowClick} selectedKey="h1" />,
        );
        const rows = bodyRows(getByRole('table'));
        expect(rows[0]).not.toHaveAttribute('tabindex');
        expect(rows[0]).not.toHaveAttribute('aria-current');
        fireEvent.click(rows[0]);
        expect(onRowClick).not.toHaveBeenCalled();
        fireEvent.click(within(rows[0]).getByRole('button', { name: 'Select Rescue 3' }));
        expect(onHead).toHaveBeenCalledTimes(1);
        expect(onRowClick).not.toHaveBeenCalled();
        fireEvent.click(rows[1]);
        expect(onRowClick).toHaveBeenCalledWith(ITEMS[1]);
    });

    it('without a resolver every row is a data row (the additive prop changes nothing)', () => {
        const { getByRole } = render(<RowTable columns={COLUMNS} rows={SHIPS} rowKey={rowKey} caption="Fleet" />);
        const rows = bodyRows(getByRole('table'));
        expect(rows.some((r) => r.hasAttribute('data-group-row'))).toBe(false);
        expect(rows.map((r) => within(r).getAllByRole('cell').length)).toEqual([4, 4, 4]);
    });
});

describe('RowTable — inRegion: false (a value the row already says where its column hides)', () => {
    type R = { id: string; a: string; b: string; c: string };
    const rows: R[] = [{ id: '1', a: 'Alpha', b: 'Bee', c: 'Sea' }];
    const cols = (inRegion: boolean | undefined): Column<R>[] => [
        { key: 'a', header: 'A', width: '1fr', render: (r) => r.a },
        { key: 'b', header: 'B', width: '8rem', hideBelow: 'md', inRegion, render: (r) => r.b },
        { key: 'c', header: 'C', width: '8rem', inRegion, render: (r) => r.c },
    ];

    it('drops the region\'s <dl> when every hidden column opts out; keeps it by default', () => {
        const one = render(<RowTable<R> caption="t" columns={cols(false)} rows={rows} rowKey={(r) => r.id} renderExpanded={() => <p>card</p>} expandedKey="1" />);
        expect(one.container.querySelector('dl')).toBeNull();
        one.unmount();
        const two = render(<RowTable<R> caption="t" columns={cols(undefined)} rows={rows} rowKey={(r) => r.id} renderExpanded={() => <p>card</p>} expandedKey="1" />);
        const dl = two.container.querySelector('dl');
        expect(dl).not.toBeNull();
        expect([...(dl?.querySelectorAll('dt') ?? [])].map((d) => d.textContent)).toEqual(['B']);
    });
});

describe("RowTable — the withheld row laid out as its neighbours (withheldVariant 'columns', who hidden, why shown)", () => {
    type Entry = Ship | { id: string; withheld: { reason: string; ageDays: number }; offer?: string };
    const ENTRIES: Entry[] = [SHIPS[0], { id: 'w1', withheld: { reason: 'Sealed', ageDays: 9 }, offer: 'Kind A' }, SHIPS[1]];
    const render_ = vi.fn((e: Entry) => ('name' in e ? e.name : 'LEAK'));
    const cols: Column<Entry>[] = [
        { key: 'name', header: 'Name', width: '2fr', render: render_ },
        { key: 'role', header: 'Role', width: '120px', hideBelow: 'md', render: (e) => ('role' in e ? e.role : 'LEAK') },
        { key: 'act', header: 'Act', width: '96px', render: () => null },
    ];
    const cell = (e: Entry, key: string) => (key === 'name' ? ('offer' in e ? e.offer : null)
        : key === 'act' ? <button type="button" onClick={() => undefined}>Act</button> : null);
    const withheld = (e: Entry) => ('withheld' in e ? e.withheld : null);

    it('the same grid, height and cells as a data row; each cell only what withheldCell draws (null: empty), never render', () => {
        render_.mockClear();
        const { getAllByRole } = render(<RowTable columns={cols} rows={ENTRIES} rowKey={(e) => e.id} caption="Log" withheld={withheld} withheldVariant="columns" withheldCell={cell} />);
        const rows = getAllByRole('row').slice(1);
        const [data, held] = [rows[0], rows[1]];
        expect(held).toHaveAttribute('data-withheld-variant', 'columns');
        expect(held).toHaveAttribute('data-age-days', '9');
        expect(held.getAttribute('style')).toBe(data.getAttribute('style'));
        expect(held.className).toContain('h-14');
        const cells = within(held).getAllByRole('cell');
        expect(cells).toHaveLength(within(data).getAllByRole('cell').length);
        expect(cells.map((c) => c.textContent)).toEqual(['Kind A', '', 'Act']);
        expect(held.textContent).not.toContain('LEAK');
        expect(render_.mock.calls.every(([e]) => !('withheld' in e))).toBe(true);
        // Not offered: no control.
        expect(held).not.toHaveAttribute('tabindex');
        expect(held).not.toHaveAttribute('data-withheld-opens');
    });

    it('opens only through onWithheldClick, on the row itself; a control a cell holds keeps its own click', () => {
        const open = vi.fn();
        const onRowClick = vi.fn();
        const { getAllByRole } = render(<RowTable columns={cols} rows={ENTRIES} rowKey={(e) => e.id} caption="Log" withheld={withheld} withheldVariant="columns" withheldCell={cell} onWithheldClick={open} onRowClick={onRowClick} />);
        const held = getAllByRole('row')[2];
        expect(held).toHaveAttribute('tabindex', '0');
        fireEvent.click(within(held).getByRole('button', { name: 'Act' }));
        expect(open).not.toHaveBeenCalled();
        fireEvent.click(held);
        fireEvent.keyDown(held, { key: 'Enter' });
        expect(open).toHaveBeenCalledTimes(2);
        expect(onRowClick).not.toHaveBeenCalled();
    });
});
