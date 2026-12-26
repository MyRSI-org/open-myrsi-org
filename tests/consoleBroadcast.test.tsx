import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import type { ExternalTool } from '../types';
import { CONSOLE_AREA_IDS, CONSOLE_PAGE_IDS, consolePage } from '../lib/adminConsole/pages';

// =============================================================================
// The console's Broadcast area is retired.
//   - no Broadcast area, no Notices page and no emergency card in the console: notices are written and taken down on
//     OPERATE › Broadcasts, an EAM is sent from Issue EAM (the header, the console's Home) and read there too;
//   - Resource links moved to Connections as "Links members use", its behaviour kept, now on the one filter bar
//     (search, Category, Audience) and the page footer (25 a page, a category that runs on says "continued").
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    client: false,
    features: {} as Record<string, unknown>,
    tools: [] as unknown[],
    setActiveView: vi.fn(),
    openExternalToolModal: vi.fn(),
    deleteExternalTool: vi.fn(async (_id: number) => undefined),
    reorderExternalTool: vi.fn<(id: number, order: number) => Promise<void>>(),
    unread: false,
    refreshExternalTools: vi.fn(async () => undefined),
    confirm: vi.fn(async () => true),
}));

vi.mock('../services/apiService', () => ({
    default: { getStateSubset: async () => ({ page: 'connections.links', permission: 'admin:config:tools', label: null, others: { state: 'ok', data: 0 } }) },
}));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 7, name: 'Ana', roleId: h.client ? 1 : 5, permissions: [...h.perms] },
            hasPermission: (p: string) => permissionSatisfied([...h.perms], p),
        }),
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: h.features, clientRoleId: 1 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ externalTools: h.tools, externalToolsUnread: h.unread, refreshExternalTools: h.refreshExternalTools, deleteExternalTool: h.deleteExternalTool, reorderExternalTool: h.reorderExternalTool }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openExternalToolModal: h.openExternalToolModal }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: h.setActiveView, consolePage: 'connections.links', consoleItem: null, openConsole: vi.fn(), replaceConsole: vi.fn() }),
}));

const LinksPage = (await import('../components/views/admin/console/connections/LinksPage')).default;

const tool = (id: number, title: string, category: string | undefined, sortOrder: number, audience: string[] = ['everyone'], audienceWords = 'Everyone'): ExternalTool => ({
    id, title, description: `${title} tool`, url: `https://example.org/${id}`, icon: 'fa-solid fa-link', audience, audienceWords, category, sortOrder,
});
const page = () => render(<LinksPage page="connections.links" item={null} />);
/** The category heads on the page, in order (one table; a group row heads each category). */
const heads = () => Array.from(document.querySelectorAll<HTMLElement>('[data-category-head]'));
const sectionsShown = () => heads().map((s) => s.getAttribute('data-category-head'));

beforeEach(() => {
    h.perms = new Set(['admin:config:tools']);
    h.client = false;
    h.features = {};
    h.tools = [tool(1, 'Erkul', 'Ships', 0), tool(2, 'Trade tools', 'Ships', 1, ['request:dispatch'], 'Dispatch Units'), tool(3, 'Triage card', undefined, 0)];
    h.unread = false;
    for (const f of [h.setActiveView, h.openExternalToolModal, h.deleteExternalTool, h.refreshExternalTools]) f.mockClear();
    h.reorderExternalTool.mockReset().mockResolvedValue(undefined);
    h.confirm.mockReset().mockResolvedValue(true);
});
afterEach(cleanup);

describe('the Broadcast area is retired', () => {
    it('no area, no page id and no component: notices are OPERATE › Broadcasts\', the links Connections\'', () => {
        expect(CONSOLE_AREA_IDS).not.toContain('broadcast' as never);
        expect(CONSOLE_PAGE_IDS.filter((id) => id.startsWith('broadcast'))).toEqual([]);
        expect(consolePage('connections.links').area).toBe('connections');
        for (const gone of ['components/views/admin/console/broadcast/AnnouncementsPage.tsx', 'components/views/admin/console/broadcast/EamCard.tsx', 'components/views/admin/console/registry/broadcast.tsx']) {
            expect(existsSync(gone), gone).toBe(false);
        }
    });
});

