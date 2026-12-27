import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

/**
 * Connections › Feeds and keys. Pinned.
 *   - the two halves read apart: a refused feeds read (403) leaves keys drawn, and a failed keys read leaves
 *     the feeds drawn, each saying so in its own place with Try again (never "No keys" for a read that
 *     failed).
 *   - each half is there only for its own permission (intel:manage with Intelligence on; admin:config:api), hidden
 *     otherwise, and keys stay while Intelligence is off;
 *   - no credential is ever in the DOM: a partner key typed to add or replace a feed is sent and the field emptied;
 *     keys list carries labels and dates only; a new key is shown once, and gone once Done is pressed;
 *   - keys half gives this org's feed address (its origin) to copy, as v15's "Your Feed Endpoint" did.
 */
const FEED = '0f0f0f0f-0000-4000-8000-000000000001';
const MINTED = 'sk_minted_once_ABCDEFGH';
const PARTNER = 'pk_partner_secret_123';

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    feeds: null as null | (() => unknown),
    keys: null as null | (() => unknown),
    rpcLog: [] as Array<{ action: string; payload: Record<string, unknown> }>,
    confirm: vi.fn(async () => true),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            if (q === 'intel_feeds' && h.feeds) return h.feeds();
            throw new Error(`no read for ${q}`);
        },
    },
}));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => String(s ?? ''), { date: (s: string) => s.slice(0, 10), time: () => '', prefs: {} });
    return {
        useAuth: () => ({ currentUser: { id: 7, roleId: 4, permissions: [...h.perms] }, hasPermission: (p: string) => h.perms.has(p) }),
        useFormatDate: () => fmt,
    };
});
// One stable object, as the provider's: the page's reads key on `rpcAction`.
const DATA = {
        get orgMeta() { return { features: h.features, clientRoleId: 1 }; },
        rpcAction: async (action: string, payload: Record<string, unknown> = {}) => {
            h.rpcLog.push({ action, payload });
            if (action === 'api:list_keys') return h.keys ? h.keys() : [];
            if (action === 'admin:get_intel_sharing_config') return { maxShareableClearance: 1 };
            if (action === 'api:create_key') return { id: 'k9', label: payload.label, createdAt: '2026-10-16T10:00:00Z', lastUsedAt: null, fingerprint: '7C41D0', rawKey: MINTED };
            return {};
        },
};
vi.mock('../contexts/DataContext', () => ({ useData: () => DATA }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ securityClearances: [{ id: 1, level: 0, name: 'Unrestricted' }, { id: 2, level: 1, name: 'Restricted' }, { id: 3, level: 2, name: 'Secret' }] }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ consolePage: 'connections.intel', consoleItem: null, openConsole: vi.fn() }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: {}, aiConfig: {}, starCommsConfig: {}, brandingConfig: {} }) }));

const FeedsKeysPage = (await import('../components/views/admin/console/connections/FeedsKeysPage')).default;
const { ConsoleHomeProvider } = await import('../components/views/admin/console/shell/ConsoleHomeContext');

const feedRow = { id: FEED, label: 'Red Wake', url: 'https://feed.redwake.example/api/v1/intel', syncReports: true, syncWarrants: false, syncBulletins: true, inboundMaxClearance: 1, lastSyncedAt: null, partnerOrganizationId: null, createdAt: '2026-10-01T00:00:00Z' };
const keyRow = { id: 'k1', label: 'Nine Tails', createdAt: '2026-09-01T00:00:00Z', lastUsedAt: null };
const forbidden = () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); };

const mount = async () => {
    const r = render(<ConsoleHomeProvider refreshKey={0}><FeedsKeysPage page="connections.intel" item={null} /></ConsoleHomeProvider>);
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
    return r;
};
const html = () => document.body.innerHTML;

beforeEach(() => {
    h.perms = new Set(['intel:manage', 'admin:config:api']);
    h.features = { intel: { enabled: true } };
    h.feeds = () => ({ intelFeeds: [feedRow], intelFeedsMeta: { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null } });
    h.keys = () => [keyRow];
    h.rpcLog = [];
    h.confirm.mockClear();
});
afterEach(cleanup);

