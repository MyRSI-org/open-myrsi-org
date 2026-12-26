import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
    HOVER_MS, IDLE_AFTER_MS, IDLE_VIEWS, dialogIntent, onIntent, preloadBootCode, preloadConsolePage, preloadView, registerConsoleCode,
    registerDialogCode, registerViewCode, setClientApp, startIdlePreload, viewCodeOf, type DialogKey, type ScreenCode,
} from '../lib/screenPreload';
import ConsoleRail from '../components/views/admin/console/shell/ConsoleRail';
import ModuleHeader from '../components/shared/ui/surface/ModuleHeader';

/**
 * lib/screenPreload.ts; the idle pass takes at most four views of the viewer's own nav, one at a time, and nothing on a
 * connection that should not spend it.
 */
const code = (loaded = false) => {
    const c = { here: loaded, preload: vi.fn(async () => { c.here = true; }), isLoaded: () => c.here };
    return c;
};
type Code = ReturnType<typeof code>;
const views = (...keys: string[]): Record<string, Code> => Object.fromEntries(keys.map((k) => [k, code()]));
const started = (map: Record<string, Code>) => Object.keys(map).filter((k) => map[k].preload.mock.calls.length > 0);
const asMap = (m: Record<string, Code>) => m as Readonly<Record<string, ScreenCode>>;

const connection = (value: unknown) => Object.defineProperty(navigator, 'connection', { value, configurable: true });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    registerViewCode({}, {});
    registerConsoleCode({});
    registerDialogCode({} as Readonly<Record<DialogKey, ScreenCode>>);
    setClientApp(false);
    delete (navigator as { connection?: unknown }).connection;
    delete (window as { requestIdleCallback?: unknown }).requestIdleCallback;
    delete (window as { cancelIdleCallback?: unknown }).cancelIdleCallback;
});

describe('a control about to be used', () => {
    const start = vi.fn();
    const Row = ({ n }: { n: number }) => <button {...onIntent(start)}>Row {n}</button>;
    beforeEach(() => { start.mockReset(); });
    const row = () => screen.getByRole('button');

    it('starts its code after the pointer has rested on it 60 ms', () => {
        render(<Row n={1} />);
        fireEvent.pointerEnter(row());
        vi.advanceTimersByTime(HOVER_MS - 1);
        expect(start).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(start).toHaveBeenCalledTimes(1);
    });

    it('a pointer that sweeps past starts nothing, even when the row was drawn again under it', () => {
        const { rerender } = render(<Row n={1} />);
        fireEvent.pointerEnter(row());
        rerender(<Row n={2} />);
        fireEvent.pointerLeave(row());
        vi.advanceTimersByTime(1000);
        expect(start).not.toHaveBeenCalled();
    });

    it('a press and the focus start it at once', () => {
        render(<Row n={1} />);
        fireEvent.pointerDown(row());
        expect(start).toHaveBeenCalledTimes(1);
        fireEvent.focus(row());
        expect(start).toHaveBeenCalledTimes(2);
    });
});

describe('whose code', () => {
    it("a Client's shared keys are the Client app's own views; every other key is the one there is", () => {
        const member = views('dashboard', 'help');
        const client = views('dashboard');
        registerViewCode(asMap(member), asMap(client));
        preloadView('dashboard');
        expect([started(member), started(client)]).toEqual([['dashboard'], []]);
        setClientApp(true);
        expect(viewCodeOf('dashboard')).toBe(client.dashboard);
        expect(viewCodeOf('help')).toBe(member.help);
    });

    it("a boot address's own page starts before the viewer is known, but never a key the Client app draws a screen of its own on", async () => {
        const member = views('request-detail', 'fleet', 'admin');
        const client = views('request-detail');
        registerViewCode(asMap(member), asMap(client));
        const members = code();
        registerConsoleCode({ home: code() as ScreenCode, 'people.members': members as ScreenCode });
        preloadBootCode('request-detail');
        expect([started(member), started(client)]).toEqual([[], []]);
        preloadBootCode('fleet');
        preloadBootCode('admin', 'people.members');
        await vi.advanceTimersByTimeAsync(0);
        expect(started(member)).toEqual(['fleet', 'admin']);
        expect(members.preload).toHaveBeenCalledTimes(1);
        expect(() => preloadBootCode('constructor')).not.toThrow();
    });

    it('a key with no code of its own does nothing, whatever it is called', () => {
        expect(viewCodeOf('constructor')).toBeNull();
        expect(() => { preloadView('nowhere'); preloadConsolePage('nowhere'); }).not.toThrow();
    });

    it("a console page starts the console's own code first, then the page's; the Admin row takes its Home", async () => {
        const order: string[] = [];
        const seen = (k: string): ScreenCode => ({ preload: async () => { order.push(k); }, isLoaded: () => false });
        registerViewCode({ admin: seen('console') }, {});
        registerConsoleCode({ home: seen('home'), 'people.members': seen('members') });
        preloadConsolePage('people.members');
        await vi.advanceTimersByTimeAsync(0);
        expect(order).toEqual(['console', 'members']);
        order.length = 0;
        preloadView('admin');
        await vi.advanceTimersByTimeAsync(0);
        expect(order).toEqual(['console', 'home']);
    });
});

