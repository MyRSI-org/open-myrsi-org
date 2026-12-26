import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';

/**
 *   - widths: every console page at the one wide cap of 1480px (the headed body and a split page's body), a
 *     settings page at the reading width of 820px.
 *   - a record on a console page leads with the kit PageBar: the page crumb is the way back, no arrow of its own,
 *     and the record's title row keeps the one h1.
 *   - a move a row cannot make is not drawn (hide, never grey), its room kept.
 */
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Owner', roleId: 4, permissions: ['admin:access'] }, hasPermission: () => true }),
}));
vi.mock('../hooks/useConsolePageMeta', () => ({
    useConsolePageMeta: () => ({ read: { status: 'loading' } }),
    pageHasFootnote: () => false,
}));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({}) }));
vi.mock('../lib/navManifest', async (original) => ({ ...(await original<object>()), canOpenConsolePage: () => true }));
vi.mock('../components/views/admin/console/shell/areaMarks', () => ({ useAreaMarks: () => () => ({}) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ consolePage: 'people.sets', consoleItem: null, openConsole: vi.fn(), replaceConsole: vi.fn() }),
}));

const ConsolePage = (await import('../components/views/admin/console/shell/ConsolePage')).default;
const { MoveButtons } = await import('../components/views/admin/console/people/setup/SetupParts');

afterEach(cleanup);

describe('The console widths', () => {
    it('a page sits at the 1480px cap; a settings page at 820px; a split page bounds its body at 1480px', () => {
        render(<ConsolePage page="platform.audit" explainer="Every saved change."><p>body</p></ConsolePage>);
        const wide = (screen.getByText('body').closest('[data-console-explainer]')?.parentElement ?? screen.getByText('body').parentElement?.parentElement) as HTMLElement;
        expect(wide.className).toMatch(/max-w-\[1480px\]/);
        cleanup();
        render(<ConsolePage page="public.legal" width="narrow" explainer="Terms."><p>body</p></ConsolePage>);
        const narrow = screen.getByText('body').parentElement?.parentElement as HTMLElement;
        expect(narrow.className).toMatch(/max-w-\[820px\]/);
        expect(narrow.className).not.toMatch(/max-w-\[1480px\]/);
        cleanup();
        render(<ConsolePage page="structure.ranks" chrome="split"><p>body</p></ConsolePage>);
        expect(document.querySelector('[data-console-split-body]')?.className).toMatch(/max-w-\[1480px\]/);
    });
});

describe('A record on a console page leads with the kit PageBar', () => {
    it('the page crumb is the way back, there is no arrow of its own, and the title row holds the one h1', () => {
        const back = vi.fn();
        render(<ConsolePage page="people.sets" crumbs={['People', 'Permission sets', 'Deputy']} title="Deputy" onBack={back}><p>body</p></ConsolePage>);
        expect(screen.queryByTestId('console-back')).toBeNull();
        const bar = screen.getByRole('navigation', { name: 'Breadcrumb' });
        fireEvent.click(within(bar).getByRole('button', { name: 'Permission sets' }));
        expect(back).toHaveBeenCalledTimes(1);
        expect(within(bar).queryByRole('button', { name: 'Deputy' })).toBeNull();
        const h1s = screen.getAllByRole('heading', { level: 1 });
        expect(h1s).toHaveLength(1);
        expect(h1s[0]).toHaveTextContent('Deputy');
        // At the record title's size, as the console's record views draw it.
        expect(h1s[0]).toHaveClass('text-record-title');
    });
});

describe('hide, never grey: a move a row cannot make', () => {
    it('the top row draws no Move up and the bottom row no Move down; the moves it can make are live', () => {
        const onMove = vi.fn();
        render(<MoveButtons name="Applied" canUp={false} canDown onMove={onMove} />);
        expect(screen.queryByRole('button', { name: 'Move Applied up' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Move Applied down' }));
        expect(onMove).toHaveBeenCalledWith(1);
        cleanup();
        render(<MoveButtons name="Decided" canUp canDown={false} onMove={onMove} />);
        expect(screen.queryByRole('button', { name: 'Move Decided down' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Move Decided up' })).toBeEnabled();
    });
});