describe('Feeds and keys — two halves, read apart', () => {
    it('a refused feeds read (403) says so in its place, and keys are drawn beside it', async () => {
        h.feeds = forbidden;
        await mount();
        expect(screen.getByTestId('feeds-unreadable')).toHaveTextContent('Couldn’t load feeds.');
        expect(within(screen.getByTestId('keys-half')).getByText('Nine Tails')).toBeInTheDocument();
        expect(screen.queryByTestId('keys-unreadable')).toBeNull();
    });

    it('a failed keys read says so (never "No keys"), and feeds are drawn beside it', async () => {
        h.keys = () => { throw new Error('The keys could not be read.'); };
        await mount();
        expect(screen.getByTestId('keys-unreadable')).toBeInTheDocument();
        expect(screen.queryByTestId('keys-none')).toBeNull();
        expect(within(screen.getByTestId('feeds-half')).getByText('Red Wake')).toBeInTheDocument();
    });

    it('each half is there only for its own permission; keys stay while Intelligence is off', async () => {
        h.perms = new Set(['admin:config:api']);
        const keysOnly = await mount();
        expect(screen.queryByTestId('feeds-half')).toBeNull();
        expect(h.rpcLog.some((c) => c.action === 'api:list_keys')).toBe(true);
        keysOnly.unmount();
        h.perms = new Set(['intel:manage']);
        h.rpcLog = [];
        const feedsOnly = await mount();
        expect(screen.queryByTestId('keys-half')).toBeNull();
        expect(h.rpcLog.some((c) => c.action === 'api:list_keys')).toBe(false);
        feedsOnly.unmount();
        h.perms = new Set(['intel:manage', 'admin:config:api']);
        h.features = { intel: { enabled: false } };
        await mount();
        expect(screen.queryByTestId('feeds-half')).toBeNull();
        expect(screen.getByTestId('feeds-off')).toBeInTheDocument();
        expect(screen.getByTestId('keys-half')).toBeInTheDocument();
    });

    it('keys half gives this org\'s feed address to copy (v15\'s "Your Feed Endpoint"): the origin a partner pastes', async () => {
        h.perms = new Set(['admin:config:api']);
        await mount();
        const address = within(screen.getByTestId('keys-half')).getByTestId('feed-address');
        expect(address).toHaveTextContent('Feed address');
        expect(within(address).getByText(window.location.origin)).toBeInTheDocument();
        expect(screen.getByTestId('keys-half')).toHaveTextContent('Bulletins are included only if posted with Share with allies.');
    });
});

describe('Feeds and keys — no credential is ever in the DOM', () => {
    it('a partner key is sent write-only, to add a feed or replace its key, and the field is emptied', async () => {
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Add feed' }));
        const add = screen.getByTestId('feed-add');
        fireEvent.change(within(add).getByLabelText('Name'), { target: { value: 'Nine Tails' } });
        fireEvent.change(within(add).getByLabelText('Feed address'), { target: { value: 'https://feed.ninetails.example/api' } });
        const key = within(add).getByLabelText('Their key') as HTMLInputElement;
        expect(key.type).toBe('password');
        fireEvent.change(key, { target: { value: PARTNER } });
        await act(async () => { fireEvent.submit(add); });
        expect(h.rpcLog.find((c) => c.action === 'intel:add_feed')?.payload).toEqual({ label: 'Nine Tails', url: 'https://feed.ninetails.example/api', apiKey: PARTNER });
        expect(key.value).toBe('');

        fireEvent.click(screen.getByRole('button', { name: 'Replace key' }));
        const replace = screen.getByRole('form', { name: 'Replace key: Red Wake' });
        fireEvent.change(within(replace).getByLabelText('New partner key'), { target: { value: `${PARTNER}-2` } });
        await act(async () => { fireEvent.submit(replace); });
        expect(h.rpcLog.find((c) => c.action === 'intel:update_feed')?.payload).toEqual({ feedId: FEED, updates: { apiKey: `${PARTNER}-2` } });
        expect(html()).not.toContain(PARTNER);
        // The row shows the feed's host, never a key.
        expect(within(screen.getByTestId('feed-row')).getByText('feed.redwake.example')).toBeInTheDocument();
    });

    it('keys list carries labels and dates only; a new key is shown once, and gone after Done', async () => {
        h.keys = () => [{ ...keyRow, keyPrefix: 'sk_leak', keyHash: 'deadbeef' }];
        await mount();
        expect(html()).not.toContain('sk_leak');
        expect(html()).not.toContain('deadbeef');
        fireEvent.click(screen.getByRole('button', { name: 'New key' }));
        fireEvent.change(screen.getByLabelText('Partner'), { target: { value: 'Red Wake' } });
        await act(async () => { fireEvent.submit(screen.getByRole('form', { name: 'Create key' })); });
        expect(within(screen.getByTestId('key-minted')).getByText(MINTED)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(screen.queryByTestId('key-minted')).toBeNull();
        expect(html()).not.toContain(MINTED);
    });
});

// A key's last use is drawn (it read "Never" for every key in v15), and two keys with the same label are told apart by a
// six-digit fingerprint of the key's hash, never by any part of the key.
describe('Feeds and keys — telling keys apart', () => {
    it('a used key says when it was last used, an unused one says so; two same-named keys show different fingerprints', async () => {
        h.keys = () => [
            { ...keyRow, lastUsedAt: '2026-11-20T08:00:00Z', fingerprint: '3F9AC2' },
            { ...keyRow, id: 'k2', fingerprint: 'B0D417' },
        ];
        await mount();
        const rows = screen.getAllByTestId('key-row');
        expect(rows[0]).toHaveTextContent('Last used');
        expect(rows[0]).not.toHaveTextContent('Never used');
        expect(rows[1]).toHaveTextContent('Never used');
        expect(within(rows[0]).getByTestId('key-fingerprint')).toHaveTextContent('Key 3F9AC2');
        expect(within(rows[1]).getByTestId('key-fingerprint')).toHaveTextContent('Key B0D417');
        // Sweep (recorded item): the Revoke dialog names the twin it revokes by the same fingerprint (mutant: drop it, red here).
        await act(async () => { fireEvent.click(within(rows[1]).getByRole('button', { name: 'Revoke' })); });
        expect(h.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Revoke Nine Tails?', message: expect.stringMatching(/^Key B0D417. Anyone using it loses access/) }));
    });

    it('anything but six hex digits is never drawn as a fingerprint (a whole hash, a key prefix)', async () => {
        const hash = 'a'.repeat(64);
        h.keys = () => [{ ...keyRow, fingerprint: hash }, { ...keyRow, id: 'k2', fingerprint: 'sk_abc' }];
        await mount();
        expect(screen.queryByTestId('key-fingerprint')).toBeNull();
        expect(html()).not.toContain(hash);
        expect(html()).not.toContain('sk_abc');
    });

    it('a new key shows the fingerprint its row will carry', async () => {
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'New key' }));
        fireEvent.change(screen.getByLabelText('Partner'), { target: { value: 'Red Wake' } });
        await act(async () => { fireEvent.submit(screen.getByRole('form', { name: 'Create key' })); });
        expect(within(screen.getByTestId('key-minted')).getByTestId('minted-fingerprint')).toHaveTextContent('Key 7C41D0');
    });
});

