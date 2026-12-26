import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, renderHook, act } from '@testing-library/react';
import type { ExternalTool } from '../types';

// =============================================================================
// We also use and the long list behind it
// =============================================================================
// The widget rides the org's External Tools switch, a member hides it from Arrange and it stays hidden, it draws UEX and the org's
// links this member's audience reaches, by category and in the org's order, and the view stays one click behind it.

const h = vi.hoisted(() => ({
    tools: [] as unknown[],
    unread: false,
    perms: new Set<string>(),
    client: false,
    features: {} as Record<string, { enabled?: boolean } | undefined>,
    homeLayout: undefined as unknown,
    updateHomeLayout: vi.fn(async (_l: unknown) => undefined),
    setActiveView: vi.fn(),
    openExternalToolModal: vi.fn(),
    addToast: vi.fn(),
}));

vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ externalTools: h.tools, externalToolsUnread: h.unread }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 7, permissions: [...h.perms], homeLayout: h.homeLayout },
        hasPermission: (p: string) => h.perms.has(p),
        updateHomeLayout: h.updateHomeLayout,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openExternalToolModal: h.openExternalToolModal }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.client, features: h.features, governmentsEnabled: false }),
}));

// Every other widget's reads are not this test's: the registry only needs their components to exist.
const { nullWidget } = vi.hoisted(() => ({ nullWidget: async () => ({ default: () => null }) }));
vi.mock('../components/views/home/widgets/AssignedWorkWidget', nullWidget);
vi.mock('../components/views/home/widgets/OnDutyNowWidget', nullWidget);
vi.mock('../components/views/home/widgets/OperationsWidget', nullWidget);
vi.mock('../components/views/home/widgets/OpenQueueWidget', nullWidget);
vi.mock('../components/views/home/widgets/IntelWidget', nullWidget);
vi.mock('../components/views/home/widgets/PeopleOpsWidget', nullWidget);
vi.mock('../components/views/home/widgets/MarketplaceWidget', nullWidget);
vi.mock('../components/views/home/widgets/GovernmentWidget', nullWidget);
vi.mock('../components/views/home/widgets/MyCoursesWidget', nullWidget);

import ExternalToolsWidget, { ExternalToolsAllLink } from '../components/views/home/widgets/ExternalToolsWidget';
import WidgetFrame from '../components/views/home/WidgetFrame';
import ExternalToolsView from '../components/views/tools/ExternalToolsView';
import { HOME_WIDGETS, widgetAvailability } from '../components/views/home/widgetRegistry';
import { useHomeLayout } from '../components/views/home/useHomeLayout';
import { UEX_LINK, capToolGroups, groupToolLinks, memberToolLinks } from '../components/views/tools/toolLinks';
import { DEFAULT_HOME_LAYOUT } from '../lib/homeLayout';

const link = (id: number, title: string, category: string | undefined, sortOrder: number, audience: string[] = ['everyone'], words = 'Everyone'): ExternalTool => ({
    id, title, description: `${title} tool`, url: `https://example.org/${id}`, icon: 'fa-solid fa-link', audience, audienceWords: words, category, sortOrder,
});
const tiles = () => screen.queryAllByTestId('tool-tile').map((t) => t.textContent);
const titles = () => screen.queryAllByTestId('tool-tile').map((t) => t.querySelector('span span')?.textContent);
const widget = () => render(<ExternalToolsWidget size="S" now={0} />);
const gateCtx = () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.client, features: h.features, governmentsEnabled: false });

beforeEach(() => {
    h.tools = [];
    h.unread = false;
    h.perms = new Set(['user:toggle_duty']);
    h.client = false;
    h.features = {};
    h.homeLayout = undefined;
    h.updateHomeLayout.mockClear();
    h.setActiveView.mockClear();
    h.openExternalToolModal.mockClear();
    localStorage.clear();
});
afterEach(cleanup);

