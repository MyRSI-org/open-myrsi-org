import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';
import { detectBrowserTimezone } from '../lib/time';
import { expectPageScrolls } from './helpers/pageScroll';

// =============================================================================
// Settings, the account re-cut. Pinned: the six cards (a Client also gets Discord roles, keyed on
// the Client ROLE ID, never the derived tier); "Your details" saves per card and sends ONLY the
// keys that moved (the name through `user:update_display_name`, the moved preference keys through
// `user:update_preferences`); Alerts says On / Off for this device (never Online / Offline) and
// says which step stopped a registration; emergency messages are claimed only for the members the
// server's receive gate lets read them; Sign out everywhere is the session's logout (every device);
// Delete opens the typed confirm; the confirm waits for the exact word and says what deleting does
// in the reader's words (member vs Client). Fold 3: the delete is never refused; a non-Client
// holding admin:config:roles is asked `user:check_delete_self` once per opening, the button waits
// for the answer (at most 8 s, then "couldn't check"), and 'last' / 'unknown' warn ABOVE the typed
// field with a link to the server settings. Nobody else is ever asked.
// =============================================================================

type Viewer = {
    id: number; name: string; avatarUrl: string; role: string; roleId: number; rsiHandle: string;
    displayName?: string | null; discordName?: string; timezone?: string | null; dateFormat?: string | null; permissions: string[];
};

const CLIENT_ROLE_ID = 9;

const h = vi.hoisted(() => ({
    currentUser: null as Viewer | null,
    isPushActive: false,
    updateDisplayName: vi.fn<(v: string | null) => Promise<void>>(),
    updateUserPreferences: vi.fn<(p: Record<string, unknown>) => Promise<void>>(),
    syncCurrentUserRoles: vi.fn<() => Promise<unknown>>(),
    deleteCurrentUser: vi.fn<() => Promise<void>>(),
    logout: vi.fn(),
    subscribeToPush: vi.fn<() => Promise<void>>(),
    checkPushSubscription: vi.fn<() => Promise<boolean>>(),
    rpcAction: vi.fn<(action: string, payload: unknown) => Promise<unknown>>(),
    addToast: vi.fn(),
    openDeleteAccountModal: vi.fn(),
    checkDeleteSelf: vi.fn<() => Promise<unknown>>(),
    readSettings: vi.fn<(subset: string) => Promise<unknown>>(async () => ({
        receivesEmergency: false, quietHours: null, timezone: null,
        kinds: ['work', 'about_me', 'ops_duty', 'org_business', 'trade'].map((category) => ({ category, push: category !== 'org_business' && category !== 'trade', pushIsDefault: true, discord: false, discordIsDefault: true })),
    })),
    /** A session without the check (the shape other suites mount the dialog under). */
    omitCheck: false,
    /** lib/themeGround.ts DASHBOARD_LIGHT_LIVE: true (live, the shipped state: the Theme card) unless a test sets it false (held). */
    dashboardLight: true,
}));
vi.mock('../lib/themeGround', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/themeGround')>();
    return { ...actual, get DASHBOARD_LIGHT_LIVE() { return h.dashboardLight; } };
});

vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({
        currentUser: h.currentUser,
        initiateRsiHandleUpdate: vi.fn(),
        syncCurrentUserRoles: h.syncCurrentUserRoles,
        updateDisplayName: h.updateDisplayName,
        updateUserPreferences: h.updateUserPreferences,
        logout: h.logout,
        deleteCurrentUser: h.deleteCurrentUser,
        checkDeleteSelf: h.omitCheck ? undefined : h.checkDeleteSelf,
    }),
}));
vi.mock('../contexts/PushNotificationContext', () => ({
    usePushNotification: () => ({ isPushActive: h.isPushActive, subscribeToPush: h.subscribeToPush, checkPushSubscription: h.checkPushSubscription }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: { clientRoleId: CLIENT_ROLE_ID } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn() }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openDeleteAccountModal: h.openDeleteAccountModal }) }));
// What reaches me reads its own subset (tests/whatReachesMeCard.test.tsx holds the card); here it answers nothing stored.
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.readSettings } }));

const SettingsTab = (await import('../components/views/personnel/SettingsTab')).default;
const DeleteAccountModalModule = await import('../components/modals/DeleteAccountModal');
const DeleteAccountModal = DeleteAccountModalModule.default;
const { ALERTS_SNOOZE_KEY, alertsPromptSnoozed } = await import('../lib/alertsPrompt');

const member = (extra: Partial<Viewer> = {}): Viewer => ({
    id: 7, name: 'Mira Vaunt', avatarUrl: '', role: 'Member', roleId: 3, rsiHandle: 'MiraVaunt', discordName: 'mira.v',
    displayName: null, timezone: 'Europe/London', dateFormat: null, permissions: ['user:view:roster'], ...extra,
});
const client = (extra: Partial<Viewer> = {}): Viewer => member({ role: 'Client', roleId: CLIENT_ROLE_ID, permissions: [], ...extra });

const card = (name: string) => screen.getByRole('region', { name });

/** A refusal the way apiService.rpc throws it: message + the JSON body + the RenderableDenial code. */
const refused = (message: string, extra: Record<string, unknown> = {}) =>
    Object.assign(new Error(`${message} (ref: req-1)`), { body: { message, ...extra }, ...extra });

// jsdom has no push machinery; each test that needs it installs and removes its own.
const pushGlobals = { sw: false, pm: false, notification: false };
function installPush(permission: NotificationPermission) {
    Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
    pushGlobals.sw = true;
    Object.defineProperty(window, 'PushManager', { value: function PushManager() {}, configurable: true });
    pushGlobals.pm = true;
    Object.defineProperty(window, 'Notification', { value: { permission }, configurable: true, writable: true });
    pushGlobals.notification = true;
}
function removePush() {
    if (pushGlobals.sw) delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    if (pushGlobals.pm) delete (window as unknown as Record<string, unknown>).PushManager;
    if (pushGlobals.notification) delete (window as unknown as Record<string, unknown>).Notification;
    pushGlobals.sw = pushGlobals.pm = pushGlobals.notification = false;
}