describe('Feeds and keys — which alliance a key or a feed belongs to', () => {
    it('a key minted for an alliance, and a feed one feeds, say which partner; a manual one says nothing', async () => {
        h.keys = () => [
            { ...keyRow, alliance: { allianceId: 'al-1', partnerName: 'Azure Lantern' } },
            { id: 'k2', label: 'By hand', createdAt: '2026-09-02T00:00:00Z', lastUsedAt: null, alliance: null },
        ];
        h.feeds = () => ({ intelFeeds: [{ ...feedRow, alliance: { allianceId: 'al-1', partnerName: 'Azure Lantern' } }], intelFeedsMeta: { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null } });
        await mount();
        const keys = screen.getAllByTestId('key-row');
        expect(within(keys[0]).getByTestId('key-alliance')).toHaveTextContent('Alliance · Azure Lantern');
        expect(within(keys[1]).queryByTestId('key-alliance')).toBeNull();
        expect(within(screen.getByTestId('feed-row')).getByTestId('feed-alliance')).toHaveTextContent('Alliance · Azure Lantern');
    });

    it('a partner that has left reads as one; a malformed or extra field on the alliance never reaches the page', async () => {
        h.keys = () => [{ ...keyRow, alliance: { allianceId: 'al-1', partnerName: null, partnerOrgId: 'org-secret-id' } }];
        h.feeds = () => ({ intelFeeds: [{ ...feedRow, alliance: { partnerName: 'No id' } }], intelFeedsMeta: { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null } });
        await mount();
        expect(screen.getByTestId('key-alliance')).toHaveTextContent('Alliance · former partner');
        expect(html()).not.toContain('org-secret-id');
        expect(screen.queryByTestId('feed-alliance')).toBeNull();
    });
});

