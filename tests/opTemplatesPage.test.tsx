import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// The operation templates are a page of the Operations module (`?view=operation-templates`), not a dialog with a dialog over
// it. Delete is asked in the row (InlineAsk), never the browser's box or a confirm dialog; a refusal is said in the row it was
// made in; an import's answer is its new row (no toast); whoever may not manage sees no control.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['operations:view', 'operations:create']),
    templates: [] as Array<Record<string, unknown>>,
    read: 'ok' as 'reading' | 'ok' | 'failed',
    meta: null as unknown,
    opsLoaded: true,
    opsUnavailable: false,
    refreshOperations: vi.fn(async () => undefined),
    del: vi.fn(),
    rename: vi.fn(),
    importIt: vi.fn(),
    confirm: vi.fn(),
    addToast: vi.fn(),
    setActiveView: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.addToast }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} }, refreshOperations: h.refreshOperations }) }));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operations: [], operationsLoaded: h.opsLoaded, operationsUnavailable: h.opsUnavailable, operationTemplates: h.templates, operationTemplatesRead: h.read, operationTemplatesMeta: h.meta, deleteOperationTemplate: h.del, updateOperationTemplate: h.rename, importOperationTemplate: h.importIt }),
}));

const { default: OperationTemplatesPage } = await import('../components/views/operations/templates/OperationTemplatesPage');

const tpl = (id: number, name: string) => ({ id, name, description: 'A night run', payload: { phases: [{ name: 'Form up', tasks: [{}], milestones: [] }] }, createdByName: 'Rhea Voss', createdAt: '2026-11-01T10:00:00Z' });
const refusal = (message: string) => Object.assign(new Error(message), { code: 'TEMPLATE_IN_USE', body: { message } });
const row = (name: string) => screen.getAllByTestId('template-row').find((r) => r.textContent?.includes(name)) as HTMLElement;

beforeEach(() => {
    h.perms = new Set(['operations:view', 'operations:create']);
    h.templates = [tpl(1, 'Convoy'), tpl(2, 'Patrol')];
    h.meta = { cap: 100, returned: 2, saturated: false, oldestIncludedAt: null };
    h.read = 'ok'; h.opsLoaded = true; h.opsUnavailable = false;
    h.refreshOperations.mockClear();
    for (const f of [h.del, h.rename, h.importIt, h.confirm, h.addToast, h.setActiveView]) f.mockReset();
    h.del.mockResolvedValue(undefined);
    h.rename.mockResolvedValue({});
    h.importIt.mockResolvedValue({});
});
afterEach(() => cleanup());