beforeEach(() => {
    h.currentUser = member();
    h.isPushActive = false;
    for (const fn of [h.updateDisplayName, h.updateUserPreferences, h.syncCurrentUserRoles, h.deleteCurrentUser, h.subscribeToPush,
        h.checkPushSubscription, h.rpcAction, h.addToast, h.logout, h.openDeleteAccountModal]) fn.mockReset();
    h.checkDeleteSelf.mockReset();
    h.omitCheck = false;
    h.dashboardLight = true;
    h.updateDisplayName.mockResolvedValue();
    // As the server writes it (tests/userPreferencesKeys.test.ts): the keys sent, and no other.
    h.updateUserPreferences.mockImplementation(async (sent) => { h.currentUser = h.currentUser && { ...h.currentUser, ...sent } as Viewer; });
    h.deleteCurrentUser.mockResolvedValue();
    h.rpcAction.mockImplementation(async (action: string) => (action === 'user:list_push_devices' ? { devices: [] } : { success: true }));
    h.checkDeleteSelf.mockResolvedValue({ rolesAdmin: 'not_last' });
});
afterEach(() => {
    cleanup();
    removePush();
    vi.useRealTimers();
});

describe('the page', () => {
    it("standalone: the Settings page with its nine cards, in order (What reaches me after Alerts; Theme then Motion beside them: the two per-browser display choices together)", () => {
        render(<SettingsTab standalone />);
        expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
        const names = screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby') && within(r).getByRole('heading', { level: 2 }).textContent);
        expect(names).toEqual(['Your details', 'RSI handle', "Things I've reported", 'Alerts', 'What reaches me', 'Theme', 'Motion', 'Sessions', 'Delete your account']);
    });

    it('were the switch false (held), there is no Theme card: the dashboard would be dark for everyone', () => {
        h.dashboardLight = false;
        render(<SettingsTab standalone />);
        const names = screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby') && within(r).getByRole('heading', { level: 2 }).textContent);
        expect(names).toEqual(['Your details', 'RSI handle', "Things I've reported", 'Alerts', 'What reaches me', 'Motion', 'Sessions', 'Delete your account']);
    });

    it('standalone: the kit header, flush across the page, over the one full-width scroll', () => {
        const { container } = render(<SettingsTab standalone />);
        const bar = document.querySelector('[data-module-header]') as HTMLElement;
        expect(within(bar).getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
        expect(bar.querySelector('[data-module-glyph] .fa-gear')).not.toBeNull();
        expect(bar.parentElement).toHaveAttribute('data-settings-tab', 'standalone');
        const scroll = expectPageScrolls(container, card('Motion'));
        // Settings is a reading page, one column at the kit PageBody's reading width on the house gutter.
        const body = scroll.firstElementChild as HTMLElement;
        expect(body).toHaveAttribute('data-page-body', 'read');
        expect(body).toHaveClass('mx-auto', 'max-w-[820px]', 'px-4', 'md:px-8');
        expect(body.querySelector('.grid')?.className).not.toMatch(/(?:^|\s)(?:[a-z0-9]+:)?grid-cols-[2-9]/);
    });

    it('as a tab of the me surface it draws no page title of its own', () => {
        render(<SettingsTab />);
        expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
        expect(document.querySelector('[data-module-header]')).toBeNull();
        expect(card('Your details')).toBeInTheDocument();
    });

    it("as My record's tab it keeps two columns from xl: the record is not at the reading width (only the Settings page is one column)", () => {
        const { container } = render(<SettingsTab />);
        const grid = container.querySelector('[data-settings-tab="tab"] > .grid') as HTMLElement;
        expect(grid).toHaveClass('grid-cols-1', 'xl:grid-cols-2');
        expect(grid).toHaveAttribute('data-settings-columns', '2');
    });

    it('a Client (by the Client ROLE ID) also gets Discord roles; a member does not, even one whose derived tier says Client', () => {
        render(<SettingsTab standalone />);
        expect(screen.queryByRole('region', { name: 'Discord roles' })).toBeNull();
        cleanup();
        // A permission-light custom role whose derived tier falls back to "Client" is still a member.
        h.currentUser = member({ role: 'Client', roleId: 4 });
        render(<SettingsTab standalone />);
        expect(screen.queryByRole('region', { name: 'Discord roles' })).toBeNull();
        cleanup();
        h.currentUser = client();
        render(<SettingsTab standalone />);
        expect(card('Discord roles')).toBeInTheDocument();
        // A Client's reports are on their My account (ClientAccountView), never a second copy here.
        expect(screen.queryByRole('region', { name: "Things I've reported" })).toBeNull();
        // A Client chooses what reaches them too (a member's own record).
        expect(card('What reaches me')).toBeInTheDocument();
    });

    it('nothing renders without a session', () => {
        h.currentUser = null;
        render(<SettingsTab standalone />);
        expect(screen.queryByRole('region')).toBeNull();
    });
});

// The line beside each field is the answer.
describe('Your details: each field saves itself, and only its own key', () => {
    it('there is no Save, and a name only focused and left sends nothing', async () => {
        render(<SettingsTab />);
        expect(within(card('Your details')).queryByRole('button', { name: 'Save' })).toBeNull();
        const input = screen.getByLabelText('Display name');
        fireEvent.focus(input);
        await act(async () => { fireEvent.blur(input); });
        expect(h.updateDisplayName).not.toHaveBeenCalled();
        expect(h.updateUserPreferences).not.toHaveBeenCalled();
    });

    it('the display name alone: one write after the pause, trimmed, and the line says saved (no toast)', async () => {
        vi.useFakeTimers();
        render(<SettingsTab />);
        const input = screen.getByLabelText('Display name');
        fireEvent.change(input, { target: { value: '  Mag' } });
        fireEvent.change(input, { target: { value: '  Magpie ' } });
        await act(async () => { await vi.advanceTimersByTimeAsync(700); });
        expect(h.updateDisplayName).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(200); });
        expect(h.updateDisplayName).toHaveBeenCalledTimes(1);
        expect(h.updateDisplayName).toHaveBeenCalledWith('Magpie');
        expect(h.updateUserPreferences).not.toHaveBeenCalled();
        expect(card('Your details')).toHaveTextContent('Saved just now');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('leaving the field sends what waits', async () => {
        render(<SettingsTab />);
        const input = screen.getByLabelText('Display name');
        fireEvent.change(input, { target: { value: 'Magpie' } });
        await act(async () => { fireEvent.blur(input); });
        expect(h.updateDisplayName).toHaveBeenCalledWith('Magpie');
    });

    it('a blank display name goes back to the Discord name (null)', async () => {
        h.currentUser = member({ displayName: 'Magpie' });
        render(<SettingsTab />);
        const input = screen.getByLabelText('Display name');
        expect(input).toHaveValue('Magpie');
        expect(input).toHaveAttribute('placeholder', 'mira.v');
        fireEvent.change(input, { target: { value: '   ' } });
        await act(async () => { fireEvent.blur(input); });
        expect(h.updateDisplayName).toHaveBeenCalledWith(null);
        expect(h.updateUserPreferences).not.toHaveBeenCalled();
    });

    it('the date format alone: user:update_preferences with exactly { dateFormat }', async () => {
        render(<SettingsTab />);
        await act(async () => { fireEvent.change(screen.getByLabelText('Date format'), { target: { value: 'iso_24h' } }); });
        expect(h.updateUserPreferences).toHaveBeenCalledTimes(1);
        expect(h.updateUserPreferences.mock.calls[0][0]).toStrictEqual({ dateFormat: 'iso_24h' });
        expect(h.updateDisplayName).not.toHaveBeenCalled();
    });

    it('the timezone alone: user:update_preferences with exactly { timezone }', async () => {
        render(<SettingsTab />);
        await act(async () => { fireEvent.change(screen.getByLabelText('App timezone'), { target: { value: 'Asia/Tokyo' } }); });
        expect(h.updateUserPreferences.mock.calls[0][0]).toStrictEqual({ timezone: 'Asia/Tokyo' });
        expect(h.updateDisplayName).not.toHaveBeenCalled();
    });

    it('a zone, then a format: both are kept', async () => {
        h.currentUser = member({ timezone: null });
        const { rerender } = render(<SettingsTab />);
        await act(async () => { fireEvent.change(screen.getByLabelText('App timezone'), { target: { value: 'Asia/Tokyo' } }); });
        rerender(<SettingsTab />);
        await act(async () => { fireEvent.change(screen.getByLabelText('Date format'), { target: { value: 'iso_24h' } }); });
        rerender(<SettingsTab />);
        expect(screen.getByLabelText('App timezone')).toHaveValue('Asia/Tokyo');
        expect(screen.getByLabelText('Date format')).toHaveValue('iso_24h');
        expect(h.currentUser).toMatchObject({ timezone: 'Asia/Tokyo', dateFormat: 'iso_24h' });
    });

    it('a member who never chose a zone follows the browser: the form opens on it and nothing is sent', () => {
        h.currentUser = member({ timezone: null });
        render(<SettingsTab />);
        expect(screen.getByLabelText('App timezone')).toHaveValue(detectBrowserTimezone());
        expect(h.updateUserPreferences).not.toHaveBeenCalled();
    });

    it('a zone chosen while the last one is still being sent stays chosen when the first one lands', async () => {
        let land!: () => void;
        h.updateUserPreferences.mockImplementationOnce(() => new Promise<void>((res) => { land = () => res(); }));
        const { rerender } = render(<SettingsTab />);
        const zone = () => screen.getByLabelText('App timezone');
        await act(async () => { fireEvent.change(zone(), { target: { value: 'Asia/Tokyo' } }); });
        await act(async () => { fireEvent.change(zone(), { target: { value: 'Europe/London' } }); });
        h.currentUser = member({ timezone: 'Asia/Tokyo' });
        rerender(<SettingsTab />);
        expect(zone()).toHaveValue('Europe/London');
        await act(async () => { land(); await Promise.resolve(); });
        expect(h.updateUserPreferences.mock.calls.map((c) => c[0])).toEqual([{ timezone: 'Asia/Tokyo' }, { timezone: 'Europe/London' }]);
        expect(zone()).toHaveValue('Europe/London');
    });

    it('a saved zone outside both lists keeps an option of its own, and a zone Intl refuses cannot take the page down', () => {
        // Intl throws a RangeError on this zone; the format previews fall back to the browser's.
        h.currentUser = member({ timezone: 'Mars/Olympus_Mons' });
        render(<SettingsTab />);
        const select = screen.getByLabelText('App timezone');
        expect(select).toHaveValue('Mars/Olympus_Mons');
        expect(within(select).getByRole('option', { name: 'Mars/Olympus_Mons' })).toBeInTheDocument();
        const options = within(screen.getByLabelText('Date format')).getAllByRole('option');
        expect(options).toHaveLength(4);
        for (const o of options) expect(o.textContent ?? '').toMatch(/\d/);
    });

    it('the date format options read as the format itself', () => {
        render(<SettingsTab />);
        const options = within(screen.getByLabelText('Date format')).getAllByRole('option').map((o) => o.textContent ?? '');
        expect(options).toHaveLength(4);
        // A date, not a preset's name: digits, never "Compact" / "ISO" / "US".
        for (const o of options) {
            expect(o).toMatch(/\d/);
            expect(o).not.toMatch(/Compact|ISO|US|German/);
        }
    });

    it('Enter sends the name at once', async () => {
        render(<SettingsTab />);
        const input = screen.getByLabelText('Display name');
        fireEvent.change(input, { target: { value: 'Magpie' } });
        await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
        expect(h.updateDisplayName).toHaveBeenCalledWith('Magpie');
    });

    it('a refusal keeps what was typed, says the server’s own sentence beside it, and Try again sends it', async () => {
        h.updateDisplayName.mockRejectedValueOnce(refused('Display name must be 32 characters or fewer.'));
        render(<SettingsTab />);
        const input = screen.getByLabelText('Display name');
        fireEvent.change(input, { target: { value: 'Magpie' } });
        await act(async () => { fireEvent.blur(input); });
        expect(within(card('Your details')).getByRole('alert')).toHaveTextContent('Not saved. Display name must be 32 characters or fewer.');
        expect(input).toHaveValue('Magpie');
        await act(async () => { fireEvent.click(within(card('Your details')).getByRole('button', { name: 'Try again' })); });
        expect(h.updateDisplayName).toHaveBeenCalledTimes(2);
        expect(h.updateDisplayName).toHaveBeenLastCalledWith('Magpie');
    });

    it('a zone the server refused stays chosen, unsaved, in its words', async () => {
        h.updateUserPreferences.mockRejectedValueOnce(refused('Invalid timezone.'));
        render(<SettingsTab />);
        await act(async () => { fireEvent.change(screen.getByLabelText('App timezone'), { target: { value: 'Asia/Tokyo' } }); });
        expect(within(card('Your details')).getByRole('alert')).toHaveTextContent('Not saved. Invalid timezone.');
        expect(screen.getByLabelText('App timezone')).toHaveValue('Asia/Tokyo');
    });
});

// The member's other devices under This device, their own only (user:list_push_devices), each with Remove.
describe('Alerts: my other devices', () => {
    const DEVICES = [
        { id: '0b6f5a1e-0000-4000-8000-000000000001', label: 'Chrome on Windows', addedAt: '2026-11-20T10:00:00.000Z', current: true },
        { id: '0b6f5a1e-0000-4000-8000-000000000002', label: 'Firefox on Android', addedAt: '2026-03-12T10:00:00.000Z', current: false },
        { id: '0b6f5a1e-0000-4000-8000-000000000003', label: null, addedAt: '2026-01-05T10:00:00.000Z', current: false },
    ];
    const answering = (list: unknown, remove: () => Promise<unknown> = async () => ({ removed: true })) => {
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'user:list_push_devices') return typeof list === 'function' ? (list as () => unknown)() : list;
            if (action === 'user:remove_push_device') return remove();
            return { success: true };
        });
    };
    const others = () => within(card('Alerts')).queryAllByTestId('alerts-other-device');

    it('lists every other device, never this one, each with its name (or none) and the day it was added', async () => {
        answering({ devices: DEVICES });
        await act(async () => { render(<SettingsTab />); });
        expect(h.rpcAction).toHaveBeenCalledWith('user:list_push_devices', {});
        const rows = others();
        expect(rows).toHaveLength(2);
        expect(rows[0]).toHaveTextContent('Firefox on Android');
        expect(rows[0]).toHaveTextContent(/Added 12 Mar/);
        expect(rows[1]).toHaveTextContent('Another device');
        expect(card('Alerts')).not.toHaveTextContent('Chrome on Windows');
        expect(card('Alerts')).not.toHaveTextContent(/0b6f5a1e/);
    });

    it('Remove takes that device off the account and out of the list', async () => {
        answering({ devices: DEVICES });
        await act(async () => { render(<SettingsTab />); });
        await act(async () => { fireEvent.click(within(others()[0]).getByRole('button', { name: 'Remove Firefox on Android' })); });
        expect(h.rpcAction).toHaveBeenCalledWith('user:remove_push_device', { deviceId: DEVICES[1].id });
        expect(others()).toHaveLength(1);
        expect(h.addToast).toHaveBeenCalledWith('Device removed', null, '', expect.objectContaining({ variant: 'success' }));
    });

    it('a refused removal says so in the server words and reads the list again', async () => {
        answering({ devices: DEVICES }, async () => { throw refused('That device is no longer on your account.'); });
        await act(async () => { render(<SettingsTab />); });
        await act(async () => { fireEvent.click(within(others()[0]).getByRole('button', { name: 'Remove Firefox on Android' })); });
        expect(h.addToast).toHaveBeenCalledWith('Device not removed', null, '', expect.objectContaining({ variant: 'error', description: 'That device is no longer on your account.' }));
        expect(h.rpcAction.mock.calls.filter(([a]) => a === 'user:list_push_devices')).toHaveLength(2);
    });

    it('a list that could not be read says so, never an empty list, and Try again reads it again', async () => {
        let fail = true;
        answering(() => { if (fail) throw new Error('down'); return { devices: DEVICES }; });
        await act(async () => { render(<SettingsTab />); });
        expect(within(card('Alerts')).getByRole('alert')).toHaveTextContent('Your other devices could not be loaded.');
        expect(others()).toHaveLength(0);
        fail = false;
        await act(async () => { fireEvent.click(within(card('Alerts')).getByRole('button', { name: 'Try again' })); });
        expect(within(card('Alerts')).queryByRole('alert')).toBeNull();
        expect(others()).toHaveLength(2);
    });
});