describe('the External Tools switch', () => {
    it('off, the widget is absent from the page, and the tray says the org has it off, never that somebody holds it', () => {
        h.features = { externalTools: { enabled: false } };
        expect(widgetAvailability(HOME_WIDGETS.external_tools, gateCtx())).toBe('feature');
        const { result } = renderHook(() => useHomeLayout());
        expect(result.current.placed.map((w) => w.key)).not.toContain('external_tools');
        expect(result.current.tray.off.map((s) => s.key)).toContain('external_tools');
        expect(result.current.tray.available.map((s) => s.key)).not.toContain('external_tools');
    });

    it('on by default: an org that never touched the switch has it, on the default arrangement, last', () => {
        expect(widgetAvailability(HOME_WIDGETS.external_tools, gateCtx())).toBe('ok');
        const { result } = renderHook(() => useHomeLayout());
        expect(result.current.placed.map((w) => w.key)).toContain('external_tools');
        expect(DEFAULT_HOME_LAYOUT.widgets.at(-1)?.key).toBe('external_tools');
    });

    it('it needs no permission: everyone means every member, so a permissionless member has it', () => {
        h.perms = new Set();
        expect(widgetAvailability(HOME_WIDGETS.external_tools, gateCtx())).toBe('ok');
    });
});

describe('Arrange', () => {
    it('hidden from Arrange it stays hidden, and the tray offers it back', async () => {
        const first = renderHook(() => useHomeLayout());
        act(() => first.result.current.startArranging());
        act(() => first.result.current.hide('external_tools'));
        await act(async () => { first.result.current.doneArranging(); });
        const written = h.updateHomeLayout.mock.calls[0][0] as { widgets: Array<{ key: string }> };
        expect(written.widgets.map((w) => w.key)).not.toContain('external_tools');
        first.unmount();

        h.homeLayout = written;
        const again = renderHook(() => useHomeLayout());
        expect(again.result.current.placed.map((w) => w.key)).not.toContain('external_tools');
        expect(again.result.current.tray.available.map((s) => s.key)).toEqual(['external_tools']);
    });

    it('an arranged home from before this widget keeps exactly what it had, and may add it', () => {
        h.homeLayout = { v: 1, widgets: [{ key: 'assigned_work', size: 'S' }] };
        const { result } = renderHook(() => useHomeLayout());
        expect(result.current.placed.map((w) => w.key)).toEqual(['assigned_work']);
        expect(result.current.tray.available.map((s) => s.key)).toContain('external_tools');
    });
});