describe('the templates page', () => {
    it('is a page with its crumbs back to Operations, not a dialog', () => {
        render(<OperationTemplatesPage />);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('heading', { name: 'Templates' })).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Operations' })[0]);
        expect(h.setActiveView).toHaveBeenCalledWith('operations');
    });

    it('asks Delete in the row: Keep it deletes nothing; Delete deletes, with no confirm dialog and no browser box', async () => {
        const browser = vi.spyOn(window, 'confirm');
        render(<OperationTemplatesPage />);
        fireEvent.click(within(row('Convoy')).getByRole('button', { name: 'Delete Convoy' }));
        const ask = within(row('Convoy')).getByRole('group', { name: 'Delete Convoy?' });
        expect(ask).toHaveTextContent('Operations made from it are not changed.');
        fireEvent.click(within(ask).getByRole('button', { name: 'Keep it' }));
        expect(within(row('Convoy')).queryByRole('group')).toBeNull();
        expect(h.del).not.toHaveBeenCalled();
        fireEvent.click(within(row('Convoy')).getByRole('button', { name: 'Delete Convoy' }));
        await act(async () => { fireEvent.click(within(row('Convoy')).getByRole('button', { name: 'Delete' })); });
        expect(h.del).toHaveBeenCalledWith(1);
        expect(h.confirm).not.toHaveBeenCalled();
        expect(browser).not.toHaveBeenCalled();
        browser.mockRestore();
    });

    it("a refused delete is said in that row in the server's words", async () => {
        h.del.mockRejectedValueOnce(refusal('That template is in use by a series.'));
        render(<OperationTemplatesPage />);
        fireEvent.click(within(row('Patrol')).getByRole('button', { name: 'Delete Patrol' }));
        await act(async () => { fireEvent.click(within(row('Patrol')).getByRole('button', { name: 'Delete' })); });
        expect(within(row('Patrol')).getByText('That template is in use by a series.')).toBeInTheDocument();
        expect(within(row('Convoy')).queryByText('That template is in use by a series.')).toBeNull();
    });

    it("a refused rename keeps the row open with the server's words", async () => {
        h.rename.mockRejectedValueOnce(refusal('A template has that name.'));
        render(<OperationTemplatesPage />);
        fireEvent.click(within(row('Convoy')).getByRole('button', { name: 'Rename Convoy' }));
        const open = screen.getAllByTestId('template-row')[0];
        fireEvent.change(within(open).getByLabelText(/^Name/), { target: { value: 'Patrol' } });
        await act(async () => { fireEvent.click(within(open).getByRole('button', { name: 'Save' })); });
        expect(h.rename).toHaveBeenCalledWith(1, { name: 'Patrol', description: 'A night run' });
        expect(within(open).getByRole('alert')).toHaveTextContent('A template has that name.');
        expect(within(open).getByLabelText(/^Name/)).toBeInTheDocument();
    });

    it('Rename seeds from the row as it now reads, after another officer renamed it', () => {
        const { rerender } = render(<OperationTemplatesPage />);
        h.templates = [{ ...tpl(1, 'Convoy North'), description: 'A dawn run' }, tpl(2, 'Patrol')];
        rerender(<OperationTemplatesPage />);
        fireEvent.click(within(row('Convoy North')).getByRole('button', { name: 'Rename Convoy North' }));
        const open = screen.getAllByTestId('template-row')[0];
        expect(within(open).getByLabelText(/^Name/)).toHaveValue('Convoy North');
        expect(within(open).getByDisplayValue('A dawn run')).toBeInTheDocument();
    });

    it('an import lands as its row: no toast', async () => {
        render(<OperationTemplatesPage />);
        fireEvent.click(screen.getByRole('button', { name: 'Import template' }));
        const form = screen.getByTestId('template-import');
        fireEvent.change(within(form).getByLabelText(/Template name/), { target: { value: 'Escort' } });
        fireEvent.change(within(form).getByLabelText(/Payload JSON/), { target: { value: '{"phases":[]}' } });
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Import' })); });
        expect(h.importIt).toHaveBeenCalledWith({ name: 'Escort', description: undefined, payload: { phases: [] } });
        expect(screen.queryByTestId('template-import')).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a viewer who may not create operations reads and exports, and has no import, rename or delete', () => {
        h.perms = new Set(['operations:view']);
        render(<OperationTemplatesPage />);
        expect(within(row('Convoy')).getByRole('button', { name: 'Export Convoy as JSON' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Import template|^Pick JSON|^Rename|^Delete/ })).toBeNull();
    });

    it('says no templates only once they have landed: while it waits it waits, and a read that failed says so with Try again', async () => {
        h.templates = [];
        h.read = 'reading';
        const { rerender } = render(<OperationTemplatesPage />);
        expect(screen.queryByText('No templates yet.')).toBeNull();
        expect(screen.getByRole('status', { name: 'Loading the templates' })).toBeInTheDocument();
        h.read = 'failed';
        rerender(<OperationTemplatesPage />);
        expect(screen.queryByText('No templates yet.')).toBeNull();
        expect(screen.getByTestId('templates-failed')).toHaveTextContent("Couldn't read the templates.");
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(h.refreshOperations).toHaveBeenCalledTimes(1);
        h.read = 'ok';
        rerender(<OperationTemplatesPage />);
        expect(screen.getByText('No templates yet.')).toBeInTheDocument();
    });

    it('with nothing landed at all it asks once, and a read that brought nothing is a failure, never an empty', async () => {
        h.templates = [];
        h.read = 'reading';
        h.opsLoaded = false;
        await act(async () => { render(<OperationTemplatesPage />); });
        expect(h.refreshOperations).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('templates-failed')).toBeInTheDocument();
        expect(screen.queryByText('No templates yet.')).toBeNull();
    });

    it('a list held over a failed read stays drawn', () => {
        h.read = 'failed';
        render(<OperationTemplatesPage />);
        expect(screen.getAllByTestId('template-row')).toHaveLength(2);
        expect(screen.queryByTestId('templates-failed')).toBeNull();
    });
});

// The list is read to a cap of 100; a full window is never counted as all of them.
describe('the templates page counts only what its read held', () => {
    it('a whole read: "2 templates", no provenance line', () => {
        render(<OperationTemplatesPage />);
        expect(screen.getByText('2 templates')).toBeInTheDocument();
        expect(screen.queryByText(/Showing the first/)).toBeNull();
    });

    it('a full window: "100+ templates", the first 100 shown and said so, and a search that finds none says among which', () => {
        h.templates = Array.from({ length: 100 }, (_, i) => tpl(i + 1, `Template ${String(i + 1).padStart(3, '0')}`));
        h.meta = { cap: 100, returned: 100, saturated: true, oldestIncludedAt: null };
        render(<OperationTemplatesPage />);
        expect(screen.getByText('100+ templates')).toBeInTheDocument();
        expect(screen.getByText(/Showing the first 100 templates/)).toBeInTheDocument();
        expect(screen.getAllByTestId('template-row')).toHaveLength(100);
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search templates' }), { target: { value: 'Escort' } });
        expect(screen.getByText('None of the templates read matches your search.')).toBeInTheDocument();
        expect(screen.queryByText('No templates match your search.')).toBeNull();
    });
});

describe('the templates page frame', () => {
    it('sits on the 1480 cap with its crumbs on the body gutter', () => {
        render(<OperationTemplatesPage />);
        const body = document.querySelector('[data-testid="operation-templates"] [data-page-body]') as HTMLElement;
        expect(body).toHaveAttribute('data-page-body', 'default');
        expect(body.className.split(/\s+/)).toContain('max-w-[1480px]');
        const sidesOf = (el: Element): string[] => el.className.split(/\s+/).filter((c) => /^(?:md:)?px-/.test(c));
        expect(sidesOf(body)).toEqual(['px-4', 'md:px-8']);
        expect(sidesOf(document.querySelector('[data-page-bar]') as HTMLElement)).toEqual(sidesOf(body));
    });
});