describe('the controls that call it', () => {
    it("the console rail: each row its own page, an area's row the page it lands on", async () => {
        const pages = views('home', 'structure', 'structure.units', 'analytics');
        registerConsoleCode(asMap(pages));
        const onOpen = vi.fn();
        render(<ConsoleRail page="home" canOpen={(p) => p === 'home' || p === 'structure.units' || p === 'analytics'} onOpen={onOpen} />);
        fireEvent.pointerDown(screen.getByRole('button', { name: /Analytics/ }));
        await vi.advanceTimersByTimeAsync(0);
        expect(started(pages)).toEqual(['analytics']);
        fireEvent.focus(screen.getByRole('button', { name: /Structure/ }));
        await vi.advanceTimersByTimeAsync(0);
        expect(started(pages)).toEqual(['structure.units', 'analytics']);
        expect(onOpen).not.toHaveBeenCalled();
    });

    it("a module header's section starts the code it is given, and nothing when it has none", () => {
        const start = vi.fn();
        render(<ModuleHeader icon="fa-x" title="T" sectionsLabel="T" sections={[
            { key: 'a', label: 'One', icon: 'fa-a', current: true, onSelect: vi.fn() },
            { key: 'b', label: 'Two', icon: 'fa-b', onSelect: vi.fn(), href: '?x', intent: onIntent(start) },
        ]} />);
        const links = [...document.querySelectorAll('a')].filter((a) => a.textContent?.includes('Two'));
        expect(links.length).toBeGreaterThan(0);
        fireEvent.pointerDown(links[0]);
        expect(start).toHaveBeenCalledTimes(1);
        fireEvent.pointerDown(screen.getAllByText('One')[0]);
        expect(start).toHaveBeenCalledTimes(1);
    });

    it("a dialog's opener starts the dialog's code", () => {
        const dialogs = views('conduct', 'eam');
        registerDialogCode(dialogs as unknown as Readonly<Record<DialogKey, ScreenCode>>);
        render(<><span {...dialogIntent('conduct')}><button>Add conduct</button></span><button {...dialogIntent('eam')}>EAM</button></>);
        fireEvent.pointerDown(screen.getByRole('button', { name: 'Add conduct' }));
        expect(started(dialogs)).toEqual(['conduct']);
        fireEvent.focus(screen.getByRole('button', { name: 'EAM' }));
        expect(started(dialogs)).toEqual(['conduct', 'eam']);
    });
});

describe('the idle pass', () => {
    const NAV = ['dashboard', 'requests', 'dispatch', 'operations', 'roster', 'org-chart', 'fleet'];
    const settle = async () => { for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(300); };

    it('waits for the boot to settle, then takes four of the nav in its order: never the page on screen, never one already here', async () => {
        const map = views(...NAV);
        map.requests.here = true;
        registerViewCode(asMap(map), {});
        startIdlePreload(NAV, 'dashboard');
        await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS - 1);
        expect(started(map)).toEqual([]);
        await settle();
        expect(started(map)).toEqual(['dashboard', 'dispatch', 'operations', 'roster', 'org-chart']);
        // The page on screen is only waited for; the four are the pass's own.
        expect(started(map).length).toBe(IDLE_VIEWS + 1);
        expect(map.fleet.preload).not.toHaveBeenCalled();
    });

    it('one at a time: the next waits for the one before', async () => {
        const map = views(...NAV);
        let land: () => void = () => undefined;
        map.requests.preload.mockImplementation(() => new Promise<void>((r) => { land = r; }));
        registerViewCode(asMap(map), {});
        startIdlePreload(NAV, 'dashboard');
        await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS);
        await settle();
        expect(started(map)).toEqual(['dashboard', 'requests']);
        land();
        await settle();
        expect(started(map)).toEqual(['dashboard', 'requests', 'dispatch', 'operations', 'roster']);
    });

    it('takes an idle moment where the browser gives one', async () => {
        const map = views('dashboard', 'requests');
        registerViewCode(asMap(map), {});
        let idle: () => void = () => undefined;
        Object.assign(window, { requestIdleCallback: (run: () => void) => { idle = run; return 1; }, cancelIdleCallback: vi.fn() });
        startIdlePreload(['dashboard', 'requests'], 'dashboard');
        await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS + 5000);
        expect(started(map)).toEqual(['dashboard']);
        idle();
        expect(started(map)).toEqual(['dashboard', 'requests']);
    });

    it.each([[{ saveData: true, effectiveType: '4g' }], [{ effectiveType: '3g' }], [{ effectiveType: '2g' }], [{ effectiveType: 'slow-2g' }]])(
        'never on a connection that should not spend it: %j', async (conn) => {
            connection(conn);
            const map = views(...NAV);
            registerViewCode(asMap(map), {});
            startIdlePreload(NAV, 'dashboard');
            await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS);
            await settle();
            expect(started(map)).toEqual([]);
        });

    it('a 4g connection, or one the browser does not name, takes it', async () => {
        connection({ saveData: false, effectiveType: '4g' });
        const map = views('dashboard', 'requests');
        registerViewCode(asMap(map), {});
        startIdlePreload(['requests'], 'dashboard');
        await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS);
        await settle();
        expect(started(map)).toContain('requests');
    });

    it('stops with the shell', async () => {
        const map = views(...NAV);
        registerViewCode(asMap(map), {});
        const stop = startIdlePreload(NAV, 'dashboard');
        await vi.advanceTimersByTimeAsync(IDLE_AFTER_MS + 250);
        stop();
        const before = started(map);
        await settle();
        expect(started(map)).toEqual(before);
        expect(before.length).toBeLessThan(NAV.length);
    });
});