describe('what it draws', () => {
    it('UEX and the org\'s links, each saying EVERYONE or OFFICERS ONLY as the canvas draws, and no permission in sight', () => {
        h.tools = [link(1, 'Erkul', undefined, 0), link(2, 'Starmap', undefined, 1, ['request:dispatch'], 'Dispatch Units'), link(3, 'Board', undefined, 2, ['admin:access'], 'Access the Admin Dashboard')];
        h.perms = new Set(['request:dispatch', 'admin:access']);
        widget();
        expect(tiles()).toEqual(['UEXEVERYONE', 'ErkulEVERYONE', 'StarmapOFFICERS ONLY', 'BoardOFFICERS ONLY']);
        const home = screen.getByTestId('external-tools');
        expect(home.outerHTML).not.toMatch(/dispatch units|access the admin|request:dispatch|admin:access/i);
    });

    it("an officer's link is missing for a recruit, and an editor's Home stays what reaches them", () => {
        // What the server sends a recruit never carries it. This is the second check: an editor's read carries every link for
        // Console › Links, and Home still draws only their own.
        h.tools = [link(1, 'Erkul', undefined, 0), link(2, 'Officers', undefined, 1, ['admin:access'], 'Access the Admin Dashboard')];
        h.perms = new Set(['admin:config:tools']);
        widget();
        expect(titles()).toEqual(['UEX', 'Erkul']);
        cleanup();
        h.perms = new Set(['admin:access']);
        widget();
        expect(titles()).toEqual(['UEX', 'Erkul', 'Officers']);
    });

    it('a tier word reaches nobody here too: a run that was missed hides the link', () => {
        h.tools = [link(1, 'Old', undefined, 0, ['Member'], 'Link editors only')];
        widget();
        expect(titles()).toEqual(['UEX']);
    });

    it('categories A to Z, General last, each by its order then its title; UEX leads with no heading', () => {
        h.tools = [
            link(1, 'Zeta', 'Ships', 2),
            link(2, 'Alpha', 'Ships', 1),
            link(3, 'Plain', undefined, 0),
            link(4, 'Filed', 'General', 0),
            link(5, 'Beta', 'Logistics', 0),
        ];
        widget();
        expect(titles().slice(0, 6)).toEqual(['UEX', 'Beta', 'Alpha', 'Zeta', 'Filed', 'Plain']);
        const heads = [...document.querySelectorAll('[data-tool-group]')].map((g) => g.getAttribute('data-tool-group'));
        expect(heads).toEqual(['Logistics', 'Ships', 'General']);
    });

    it('nothing categorised draws no heading', () => {
        h.tools = [link(1, 'Erkul', undefined, 0)];
        widget();
        expect(document.querySelectorAll('[data-tool-group]')).toHaveLength(0);
        expect(titles()).toEqual(['UEX', 'Erkul']);
    });

    it('shows the first six, in that order; the rest are behind All N links, and N counts them all', () => {
        h.tools = Array.from({ length: 9 }, (_, i) => link(i + 1, `L${i + 1}`, undefined, i));
        widget();
        expect(titles()).toEqual(['UEX', 'L1', 'L2', 'L3', 'L4', 'L5']);
        render(<ExternalToolsAllLink />);
        fireEvent.click(screen.getByRole('button', { name: 'All 10 links →' }));
        expect(h.setActiveView).toHaveBeenCalledWith('external-tools');
    });

    it('All N links only for a viewer who can open the view, and only when there is more than UEX', () => {
        h.tools = [link(1, 'Erkul', undefined, 0)];
        h.perms = new Set();
        // Every member opens the view, so the viewer who cannot is a Client (or the module off).
        h.client = true;
        const { container } = render(<ExternalToolsAllLink />);
        expect(container).toBeEmptyDOMElement();
        cleanup();
        h.client = false;
        h.tools = [];
        const alone = render(<ExternalToolsAllLink />);
        expect(alone.container).toBeEmptyDOMElement();
    });

    it("an org's own UEX link is the one tile, wherever it files it", () => {
        const own = { ...link(1, 'Our UEX', 'Trade', 0), url: 'https://portal.uexcorp.space/x' };
        h.tools = [own];
        expect(memberToolLinks(h.tools as ExternalTool[], [])).toEqual([own]);
        h.tools = [{ ...link(2, 'Lookalike', undefined, 0), url: 'https://uexcorp.space.evil.example/' }];
        expect(memberToolLinks(h.tools as ExternalTool[], [])[0]).toBe(UEX_LINK);
    });

    it('a tile opens in a new tab with no opener; an address that is not safe is drawn with no link', () => {
        h.tools = [link(1, 'Good', undefined, 0), { ...link(2, 'Bad', undefined, 1), url: 'javascript:alert(1)' }];
        widget();
        const good = screen.getByText('Good').closest('a');
        expect(good).toHaveAttribute('href', 'https://example.org/1');
        expect(good).toHaveAttribute('target', '_blank');
        expect(good).toHaveAttribute('rel', 'noopener noreferrer');
        expect(screen.getByText('Bad').closest('a')).toBeNull();
    });

    it('Add a link is an editor\'s alone: hidden, never greyed', () => {
        widget();
        expect(screen.queryByRole('button', { name: 'Add a link' })).toBeNull();
        cleanup();
        h.perms = new Set(['admin:config:tools']);
        widget();
        fireEvent.click(screen.getByRole('button', { name: 'Add a link' }));
        expect(h.openExternalToolModal).toHaveBeenCalledWith();
    });

});

