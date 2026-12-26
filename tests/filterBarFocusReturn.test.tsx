import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import FilterBar from '../components/shared/ui/surface/FilterBar';

// Going back to a page: a search being typed when the page empties (its remembered answer forgotten while it refreshed, so the page
// draws loading and its bar goes with it). The same bar, back, has the focus and the caret again; never if the focus went elsewhere.

// `refreshing`: the page draws its last answer while it is read again (the only leaving the return is for).
const Page: React.FC<{ bar: boolean; label?: string; refreshing?: boolean }> = ({ bar, label = 'Filter hulls', refreshing = true }) => (
    <div>
        <button type="button">Elsewhere</button>
        {bar ? <FilterBar label={label} refreshing={refreshing} search={{ value: 'vanguard', onChange: () => undefined, placeholder: 'Search hulls' }} /> : <p>Loading</p>}
    </div>
);
const input = () => document.querySelector<HTMLInputElement>('input[type="search"]');

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

describe('a search being typed when the page empties', () => {
    it('the bar back takes the focus and the caret again', () => {
        const page = render(<Page bar />);
        input()?.focus();
        input()?.setSelectionRange(3, 3);
        page.rerender(<Page bar={false} />);
        expect(document.activeElement).toBe(document.body);
        page.rerender(<Page bar />);
        expect(document.activeElement).toBe(input());
        expect([input()?.selectionStart, input()?.selectionEnd]).toEqual([3, 3]);
    });

    it('a focus taken elsewhere meanwhile is left where it is, and nothing is taken later', () => {
        const page = render(<Page bar />);
        input()?.focus();
        page.rerender(<Page bar={false} />);
        const elsewhere = document.querySelector('button') as HTMLButtonElement;
        elsewhere.focus();
        elsewhere.blur();
        page.rerender(<Page bar />);
        expect(document.activeElement).not.toBe(input());
    });

    it('another bar never takes it', () => {
        const page = render(<Page bar />);
        input()?.focus();
        page.rerender(<Page bar={false} />);
        page.rerender(<Page bar label="Filter what can be crafted" />);
        expect(document.activeElement).toBe(document.body);
    });

    it('a bar that left without the focus in its search takes nothing back', () => {
        const page = render(<Page bar />);
        page.rerender(<Page bar={false} />);
        page.rerender(<Page bar />);
        expect(document.activeElement).toBe(document.body);
    });
});

// The return is for a page that emptied under a read, on that page only.
describe('the return is for the page that emptied while it refreshed, and no other', () => {
    const Academy = ({ refreshing = false }: { refreshing?: boolean }) => <FilterBar label="Filter the catalogue" refreshing={refreshing} search={{ value: 'navigation basics', onChange: () => undefined, placeholder: 'Search courses' }} />;
    const Warehouse = () => <FilterBar label="Filter the catalogue" search={{ value: '', onChange: () => undefined, placeholder: 'Search items' }} />;
    const App: React.FC<{ view: 'academy' | 'warehouse' | 'none'; refreshing?: boolean }> = ({ view, refreshing }) => (
        <main>{view === 'academy' ? <Academy refreshing={refreshing} /> : view === 'warehouse' ? <Warehouse /> : <p>Home</p>}</main>
    );

    it('another page whose bar shares the label takes nothing (a browser Back, no focus moved)', () => {
        window.history.replaceState(null, '', '/?view=academy');
        const page = render(<App view="academy" />);
        input()?.focus();
        input()?.setSelectionRange(10, 10);
        window.history.pushState(null, '', '/?view=warehouse-catalogue');
        page.rerender(<App view="warehouse" />);
        expect(input()?.placeholder).toBe('Search items');
        expect(document.activeElement).toBe(document.body);
    });

    it('nor when the first was refreshing as it left: the bar back is on another page', () => {
        window.history.replaceState(null, '', '/?view=academy');
        const page = render(<App view="academy" refreshing />);
        input()?.focus();
        window.history.pushState(null, '', '/?view=warehouse-catalogue');
        page.rerender(<App view="warehouse" />);
        expect(document.activeElement).toBe(document.body);
    });

    it('a page left while not refreshing takes nothing back, Back and Forward or not', () => {
        window.history.replaceState(null, '', '/?view=academy');
        const page = render(<App view="academy" />);
        input()?.focus();
        page.rerender(<App view="none" />);
        page.rerender(<App view="academy" />);
        expect(document.activeElement).toBe(document.body);
    });

    it('the page that emptied while refreshing, back at the same address: the focus and the caret return', () => {
        window.history.replaceState(null, '', '/?view=academy');
        const page = render(<App view="academy" refreshing />);
        input()?.focus();
        input()?.setSelectionRange(4, 6);
        page.rerender(<App view="none" />);
        page.rerender(<App view="academy" refreshing />);
        expect(document.activeElement).toBe(input());
        expect([input()?.selectionStart, input()?.selectionEnd]).toEqual([4, 6]);
    });
});