describe('Links members use — behaviour kept', () => {
    it('groups by category with General last, and moves a link within its category (the two-write swap)', async () => {
        page();
        expect(sectionsShown()).toEqual(['Ships', 'General']);
        fireEvent.click(screen.getByRole('button', { name: 'Move Trade tools up' }));
        await waitFor(() => expect(h.reorderExternalTool).toHaveBeenCalledTimes(2));
        expect(h.reorderExternalTool).toHaveBeenCalledWith(2, 0);
        expect(h.reorderExternalTool).toHaveBeenCalledWith(1, 1);
        expect(screen.getByRole('button', { name: 'Move Erkul up' })).toBeDisabled();
    });

    it('one table for every category (one header row), a group row heading each; no lone order word on the bar', () => {
        page();
        expect(screen.getAllByRole('table')).toHaveLength(1);
        expect(screen.getAllByRole('columnheader', { name: 'Link' })).toHaveLength(1);
        expect(document.querySelector('[data-filter-count]')).toBeNull();
        expect(within(screen.getByRole('search', { name: 'Filter links' })).queryByText(/by category/i)).toBeNull();
    });

    it('a link filed under "General" and one under no category are one group, and their moves agree with what is drawn', async () => {
        h.tools = [tool(3, 'Triage card', undefined, 0), tool(4, 'Medevac checklist', 'General', 1)];
        page();
        expect(sectionsShown()).toEqual(['General']);
        expect(screen.getByRole('button', { name: 'Move Triage card up' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Move Triage card down' })).not.toBeDisabled();
        expect(screen.getByRole('button', { name: 'Move Medevac checklist up' })).not.toBeDisabled();
        expect(screen.getByRole('button', { name: 'Move Medevac checklist down' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Move Medevac checklist up' }));
        await waitFor(() => expect(h.reorderExternalTool).toHaveBeenCalledTimes(2));
        expect(h.reorderExternalTool).toHaveBeenCalledWith(4, 0);
        expect(h.reorderExternalTool).toHaveBeenCalledWith(3, 1);
    });

    it('The page links to the module it configures, External Tools, only for a viewer who can open it', () => {
        // The members' launcher is every member's, so a tools manager opens it; a Client never.
        h.client = true;
        const v = page();
        expect(screen.queryByRole('button', { name: /Open External Tools/ })).toBeNull();
        v.unmount();
        h.client = false;
        const w = page();
        fireEvent.click(screen.getByRole('button', { name: /Open External Tools/ }));
        expect(h.setActiveView).toHaveBeenCalledWith('external-tools');
        w.unmount();
        h.features = { externalTools: { enabled: false } };
        page();
        expect(screen.queryByRole('button', { name: /Open External Tools/ })).toBeNull();
    });

    it('beside each link, "Everyone" or the permission\'s words; a row nobody can read says who can', () => {
        h.tools = [...h.tools, tool(4, 'Old list', undefined, 1, ['Member'], 'Link editors only')];
        page();
        const beside = (id: number) => document.querySelector(`[data-link-audience="${id}"]`);
        expect(beside(1)).toHaveTextContent(/^Everyone$/);
        expect(beside(2)).toHaveTextContent(/^Dispatch Units$/);
        expect(beside(4)).toHaveTextContent(/^Link editors only$/);
    });

    it('a link opens to its whole description, address and audience at every width — never an empty strip', () => {
        page();
        fireEvent.click(screen.getAllByRole('button', { name: 'Expand row' })[0]);
        const region = document.getElementById(screen.getByRole('button', { name: 'Collapse row' }).getAttribute('aria-controls') as string) as HTMLElement;
        expect(within(region).getByTestId('link-detail')).toHaveTextContent('Erkul tool');
        expect(within(within(region).getByTestId('link-detail')).getByRole('link', { name: 'https://example.org/1' })).toHaveAttribute('target', '_blank');
    });

    it('a move the server refuses is said in its words', async () => {
        h.reorderExternalTool.mockRejectedValueOnce(new Error('Forbidden: Insufficient permissions. (ref: 1f)'));
        page();
        fireEvent.click(screen.getByRole('button', { name: 'Move Erkul down' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(/^Forbidden: Insufficient permissions\.$/);
    });

    it('delete asks first, and only a yes deletes; New link (the header\'s action) opens the dialog', async () => {
        h.confirm.mockResolvedValueOnce(false);
        page();
        fireEvent.click(screen.getByRole('button', { name: 'New link' }));
        expect(h.openExternalToolModal).toHaveBeenCalledWith();
        fireEvent.click(screen.getByRole('button', { name: 'Delete Triage card' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.deleteExternalTool).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Delete Triage card' }));
        await waitFor(() => expect(h.deleteExternalTool).toHaveBeenCalledWith(3));
    });

    it('a refused delete is said in the server\'s words, and the link stays', async () => {
        h.deleteExternalTool.mockRejectedValueOnce(new Error('Forbidden: Insufficient permissions. (ref: 2a)'));
        page();
        fireEvent.click(screen.getByRole('button', { name: 'Delete Triage card' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(/^“Triage card” was not deleted\. Forbidden: Insufficient permissions\.$/);
        expect(screen.getByRole('button', { name: 'Delete Triage card' })).toBeInTheDocument();
    });

    it('it sits in Connections: the area\'s header, never a Broadcast crumb', () => {
        page();
        expect(screen.getByRole('heading', { level: 1, name: 'Connections' })).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/Broadcast/);
    });
});

describe('Links members use when the server could not tell who may read them', () => {
    it('nothing held: it says it could not read them, never "No links yet.", offers no New link, and can ask again', () => {
        h.unread = true;
        h.tools = [];
        page();
        expect(screen.getByTestId('links-unread')).toHaveTextContent('The links could not be read');
        expect(screen.queryByText('No links yet.')).toBeNull();
        expect(screen.queryByRole('button', { name: 'New link' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(h.refreshExternalTools).toHaveBeenCalledTimes(1);
    });

    it('a list held stays, said to be possibly out of date, with no write whose result it could not show', () => {
        h.unread = true;
        page();
        expect(screen.getByText('Erkul')).toBeInTheDocument();
        expect(screen.getByTestId('links-unread')).toHaveTextContent('This list may be out of date.');
        for (const name of ['New link', 'Edit Erkul', 'Delete Erkul', 'Move Erkul up', 'Move Erkul down']) expect(screen.queryByRole('button', { name })).toBeNull();
    });

    it('a real empty is not a could-not-tell: "No links yet." and New link, with no such line', () => {
        h.tools = [];
        page();
        expect(screen.getByText('No links yet.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'New link' })).toBeInTheDocument();
        expect(screen.queryByTestId('links-unread')).toBeNull();
    });
});

describe('Links members use on the one filter bar and the page footer', () => {
    it('the same audience is one facet: an unread row and an uplifted one to the editors both say "Link editors only"', () => {
        h.tools = [tool(1, 'Old', undefined, 0, ['Member'], ''), tool(2, 'Uplifted', undefined, 1, ['admin:config:tools'], '')].map(({ audienceWords: _omit, ...t }) => t as ExternalTool);
        page();
        fireEvent.click(within(screen.getByRole('search', { name: 'Filter links' })).getByRole('button', { name: /^Audience/ }));
        const items = within(screen.getByRole('menu', { name: 'Audience' })).getAllByRole('menuitemradio').map((i) => i.textContent);
        expect(items.filter((t) => /Link editors only/.test(t ?? ''))).toHaveLength(1);
        expect(items.some((t) => /Manage External Tools/.test(t ?? ''))).toBe(false);
    });

    it('one search first, Category and Audience as round menus counted with the other filters; Clear all', () => {
        page();
        const bar = screen.getByRole('search', { name: 'Filter links' });
        fireEvent.change(within(bar).getByRole('searchbox', { name: 'Search links' }), { target: { value: 'trade' } });
        expect(sectionsShown()).toEqual(['Ships']);
        expect(screen.queryByRole('button', { name: 'Delete Erkul' })).toBeNull();
        fireEvent.click(within(bar).getAllByRole('button', { name: 'Clear all' })[0]);
        fireEvent.click(within(bar).getByRole('button', { name: /^Audience/ }));
        const menu = screen.getByRole('menu', { name: 'Audience' });
        // The facet reads the audience's words, one per link.
        expect(within(menu).getByRole('menuitemradio', { name: /^Everyone\s*2/ })).toBeInTheDocument();
        expect(within(menu).getByRole('menuitemradio', { name: /^Dispatch Units\s*1/ })).toBeInTheDocument();
        fireEvent.click(within(menu).getByRole('menuitemradio', { name: /^Dispatch Units/ }));
        expect(screen.getByRole('button', { name: 'Delete Trade tools' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Delete Triage card' })).toBeNull();
        expect(document.querySelector('[data-filter-count]')).toHaveTextContent('1 of 3');
        fireEvent.click(within(bar).getByRole('button', { name: 'Clear Audience' }));
        expect(screen.getByRole('button', { name: 'Delete Triage card' })).toBeInTheDocument();
    });

    it('a filter that matches nothing says so, with the way back', () => {
        page();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search links' }), { target: { value: 'zzz' } });
        expect(screen.getByText('No link matches these filters.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
        expect(sectionsShown()).toEqual(['Ships', 'General']);
    });

    it('past 25 the list pages: a category that runs on heads the next page "continued", and its moves stay the whole category\'s', async () => {
        h.tools = Array.from({ length: 30 }, (_, i) => tool(100 + i, `Tool ${String(i).padStart(2, '0')}`, 'Ships', i));
        page();
        const pager = screen.getByRole('navigation', { name: 'Link pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        expect(screen.getAllByRole('button', { name: /^Delete Tool/ })).toHaveLength(25);
        fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
        await waitFor(() => expect(screen.getAllByRole('button', { name: /^Delete Tool/ })).toHaveLength(5));
        const [section] = heads();
        expect(section).toHaveAttribute('data-category-head', 'Ships');
        expect(section).toHaveAttribute('data-continued', 'true');
        expect(section).toHaveTextContent('Ships30 · continued');
        expect(within(section).getByRole('heading', { level: 3, name: 'Ships' })).toBeInTheDocument();
        // The first row on page two can still move up: its neighbour is on page one.
        expect(screen.getByRole('button', { name: 'Move Tool 25 up' })).not.toBeDisabled();
    });
});

describe('the notices search came with the notices: Broadcasts › Past notices', () => {
    it('finds a past notice by its title, its words or who posted it, says so when none matches, and pages what it finds', async () => {
        const PastNotices = (await import('../components/views/broadcasts/PastNotices')).default;
        const { AnnouncementType } = await import('../types');
        const at = (d: number) => new Date(Date.UTC(2026, 8, d)).toISOString();
        const notices = Array.from({ length: 30 }, (_, i) => ({
            id: `n${i}`, title: i === 3 ? 'Storm season' : `Notice ${i}`, body: i === 7 ? 'Bring the medkits' : 'Nothing much', author: i === 9 ? 'Mira' : 'Jim',
            type: i === 11 ? AnnouncementType.Danger : AnnouncementType.Information, audience: i === 11 ? ['Login Screen'] : ['Member'],
            publishDate: at(1), expiryDate: at(2 + (i % 20)),
        }));
        render(<PastNotices notices={notices} orgName="Jim’s Rescue" now={Date.UTC(2026, 9, 1)} onAgain={vi.fn()} onDelete={vi.fn()} busy={new Set()} />);
        const pager = screen.getByRole('navigation', { name: 'Past notice pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        const search = screen.getByRole('searchbox', { name: 'Search past notices' });
        fireEvent.change(search, { target: { value: 'storm' } });
        expect(screen.getByText('Storm season')).toBeInTheDocument();
        expect(screen.getByRole('navigation', { name: 'Past notice pages' })).toHaveTextContent('1 notice');
        fireEvent.change(search, { target: { value: 'medkits' } });
        expect(screen.getByText('Notice 7')).toBeInTheDocument();
        fireEvent.change(search, { target: { value: 'mira' } });
        expect(screen.getByText('Notice 9')).toBeInTheDocument();
        // Its kind and who it was for, as the retired Notices page searched them: the word on the card and the stored one.
        for (const word of ['urgent', 'sign-in screen', 'login screen']) {
            fireEvent.change(search, { target: { value: word } });
            expect(screen.getByText('Notice 11')).toBeInTheDocument();
            expect(screen.getByRole('navigation', { name: 'Past notice pages' })).toHaveTextContent('1 notice');
        }
        fireEvent.change(search, { target: { value: 'zzz' } });
        expect(screen.getByText('No past notice matches that.')).toBeInTheDocument();
        expect(screen.queryByRole('navigation', { name: 'Past notice pages' })).toBeNull();
    });
});