describe('the server could not tell who may read the links', () => {
    const frame = () => render(<WidgetFrame spec={HOME_WIDGETS.external_tools} span={4} size="S" now={0} arranging={false} isFirst isLast={false} onMoveUp={vi.fn()} onMoveDown={vi.fn()} onHide={vi.fn()} />);
    const source = () => screen.getByTestId('widget-source').textContent;

    it('a list that was read carries no source word, and no line', () => {
        h.tools = [link(1, 'Erkul', undefined, 0)];
        frame();
        expect(screen.queryByTestId('widget-source')).toBeNull();
        expect(screen.queryByTestId('tools-unread')).toBeNull();
    });

    it('nothing held: the frame drops LIVE and says so, UEX stands under a line, and an editor gets no Add a link and no count', () => {
        h.unread = true;
        h.perms = new Set(['user:toggle_duty', 'admin:config:tools']);
        frame();
        expect(source()).toBe('· UNAVAILABLE');
        expect(screen.queryByText(/LIVE/)).toBeNull();
        expect(screen.getByTestId('tools-unread')).toHaveTextContent("Your org's links could not be read just now");
        expect(titles()).toEqual(['UEX']);
        expect(screen.queryByRole('button', { name: 'Add a link' })).toBeNull();
    });

    it('a list held stays on the tiles, with the line, and no "All N links" counts it', () => {
        h.unread = true;
        h.tools = [link(1, 'Erkul', undefined, 0), link(2, 'Trade', undefined, 1)];
        frame();
        expect(titles()).toEqual(['UEX', 'Erkul', 'Trade']);
        expect(screen.getByTestId('tools-unread')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /All \d+ links/ })).toBeNull();
    });

    it('the long list says the same line and claims no count', () => {
        h.unread = true;
        render(<ExternalToolsView />);
        expect(screen.getByTestId('tools-unread')).toBeInTheDocument();
        expect(screen.queryByText(/^\d+ links?$/)).toBeNull();
    });

    it('the long list is a module page: its own scroll, its body on the one module cap and the house gutter', () => {
        h.unread = true;
        render(<ExternalToolsView />);
        const body = screen.getByTestId('tools-unread').parentElement as HTMLElement;
        expect(body).toHaveAttribute('data-page-body', 'default');
        expect(body).toHaveClass('mx-auto', 'max-w-[1480px]', 'px-4', 'md:px-8');
        expect(body.parentElement).toHaveClass('overflow-y-auto');
    });

    it('a real empty is not a could-not-tell: no line, and an editor can add', () => {
        h.perms = new Set(['user:toggle_duty', 'admin:config:tools']);
        widget();
        expect(screen.queryByTestId('tools-unread')).toBeNull();
        expect(screen.getByRole('button', { name: 'Add a link' })).toBeInTheDocument();
    });
});

describe('capToolGroups', () => {
    it('cuts in reading order and drops a group left with nothing', () => {
        const groups = groupToolLinks([link(1, 'A', 'One', 0), link(2, 'B', 'One', 1), link(3, 'C', 'Two', 0)]);
        expect(capToolGroups(groups, 2).map((g) => [g.key, g.tools.map((t) => t.title)])).toEqual([['One', ['A', 'B']]]);
    });
});

describe('the long list', () => {
    it('keeps categories and order, with no hero and no role: a member with no matching permission sees only what reaches them', () => {
        h.tools = [link(1, 'Zeta', 'Ships', 2), link(2, 'Alpha', 'Ships', 1), link(3, 'Plain', undefined, 0), link(4, 'Officers', 'Ships', 0, ['admin:access'], 'x')];
        render(<ExternalToolsView />);
        const heading = screen.getByRole('heading', { level: 1, name: 'External tools' });
        expect(heading).toBeInTheDocument();
        expect(screen.queryByText(/MODULE · EXTERNAL TOOLS/)).toBeNull();
        const titlesInOrder = screen.getAllByRole('heading', { level: 3 }).map((n) => n.textContent);
        expect(titlesInOrder).toEqual(['UEX', 'Alpha', 'Zeta', 'Plain']);
        expect([...document.querySelectorAll('[data-tool-group]')].map((g) => g.getAttribute('data-tool-group'))).toEqual(['Ships', 'General']);
        expect(screen.getByText('4 links')).toBeInTheDocument();
    });

    it('is a module page: the kit ModuleHeader owns its one h1, with no crumb trail', () => {
        render(<ExternalToolsView />);
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        expect(screen.getByRole('heading', { level: 1, name: 'External tools' }).closest('[data-module-header]')).not.toBeNull();
        expect(document.querySelector('[data-page-bar]')).toBeNull();
        expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    });

    it('an address that is not safe is drawn with no link here too', () => {
        h.tools = [{ ...link(1, 'Bad', undefined, 0), url: 'javascript:alert(1)' }];
        render(<ExternalToolsView />);
        expect(screen.getByText('Bad').closest('a')).toBeNull();
    });
});