// Two cards, each headed once in the accent, each a list; the forms open on demand; a feed added by hand says its host, an
// alliance's says its partner (once, not both); the page says a key is never shown back once.
describe('Feeds and keys: two clean lists', () => {
    it('two cards headed in the accent, no repeated explainer, the add forms closed until asked for', async () => {
        h.feeds = () => ({ intelFeeds: [feedRow, { ...feedRow, id: 'f2', label: 'Lantern', alliance: { allianceId: 'al-1', partnerName: 'Azure Lantern' } }], intelFeedsMeta: { cap: 50, returned: 2, saturated: false, oldestIncludedAt: null } });
        await mount();
        const feedsHead = within(screen.getByTestId('feeds-half')).getByRole('heading', { name: 'Incoming feeds' });
        const keysHead = within(screen.getByTestId('keys-half')).getByRole('heading', { name: 'Issued keys' });
        expect(feedsHead.className).toContain('text-accent');
        expect(keysHead.className).toContain('text-accent');
        // No explainer in either card: what the page is for is said once, above them.
        expect(screen.getByTestId('feeds-half').textContent).not.toMatch(/never shown|share with you|Saved encrypted/i);
        expect(screen.getByTestId('keys-half').textContent).not.toMatch(/never shown|lets one partner|with the key you send/i);
        expect(screen.queryByTestId('feed-add')).toBeNull();
        expect(screen.queryByRole('form', { name: 'Create key' })).toBeNull();
        const [byHand, alliance] = screen.getAllByTestId('feed-row');
        expect(within(byHand).getByTestId('feed-host')).toHaveTextContent('feed.redwake.example');
        expect(within(byHand).queryByTestId('feed-alliance')).toBeNull();
        expect(within(alliance).getByTestId('feed-alliance')).toHaveTextContent('Alliance · Azure Lantern');
        expect(within(alliance).queryByTestId('feed-host')).toBeNull();
        // Cancel closes a form it opened, and the act comes back.
        fireEvent.click(screen.getByRole('button', { name: 'Add feed' }));
        fireEvent.click(within(screen.getByTestId('feed-add')).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByTestId('feed-add')).toBeNull();
        expect(screen.getByRole('button', { name: 'Add feed' })).toBeInTheDocument();
    });

    it('deleting an alliance\'s feed says sharing is withdrawn both ways, and keys are read again (its pair\'s key went with it)', async () => {
        h.feeds = () => ({ intelFeeds: [{ ...feedRow, alliance: { allianceId: 'al-1', partnerName: 'Azure Lantern' } }], intelFeedsMeta: { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null } });
        await mount();
        const before = h.rpcLog.filter((c) => c.action === 'api:list_keys').length;
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete feed' })); });
        await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
        expect(h.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringMatching(/^Sharing with Azure Lantern stops both ways until each side signs again/) }));
        expect(h.rpcLog.find((c) => c.action === 'intel:delete_feed')?.payload).toEqual({ feedId: FEED });
        expect(h.rpcLog.filter((c) => c.action === 'api:list_keys').length).toBe(before + 1);
    });
});

// An alliance's key is refused a revoke by the server (ALLIANCE_KEY), so its row has no Revoke; it says the key ends with
// the alliance. A key made by hand keeps its Revoke.
describe('Feeds and keys: an alliance key ends with its alliance', () => {
    it('no Revoke on an alliance key, its words instead; a key made by hand keeps Revoke', async () => {
        h.keys = () => [
            { ...keyRow, alliance: { allianceId: 'al-1', partnerName: 'Azure Lantern' } },
            { id: 'k2', label: 'By hand', createdAt: '2026-09-02T00:00:00Z', lastUsedAt: null, alliance: null },
        ];
        await mount();
        const [allianceKey, byHand] = screen.getAllByTestId('key-row');
        expect(within(allianceKey).queryByRole('button', { name: 'Revoke' })).toBeNull();
        expect(within(allianceKey).getByTestId('key-ends')).toHaveTextContent('Ends with the alliance');
        expect(within(byHand).getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
        expect(within(byHand).queryByTestId('key-ends')).toBeNull();
    });
});

// A feed's row says the scheduled pull's last record, so a refusal of a feed added by hand is seen; an outcome not known
// is said so, never drawn as a good pull.
describe('Feeds and keys: each feed says how its last pull ended', () => {
    it('refused, failed, pulled, not known and never, each in words with its tone', async () => {
        const at = '2026-12-05T10:00:00Z';
        h.feeds = () => ({ intelFeeds: [
            { ...feedRow, id: 'a', label: 'A', lastPullAt: at, lastPullOutcome: 'refused' },
            { ...feedRow, id: 'b', label: 'B', lastPullAt: at, lastPullOutcome: 'failed' },
            { ...feedRow, id: 'c', label: 'C', lastPullAt: at, lastPullOutcome: 'ok' },
            { ...feedRow, id: 'd', label: 'D', lastPullAt: at, lastPullOutcome: null },
            { ...feedRow, id: 'e', label: 'E', lastPullAt: null, lastPullOutcome: null },
        ], intelFeedsMeta: { cap: 50, returned: 5, saturated: false, oldestIncludedAt: null } });
        await mount();
        const states = screen.getAllByTestId('feed-state');
        expect(states.map((s) => s.getAttribute('data-tone'))).toEqual(['warn', 'risk', 'ok', 'warn', 'mute']);
        expect(states[0].textContent).toMatch(/^Refused by the partner \S/);
        expect(states[1].textContent).toMatch(/^Failed \S/);
        expect(states[2].textContent).toMatch(/^Pulled \S/);
        expect(states[2].textContent).not.toMatch(/not known/);
        expect(states[3].textContent).toMatch(/^Pulled \S.*, result unknown$/);
        expect(states[4].textContent).toBe('Never pulled');
    });
});
