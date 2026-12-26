import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
    ALL_NAV_ITEMS, CLIENT_EXTRA_VIEWS, CLIENT_NAV, LOGISTICS_PAGES, NON_PLACE_LABELS, OFF_SIDEBAR_PLACES,
} from '../lib/navManifest';
import { ENTITY_VIEWS } from '../lib/addressable';
import { setClientApp, viewCodeOf } from '../lib/screenPreload';
import { CONSOLE_PAGE_IDS } from '../lib/adminConsole/pages';
import { timeBudget } from './helpers/timeBudget';

/**
 * DashboardApp's VIEW_CODE: the code each view key is drawn from, held against every key the nav and the addresses name, so a
 * new view is either started before it is opened or named here as having no code of its own.
 */
vi.setConfig({ hookTimeout: timeBudget(30_000) });

// A phantom (no case in the switch), and two v15 keys NavigationContext answers with another view before anything is drawn.
const NONE = ['hr', 'marketplace-listing', 'warrants'];

const fleet = vi.hoisted(() => ({ loads: 0 }));
/** The two maps DashboardApp hands over, as it hands them: every view key there is. */
const registered = vi.hoisted(() => ({ member: [] as string[], client: [] as string[] }));
vi.mock('../lib/screenPreload', async (original) => {
    const real = await original<typeof import('../lib/screenPreload')>();
    return {
        ...real,
        registerViewCode: (member: Record<string, unknown>, client: Record<string, unknown>) => {
            registered.member = Object.keys(member);
            registered.client = Object.keys(client);
            real.registerViewCode(member as never, client as never);
        },
    };
});
vi.mock('../components/views/fleet/FleetManagerView', () => { fleet.loads += 1; return { default: () => null }; });
vi.mock('../components/views/client/ClientHomeView', () => ({ default: () => null }));

const names = () => {
    const out = new Set<string>();
    for (const i of [...ALL_NAV_ITEMS, ...OFF_SIDEBAR_PLACES, ...CLIENT_NAV, ...LOGISTICS_PAGES]) { out.add(i.view); for (const v of i.alsoActive ?? []) out.add(v); }
    for (const v of [...CLIENT_EXTRA_VIEWS, ...Object.keys(NON_PLACE_LABELS), ...Object.values(ENTITY_VIEWS)]) out.add(v);
    return [...out].sort();
};

beforeAll(async () => { await import('../DashboardApp'); });

describe("every view key's code", () => {
    it('is named for every destination, its record views, the off-sidebar places, the Client app and every address', () => {
        const all = names();
        expect(all.length).toBeGreaterThan(50);
        expect(all.filter((v) => viewCodeOf(v) === null)).toEqual(NONE);
    });

    it('is the code the key draws: starting Fleet loads Fleet and nothing else', async () => {
        expect(fleet.loads).toBe(0);
        const before = names().filter((v) => viewCodeOf(v)?.isLoaded());
        await viewCodeOf('fleet')?.preload();
        expect(fleet.loads).toBe(1);
        expect(names().filter((v) => viewCodeOf(v)?.isLoaded())).toEqual([...before, 'fleet'].sort());
    });

    it("is the Client app's own on the keys it shares, and never a member screen's", () => {
        const shared = ['dashboard', 'requests', 'request-detail', 'account'];
        const member = shared.map(viewCodeOf);
        setClientApp(true);
        try {
            const client = shared.map(viewCodeOf);
            client.forEach((c, i) => { expect(c, shared[i]).not.toBeNull(); expect(c, shared[i]).not.toBe(member[i]); });
            expect(viewCodeOf('marketplace')).not.toBeNull();
        } finally {
            setClientApp(false);
        }
    });

    it('a console page names its own code once the console is here', async () => {
        const { CONSOLE_REGISTRY } = await import('../components/views/admin/console/registry');
        for (const id of CONSOLE_PAGE_IDS) {
            expect(typeof CONSOLE_REGISTRY[id].preload, id).toBe('function');
            expect(CONSOLE_REGISTRY[id].isLoaded(), id).toBe(false);
        }
    });
});