describe('Alerts on this device', () => {
    it('off: says Off and offers Turn on; never Online / Offline', () => {
        render(<SettingsTab />);
        const alerts = card('Alerts');
        expect(within(alerts).getByTestId('alerts-device-state')).toHaveTextContent(/^Off$/);
        expect(within(alerts).getByRole('button', { name: 'Turn on' })).toBeInTheDocument();
        expect(within(alerts).queryByRole('button', { name: 'Send a test' })).toBeNull();
        expect(alerts).not.toHaveTextContent(/Online|Offline/);
    });

    it('on: says On; Send a test calls user:test_push and says it went', async () => {
        h.isPushActive = true;
        render(<SettingsTab />);
        const alerts = card('Alerts');
        expect(within(alerts).getByTestId('alerts-device-state')).toHaveTextContent(/^On$/);
        await act(async () => { fireEvent.click(within(alerts).getByRole('button', { name: 'Send a test' })); });
        expect(h.rpcAction).toHaveBeenCalledWith('user:test_push', {});
        expect(h.addToast).toHaveBeenCalledWith('Test sent', null, '', expect.objectContaining({ variant: 'success' }));
    });

    it('a browser with no push machinery: says so and never tries to subscribe', async () => {
        render(<SettingsTab />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on' })); });
        expect(within(card('Alerts')).getByRole('alert')).toHaveTextContent('This browser can’t receive alerts.');
        expect(h.subscribeToPush).not.toHaveBeenCalled();
    });

    it('notifications blocked in the browser: says where, never subscribes', async () => {
        installPush('denied');
        render(<SettingsTab />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on' })); });
        expect(within(card('Alerts')).getByRole('alert')).toHaveTextContent('Alerts are blocked in this browser’s settings.');
        expect(h.subscribeToPush).not.toHaveBeenCalled();
    });

    it('turning on subscribes, then checks the subscription landed', async () => {
        installPush('default');
        h.subscribeToPush.mockResolvedValue();
        h.checkPushSubscription.mockResolvedValue(true);
        render(<SettingsTab />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on' })); });
        expect(h.subscribeToPush).toHaveBeenCalledTimes(1);
        expect(h.checkPushSubscription).toHaveBeenCalledTimes(1);
        expect(h.addToast).toHaveBeenCalledWith('Alerts are on for this device', null, '', expect.objectContaining({ variant: 'success' }));
        expect(within(card('Alerts')).queryByRole('alert')).toBeNull();
    });

    it('once on, focus follows from Turn on to Send a test (it never falls to the page)', async () => {
        installPush('default');
        h.subscribeToPush.mockImplementation(async () => { h.isPushActive = true; });
        h.checkPushSubscription.mockResolvedValue(true);
        render(<SettingsTab />);
        const turnOn = screen.getByRole('button', { name: 'Turn on' });
        turnOn.focus();
        await act(async () => { fireEvent.click(turnOn); });
        expect(within(card('Alerts')).getByTestId('alerts-device-state')).toHaveTextContent(/^On$/);
        expect(document.activeElement).toBe(within(card('Alerts')).getByRole('button', { name: 'Send a test' }));
    });

    it('subscribed here with no row on the server (signed out everywhere by a manager): Off, and Turn on sets it up again', async () => {
        installPush('granted');
        Object.defineProperty(navigator, 'serviceWorker', {
            value: { getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ endpoint: 'https://push.example/x' }) } }) }, configurable: true,
        });
        h.isPushActive = true;
        let rows: unknown[] = [];
        h.rpcAction.mockImplementation(async (action: string) => (action === 'user:list_push_devices' ? { devices: rows } : { success: true }));
        h.subscribeToPush.mockImplementation(async () => { rows = [{ id: '0b6f5a1e-0000-4000-8000-000000000001', label: null, addedAt: '2026-11-20T10:00:00.000Z', current: true }]; });
        h.checkPushSubscription.mockResolvedValue(true);
        await act(async () => { render(<SettingsTab />); });
        expect(within(card('Alerts')).getByTestId('alerts-device-state')).toHaveTextContent(/^Off$/);
        await act(async () => { fireEvent.click(within(card('Alerts')).getByRole('button', { name: 'Turn on' })); });
        expect(h.subscribeToPush).toHaveBeenCalledTimes(1);
        expect(within(card('Alerts')).getByTestId('alerts-device-state')).toHaveTextContent(/^On$/);
        expect(document.activeElement).toBe(within(card('Alerts')).getByRole('button', { name: 'Send a test' }));
    });

    describe('Turn off (16.0.7)', () => {
        const THIS = { id: '0b6f5a1e-0000-4000-8000-000000000001', label: 'Chrome on Windows', addedAt: '2026-11-20T10:00:00.000Z', current: true };
        /** This browser subscribed; its unsubscribe answers only when released, as a push manager takes its time. */
        const subscribed = (unsubscribe: () => Promise<boolean>) => {
            installPush('granted');
            Object.defineProperty(navigator, 'serviceWorker', {
                value: { getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ endpoint: 'https://push.example/x', unsubscribe }) } }) }, configurable: true,
            });
            h.isPushActive = true;
        };
        const press = async () => { await act(async () => { fireEvent.click(within(card('Alerts')).getByRole('button', { name: 'Turn off' })); }); };
        afterEach(() => { localStorage.removeItem(ALERTS_SNOOZE_KEY); });

        it('waits for the browser to unsubscribe, then removes this device, puts the strip away and gives focus to Turn on', async () => {
            const order: string[] = [];
            let release: (v: boolean) => void = () => undefined;
            subscribed(() => new Promise<boolean>((resolve) => { release = (v) => { order.push('unsubscribed'); resolve(v); }; }));
            h.rpcAction.mockImplementation(async (action: string) => {
                order.push(action);
                return action === 'user:list_push_devices' ? { devices: [THIS] } : { removed: true };
            });
            h.checkPushSubscription.mockImplementation(async () => { order.push('checked'); h.isPushActive = false; return false; });
            await act(async () => { render(<SettingsTab />); });
            order.length = 0;
            await press();
            expect(order).toEqual([]);
            await act(async () => { release(true); });
            expect(order).toEqual(['unsubscribed', 'user:remove_push_device', 'checked', 'user:list_push_devices']);
            expect(h.rpcAction).toHaveBeenCalledWith('user:remove_push_device', { deviceId: THIS.id });
            expect(h.addToast).toHaveBeenCalledWith('Alerts are off for this device', null, '', expect.objectContaining({ variant: 'success' }));
            expect(alertsPromptSnoozed(Date.now())).toBe(true);
            expect(within(card('Alerts')).getByTestId('alerts-device-state')).toHaveTextContent(/^Off$/);
            expect(document.activeElement).toBe(within(card('Alerts')).getByRole('button', { name: 'Turn on' }));
        });

        it('with no device list to name the row it still turns off', async () => {
            const unsubscribe = vi.fn(async () => true);
            subscribed(unsubscribe);
            h.rpcAction.mockRejectedValue(new Error('down'));
            h.checkPushSubscription.mockImplementation(async () => { h.isPushActive = false; return false; });
            await act(async () => { render(<SettingsTab />); });
            await press();
            expect(unsubscribe).toHaveBeenCalledTimes(1);
            expect(h.rpcAction.mock.calls.some(([a]) => a === 'user:remove_push_device')).toBe(false);
            expect(h.addToast).toHaveBeenCalledWith('Alerts are off for this device', null, '', expect.objectContaining({ variant: 'success' }));
        });

        it('a browser that would not unsubscribe says so, the row stays and it still reads On', async () => {
            subscribed(async () => { throw new Error('no'); });
            h.rpcAction.mockImplementation(async (action: string) => (action === 'user:list_push_devices' ? { devices: [THIS] } : { removed: true }));
            await act(async () => { render(<SettingsTab />); });
            await press();
            expect(h.addToast).toHaveBeenCalledWith('Alerts not turned off', null, '', expect.objectContaining({ variant: 'error' }));
            expect(h.rpcAction.mock.calls.some(([a]) => a === 'user:remove_push_device')).toBe(false);
            expect(alertsPromptSnoozed(Date.now())).toBe(false);
            expect(within(card('Alerts')).getByTestId('alerts-device-state')).toHaveTextContent(/^On$/);
        });
    });

    it('a subscription that did not land is a failure, said in words', async () => {
        installPush('default');
        h.subscribeToPush.mockResolvedValue();
        h.checkPushSubscription.mockResolvedValue(false);
        render(<SettingsTab />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on' })); });
        expect(within(card('Alerts')).getByRole('alert')).toHaveTextContent('This device couldn’t be set up. Try again.');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('emergency messages are claimed only for a member the receive gate lets read them', () => {
        h.currentUser = member({ permissions: [] });
        render(<SettingsTab />);
        expect(within(card('Alerts')).queryByTestId('alerts-emergency')).toBeNull();
        cleanup();
        h.currentUser = member({ permissions: ['user:receive:eam'] });
        render(<SettingsTab />);
        expect(within(card('Alerts')).getByTestId('alerts-emergency')).toHaveTextContent('You receive these because of a permission you hold.');
        // The tone ignores the app's volume, and the card says so.
        expect(within(card('Alerts')).getByTestId('alerts-emergency')).toHaveTextContent('They ring at full volume and can’t be muted.');
        cleanup();
        h.currentUser = member({ permissions: ['hr:view'] });
        render(<SettingsTab />);
        expect(within(card('Alerts')).getByTestId('alerts-emergency')).toBeInTheDocument();
    });

    it('a Client is never told they receive emergency messages, whatever their role drifted into', () => {
        // The server leaves the Client role out of every EAM by its id; the card must not claim otherwise.
        h.currentUser = client({ permissions: ['user:receive:eam', 'hr:view'] });
        render(<SettingsTab />);
        expect(within(card('Alerts')).queryByTestId('alerts-emergency')).toBeNull();
        expect(document.body.textContent).not.toMatch(/emergency/i);
    });
});

describe('Sessions and Delete', () => {
    it('Sign out everywhere is the session logout (user:logout stamps every device)', () => {
        render(<SettingsTab />);
        const sessions = card('Sessions');
        expect(sessions).toHaveTextContent('Ends every session on every device, this one included.');
        fireEvent.click(within(sessions).getByRole('button', { name: 'Sign out everywhere' }));
        expect(h.logout).toHaveBeenCalledTimes(1);
    });

    it('Delete my account opens the typed confirm; nobody is refused the button by tier', () => {
        // The old page greyed this for the derived "Admin" tier; the server decides now.
        h.currentUser = member({ role: 'Admin', permissions: ['admin:access', 'admin:config:roles'] });
        render(<SettingsTab />);
        const button = within(card('Delete your account')).getByRole('button', { name: 'Delete my account' });
        expect(button).toBeEnabled();
        fireEvent.click(button);
        expect(h.openDeleteAccountModal).toHaveBeenCalledTimes(1);
    });
});

describe('Discord roles (the Client’s card)', () => {
    it('Pull my roles runs user:sync_roles and then waits out the hour', async () => {
        h.currentUser = client();
        h.syncCurrentUserRoles.mockResolvedValue({ success: true });
        render(<SettingsTab />);
        const roles = card('Discord roles');
        await act(async () => { fireEvent.click(within(roles).getByRole('button', { name: 'Pull my roles' })); });
        expect(h.syncCurrentUserRoles).toHaveBeenCalledTimes(1);
        expect(h.addToast).toHaveBeenCalledWith('Roles pulled', null, '', expect.objectContaining({ variant: 'success' }));
        expect(within(roles).getByRole('button', { name: 'Pull my roles' })).toBeDisabled();
        expect(roles).toHaveTextContent('You can pull again in 60m 0s.');
    });

    it('the server’s cooldown is shown as the time left', async () => {
        h.currentUser = client();
        h.syncCurrentUserRoles.mockResolvedValue('SYNC_COOLDOWN:12');
        render(<SettingsTab />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pull my roles' })); });
        expect(card('Discord roles')).toHaveTextContent('You can pull again in 12m 0s.');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('the member cap and "not in the server" are said, not toasted as success', async () => {
        h.currentUser = client();
        h.syncCurrentUserRoles.mockResolvedValueOnce('SYNC_CAP_EXCEEDED');
        render(<SettingsTab />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pull my roles' })); });
        expect(within(card('Discord roles')).getByRole('status')).toHaveTextContent('The org is at its member limit, so your role didn’t change.');
        expect(h.addToast).not.toHaveBeenCalled();
        cleanup();
        h.syncCurrentUserRoles.mockResolvedValueOnce('User not in Discord server');
        render(<SettingsTab />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Pull my roles' })); });
        expect(within(card('Discord roles')).getByRole('status')).toHaveTextContent('You’re not in the org’s Discord server.');
        expect(within(card('Discord roles')).getByRole('button', { name: 'Pull my roles' })).toBeEnabled();
    });
});

describe('the typed confirm (DeleteAccountModal)', () => {
    const renderModal = (onClose = vi.fn()) => {
        render(<DeleteAccountModal isOpen onClose={onClose} />);
        return { onClose, dialog: screen.getByRole('dialog', { name: 'Delete your account' }) };
    };
    const typeWord = (value: string) => fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value } });
    const deleteButton = () => screen.getByRole('button', { name: 'Delete my account' });

    it('says what deleting does, for a member: the RSI handle goes too', () => {
        renderModal();
        expect(screen.getByTestId('delete-account-words').textContent).toBe(
            'Your name, RSI handle, picture and profile are removed and you leave every roster.'
            + 'The org keeps its records of what you did.'
            + 'If you sign in again, you come back as a client with your records. Your rank, unit, positions and clearance do not come back, and your profile and RSI handle start empty.',
        );
        expect(screen.queryByText(/anonymi[sz]e|reputation|Permanent/i)).toBeNull();
    });

    it('a Client reads their own version: no rank, no roster, no profile', () => {
        h.currentUser = client();
        renderModal();
        const words = screen.getByTestId('delete-account-words').textContent ?? '';
        expect(words).toBe('Your name, RSI handle and picture are removed.The org keeps its records of your requests.If you sign in again, your account comes back with its records. Your RSI handle starts empty.');
    });

    it('the button waits for the exact word', () => {
        renderModal();
        expect(deleteButton()).toBeDisabled();
        typeWord('delete');
        expect(deleteButton()).toBeDisabled();
        typeWord('DELET');
        expect(deleteButton()).toBeDisabled();
        typeWord(' DELETE ');
        expect(deleteButton()).toBeEnabled();
    });

    it('confirmed: deletes once (the session signs out after)', async () => {
        renderModal();
        typeWord('DELETE');
        await act(async () => { fireEvent.click(deleteButton()); });
        expect(h.deleteCurrentUser).toHaveBeenCalledTimes(1);
    });

    it('Enter with the word typed deletes; without it, nothing is sent', async () => {
        renderModal();
        const form = screen.getByLabelText('Type DELETE to confirm').closest('form') as HTMLFormElement;
        await act(async () => { fireEvent.submit(form); });
        expect(h.deleteCurrentUser).not.toHaveBeenCalled();
        typeWord('DELETE');
        await act(async () => { fireEvent.submit(form); });
        expect(h.deleteCurrentUser).toHaveBeenCalledTimes(1);
    });

    it('a failure says the account was not deleted, whatever the server said, and the dialog stays with the word kept', async () => {
        h.deleteCurrentUser.mockRejectedValueOnce(refused('You are the last member who can manage roles.', { code: 'LAST_ROLES_ADMIN', status: 409 }));
        renderModal();
        typeWord('DELETE');
        await act(async () => { fireEvent.click(deleteButton()); });
        const refusal = screen.getByTestId('delete-account-refusal');
        expect(refusal).toHaveTextContent('Your account wasn’t deleted.');
        expect(refusal).not.toHaveTextContent('manage roles');
        expect(screen.getByRole('dialog', { name: 'Delete your account' })).toBeInTheDocument();
        expect(screen.getByLabelText('Type DELETE to confirm')).toHaveValue('DELETE');
    });

    it('any other failure says the account was not deleted', async () => {
        h.deleteCurrentUser.mockRejectedValueOnce(refused('An unexpected error occurred.'));
        renderModal();
        typeWord('DELETE');
        await act(async () => { fireEvent.click(deleteButton()); });
        expect(screen.getByTestId('delete-account-refusal')).toHaveTextContent('Your account wasn’t deleted.');
        expect(screen.getByTestId('delete-account-refusal')).not.toHaveTextContent('manage roles');
    });

    it('Keep my account closes it and deletes nothing', () => {
        const { onClose } = renderModal();
        typeWord('DELETE');
        fireEvent.click(screen.getByRole('button', { name: 'Keep my account' }));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(h.deleteCurrentUser).not.toHaveBeenCalled();
    });

    it('closed, it renders nothing', () => {
        render(<DeleteAccountModal isOpen={false} onClose={vi.fn()} />);
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});

describe('the roles warning: the last person who can manage roles may leave, warned first', () => {
    const rolesHolder = () => member({ permissions: ['user:view:roster', 'admin:config:roles'] });
    const typeWord = (value: string) => fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value } });
    const deleteButton = () => screen.getByRole('button', { name: 'Delete my account' });
    const warning = () => screen.queryByTestId('delete-account-roles-warning');
    /** Let the one check's promise chain settle (real timers). */
    const settle = async () => { await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); }); };
    const never = () => new Promise<unknown>(() => { /* the check that never answers */ });

    beforeEach(() => { h.currentUser = rolesHolder(); });

    it('last: the warning is there BEFORE typing, with no link out, above the field, and the delete still goes through', async () => {
        h.checkDeleteSelf.mockResolvedValue({ rolesAdmin: 'last' });
        render(<DeleteAccountModal isOpen onClose={vi.fn()} />);
        await settle();
        const banner = warning();
        expect(banner).not.toBeNull();
        expect(banner).toHaveTextContent('You’re the last person with the Admin role.');
        expect(banner).toHaveTextContent('After you leave, nobody can give anyone that access from inside the app. Give it to someone else first.');
        expect(within(banner as HTMLElement).queryByRole('link')).toBeNull();
        // Above the typed field, and nothing typed yet.
        const field = screen.getByLabelText('Type DELETE to confirm');
        expect(field).toHaveValue('');
        expect((banner as HTMLElement).compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(h.checkDeleteSelf).toHaveBeenCalledTimes(1);
        typeWord('DELETE');
        expect(deleteButton()).toBeEnabled();
        await act(async () => { fireEvent.click(deleteButton()); });
        expect(h.deleteCurrentUser).toHaveBeenCalledTimes(1);
    });

    it('unknown: the hedged words, and the button is usable', async () => {
        h.checkDeleteSelf.mockResolvedValue({ rolesAdmin: 'unknown' });
        render(<DeleteAccountModal isOpen onClose={vi.fn()} />);
        await settle();
        expect(warning()).toHaveTextContent('We couldn’t check whether anyone else can manage roles.');
        expect(warning()).toHaveTextContent('If nobody can after you leave, it cannot be put right from inside the app. Make sure someone else has that access first.');
        typeWord('DELETE');
        expect(deleteButton()).toBeEnabled();
    });

    it.each([
        ['a rejected check', () => h.checkDeleteSelf.mockRejectedValue(new Error('Could not reach the server.'))],
        ['a malformed answer', () => h.checkDeleteSelf.mockResolvedValue({ rolesAdmin: 'nobody' })],
        ['an empty answer', () => h.checkDeleteSelf.mockResolvedValue(undefined)],
        ['a check that throws before it returns', () => h.checkDeleteSelf.mockImplementation(() => { throw new Error('boom'); })],
        ['a session without the check', () => { h.omitCheck = true; }],
    ])('%s reads as unknown: hedged words, never a silent not_last, and the button is usable', async (_label, arrange) => {
        arrange();
        render(<DeleteAccountModal isOpen onClose={vi.fn()} />);
        await settle();
        expect(warning()).toHaveTextContent('We couldn’t check whether anyone else can manage roles.');
        typeWord('DELETE');
        expect(deleteButton()).toBeEnabled();
    });

    it('not_last: no warning', async () => {
        h.checkDeleteSelf.mockResolvedValue({ rolesAdmin: 'not_last' });
        render(<DeleteAccountModal isOpen onClose={vi.fn()} />);
        await settle();
        typeWord('DELETE');
        expect(deleteButton()).toBeEnabled();
        expect(warning()).toBeNull();
        expect(h.checkDeleteSelf).toHaveBeenCalledTimes(1);
    });

    it('while the check is in flight the button waits, even with the word typed; the answer releases it', async () => {
        let answer: (v: unknown) => void = () => undefined;
        h.checkDeleteSelf.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
        render(<DeleteAccountModal isOpen onClose={vi.fn()} />);
        await settle();
        typeWord('DELETE');
        expect(deleteButton()).toBeDisabled();
        await act(async () => { fireEvent.submit(screen.getByLabelText('Type DELETE to confirm').closest('form') as HTMLFormElement); });
        expect(h.deleteCurrentUser).not.toHaveBeenCalled();
        await act(async () => { answer({ rolesAdmin: 'last' }); });
        await settle();
        expect(warning()).toHaveTextContent('You’re the last person with the Admin role.');
        expect(deleteButton()).toBeEnabled();
    });

    it('a check that never answers is treated as unknown after 8 s, never as a refusal', async () => {
        vi.useFakeTimers();
        h.checkDeleteSelf.mockImplementation(never);
        render(<DeleteAccountModal isOpen onClose={vi.fn()} />);
        typeWord('DELETE');
        await act(async () => { await vi.advanceTimersByTimeAsync(DeleteAccountModalModule.ROLES_CHECK_WAIT_MS - 1); });
        expect(deleteButton()).toBeDisabled();
        expect(warning()).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(warning()).toHaveTextContent('We couldn’t check whether anyone else can manage roles.');
        expect(deleteButton()).toBeEnabled();
        expect(DeleteAccountModalModule.ROLES_CHECK_WAIT_MS).toBe(8_000);
    });

    it('closing mid-check clears the wait: no timer is left behind and a late answer lands nowhere', async () => {
        vi.useFakeTimers();
        let answer: (v: unknown) => void = () => undefined;
        h.checkDeleteSelf.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
        const onClose = vi.fn();
        const { rerender, unmount } = render(<DeleteAccountModal isOpen onClose={onClose} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        fireEvent.click(screen.getByRole('button', { name: 'Keep my account' }));
        expect(onClose).toHaveBeenCalledTimes(1);
        rerender(<DeleteAccountModal isOpen={false} onClose={onClose} />);
        expect(vi.getTimerCount()).toBe(0);
        await act(async () => { answer({ rolesAdmin: 'last' }); await vi.advanceTimersByTimeAsync(10); });
        expect(screen.queryByRole('dialog')).toBeNull();
        // Reopened with a check still in flight: the first opening's late answer is not shown and
        // does not release the button.
        h.checkDeleteSelf.mockImplementation(never);
        rerender(<DeleteAccountModal isOpen onClose={onClose} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(warning()).toBeNull();
        typeWord('DELETE');
        expect(deleteButton()).toBeDisabled();
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('unmounting mid-check clears the wait', async () => {
        vi.useFakeTimers();
        h.checkDeleteSelf.mockImplementation(never);
        const { unmount } = render(<DeleteAccountModal isOpen onClose={vi.fn()} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('closing and reopening asks again, and the button waits again', async () => {
        h.checkDeleteSelf.mockResolvedValueOnce({ rolesAdmin: 'last' });
        const onClose = vi.fn();
        const { rerender } = render(<DeleteAccountModal isOpen onClose={onClose} />);
        await settle();
        expect(warning()).not.toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Keep my account' }));
        rerender(<DeleteAccountModal isOpen={false} onClose={onClose} />);
        h.checkDeleteSelf.mockImplementationOnce(never);
        rerender(<DeleteAccountModal isOpen onClose={onClose} />);
        await settle();
        expect(h.checkDeleteSelf).toHaveBeenCalledTimes(2);
        // The first opening's answer does not carry over: nothing is shown and the button waits.
        expect(warning()).toBeNull();
        typeWord('DELETE');
        expect(deleteButton()).toBeDisabled();
    });

    it('a member who cannot manage roles is never asked and never waits', async () => {
        h.currentUser = member();
        render(<DeleteAccountModal isOpen onClose={vi.fn()} />);
        await settle();
        expect(h.checkDeleteSelf).not.toHaveBeenCalled();
        expect(warning()).toBeNull();
        typeWord('DELETE');
        expect(deleteButton()).toBeEnabled();
    });

    it('a Client is never asked, whatever their role holds (the Client ROLE ID decides)', async () => {
        h.currentUser = client({ permissions: ['admin:config:roles'] });
        render(<DeleteAccountModal isOpen onClose={vi.fn()} />);
        await settle();
        expect(h.checkDeleteSelf).not.toHaveBeenCalled();
        expect(warning()).toBeNull();
        typeWord('DELETE');
        expect(deleteButton()).toBeEnabled();
    });

    it('a closed dialog asks nothing', async () => {
        render(<DeleteAccountModal isOpen={false} onClose={vi.fn()} />);
        await settle();
        expect(h.checkDeleteSelf).not.toHaveBeenCalled();
    });
});
