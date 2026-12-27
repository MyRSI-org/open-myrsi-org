import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react';
import type { BanNotice, User } from '../types';

// =============================================================================
// The typed-phrase confirm, SHARED: one kit part for every destructive act confirmed by typing a phrase. The part: a wrong
// phrase does nothing, the right one acts once. Its adopters, each on its own words and gate: deleting your account (the
// account page AND the wall, one dialog), the portal's account delete, the era start, retiring a hull, and the console's
// ban.
// =============================================================================

const h = vi.hoisted(() => ({
    currentUser: null as unknown,
    deleteCurrentUser: vi.fn<() => Promise<void>>(),
    checkDeleteSelf: vi.fn(async () => ({ rolesAdmin: 'not_last' })),
    rpcAction: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    logout: vi.fn(),
    perms: new Set<string>(),
    allUsers: [] as unknown[],
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({ currentUser: h.currentUser, deleteCurrentUser: h.deleteCurrentUser, checkDeleteSelf: h.checkDeleteSelf, logout: h.logout }),
}));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 9 }, rpcAction: h.rpcAction }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Officer', roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: h.allUsers }) }));

const { useTypedPhrase, phraseMatches, TypedPhraseField } = await import('../components/shared/ui');
const DeleteAccountModal = (await import('../components/modals/DeleteAccountModal')).default;
const BanWall = (await import('../components/public/BanWall')).default;
const { EraConfirm } = await import('../components/shared/ui/surface/Era');
const { RetireDialog } = await import('../components/views/fleet/hull/HullDialogs');
const BanPanel = (await import('../components/views/admin/console/people/BanPanel')).default;

/** A promise the test settles: the act is "running" until then. */
function gate<T = void>() {
    let open: (v: T) => void = () => undefined;
    const p = new Promise<T>((res) => { open = res; });
    return { p, open };
}

beforeEach(() => {
    h.currentUser = { id: 3, name: 'Kova Sen', roleId: 2, permissions: [] } as unknown as User;
    h.deleteCurrentUser.mockReset();
    h.rpcAction.mockReset();
    h.logout.mockReset();
    h.perms = new Set();
    h.allUsers = [];
});
afterEach(cleanup);

describe('the kit part', () => {
    function Harness({ fn, phrase = 'DELETE', match }: { fn: () => Promise<void>; phrase?: string; match?: 'exact' | 'trim' | 'caseless' }) {
        const typed = useTypedPhrase(phrase, { match });
        return (
            <div>
                <TypedPhraseField state={typed} />
                <button type="button" disabled={!typed.armed} onClick={() => { void typed.act(fn); }}>Act</button>
                <button type="button" onClick={() => { void typed.act(fn); }}>Force</button>
            </div>
        );
    }

    it('a wrong phrase does nothing (even pressed past the disabled button); the right one acts ONCE while it runs, then again', async () => {
        const g = gate();
        const fn = vi.fn(() => g.p);
        render(<Harness fn={fn} />);
        const field = screen.getByLabelText('Type DELETE to confirm');
        fireEvent.change(field, { target: { value: 'DELET' } });
        expect(screen.getByRole('button', { name: 'Act' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Force' }));
        expect(fn).not.toHaveBeenCalled();
        fireEvent.change(field, { target: { value: 'DELETE' } });
        expect(screen.getByRole('button', { name: 'Act' })).toBeEnabled();
        fireEvent.click(screen.getByRole('button', { name: 'Act' }));
        fireEvent.click(screen.getByRole('button', { name: 'Act' }));
        fireEvent.click(screen.getByRole('button', { name: 'Force' }));
        expect(fn).toHaveBeenCalledTimes(1);
        // The field waits while it runs.
        await waitFor(() => expect(screen.getByLabelText('Type DELETE to confirm')).toBeDisabled());
        await act(async () => { g.open(); });
        await waitFor(() => expect(screen.getByLabelText('Type DELETE to confirm')).toBeEnabled());
        fireEvent.click(screen.getByRole('button', { name: 'Act' }));
        expect(fn).toHaveBeenCalledTimes(2);
    });

    it('each site keeps its own rule; an empty phrase never arms anything', () => {
        expect(phraseMatches('SUSPEND', 'SUSPEND', 'exact')).toBe(true);
        expect(phraseMatches(' SUSPEND', 'SUSPEND', 'exact')).toBe(false);
        expect(phraseMatches('  DELETE ', 'DELETE', 'trim')).toBe(true);
        expect(phraseMatches('delete', 'DELETE', 'trim')).toBe(false);
        expect(phraseMatches(' own   02 ', 'OWN 02', 'caseless')).toBe(true);
        expect(phraseMatches('own 03', 'OWN 02', 'caseless')).toBe(false);
        for (const m of ['exact', 'trim', 'caseless'] as const) expect(phraseMatches('', '', m)).toBe(false);
        expect(phraseMatches(' ', ' ', 'exact')).toBe(false);
    });

    it('the phrase is drawn as it must be typed, never in the label\'s capitals', () => {
        render(<Harness fn={async () => undefined} phrase="lyra-rescue" match="exact" />);
        const shown = screen.getByText('lyra-rescue');
        expect(shown.className).toContain('normal-case');
    });
});

describe('deleting your account: one dialog from the account page and from the wall', () => {
    const typeDelete = (value: string) => fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value } });

    it('the account page: a wrong word does nothing, DELETE deletes once', async () => {
        const g = gate();
        h.deleteCurrentUser.mockImplementation(() => g.p);
        render(<DeleteAccountModal isOpen onClose={() => undefined} />);
        const del = screen.getByRole('button', { name: 'Delete my account' });
        typeDelete('DELET');
        expect(del).toBeDisabled();
        fireEvent.submit(del.closest('form') as HTMLFormElement);
        expect(h.deleteCurrentUser).not.toHaveBeenCalled();
        typeDelete('DELETE');
        fireEvent.click(del);
        fireEvent.submit(del.closest('form') as HTMLFormElement);
        await waitFor(() => expect(h.deleteCurrentUser).toHaveBeenCalledTimes(1));
        expect(screen.getByTestId('delete-account-words').textContent).not.toMatch(/ban/i);
        await act(async () => { g.open(); });
    });

    it('the wall opens the same dialog, with the one fact it adds (the ban stays), and it deletes once', async () => {
        h.currentUser = null;
        h.deleteCurrentUser.mockResolvedValue(undefined);
        const notice: BanNotice = {
            banId: 7, reason: 'A reason.', expiresAt: null, bannedAt: '2026-09-11T21:14:00.000Z', decidedBy: null,
            appealStatus: null, canAppeal: true, appealedAt: null, appealDecidedAt: null, declineReason: null,
        };
        render(<BanWall notice={notice} orgName="Jim's Rescue" timeZone="UTC" />);
        fireEvent.click(screen.getByRole('button', { name: /Delete my account/ }));
        expect(screen.getByTestId('delete-account-words')).toHaveTextContent("Your ban from Jim's Rescue stays on your Discord account.");
        const del = screen.getByRole('button', { name: 'Delete my account' });
        typeDelete('delete');
        expect(del).toBeDisabled();
        typeDelete('DELETE');
        fireEvent.click(del);
        await waitFor(() => expect(h.deleteCurrentUser).toHaveBeenCalledTimes(1));
    });
});

describe('the other adopters, each on its own words and rule', () => {

    it('starting an era: the phrase, the space and the case ignored; the name too; it starts once per press', () => {
        const onStart = vi.fn();
        render(<EraConfirm next={4} phrase="START ERA 4" rows={[]} onStart={onStart} />);
        fireEvent.change(screen.getByLabelText('Era name'), { target: { value: 'Alpha 4.3' } });
        const start = screen.getByRole('button', { name: 'Start era 4' });
        fireEvent.change(screen.getByLabelText('Type START ERA 4'), { target: { value: 'start era 3' } });
        expect(start).toBeDisabled();
        fireEvent.submit(start.closest('form') as HTMLFormElement);
        expect(onStart).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Type START ERA 4'), { target: { value: ' start era 4 ' } });
        fireEvent.click(start);
        expect(onStart).toHaveBeenCalledTimes(1);
        expect(onStart).toHaveBeenCalledWith('Alpha 4.3', 'START ERA 4');
    });

    it('retiring a hull: its name, on the server\'s rule (case and space ignored), once', async () => {
        const g = gate<boolean>();
        const run = vi.fn(() => g.p);
        const hull = { id: 9002, name: 'OWN 02', ship: { name: 'Cutlass Black' }, mine: true } as never;
        render(<RetireDialog hull={hull} standing={0} busy={false} onClose={() => undefined} run={run} />);
        fireEvent.click(screen.getByText('Sold'));
        const field = screen.getByTestId('retire-confirm');
        fireEvent.change(field, { target: { value: 'OWN 03' } });
        fireEvent.submit(field.closest('form') as HTMLFormElement);
        expect(run).not.toHaveBeenCalled();
        fireEvent.change(field, { target: { value: 'own  02' } });
        fireEvent.submit(field.closest('form') as HTMLFormElement);
        fireEvent.submit(field.closest('form') as HTMLFormElement);
        expect(run).toHaveBeenCalledTimes(1);
        expect(run).toHaveBeenCalledWith('fleet:retire_hull', { userShipId: 9002, reason: 'sold', confirmName: 'own  02' }, 'Retired.');
        await act(async () => { g.open(false); });
    });

    it('the console\'s ban: the handle, case ignored; a wrong handle bans nobody; the right one bans once', async () => {
        const g = gate();
        h.rpcAction.mockImplementation(() => g.p);
        const onDone = vi.fn();
        render(<BanPanel target={{ id: 42, name: 'Tam Brook', rsiHandle: 'TamB' }} onDone={onDone} onCancel={() => undefined} />);
        fireEvent.change(screen.getByLabelText(/Reason · shown to Tam/), { target: { value: 'Abandoned a rescue mid-flight.' } });
        const field = screen.getByLabelText('Type the handle to confirm');
        const ban = screen.getByRole('button', { name: /^Ban Tam Brook/ });
        fireEvent.change(field, { target: { value: 'tam' } });
        expect(ban).toBeDisabled();
        fireEvent.change(field, { target: { value: ' tamb ' } });
        expect(screen.getByText('Matches')).toBeInTheDocument();
        fireEvent.click(ban);
        fireEvent.click(ban);
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledTimes(1));
        expect(h.rpcAction.mock.calls[0][0]).toBe('ban:place');
        await act(async () => { g.open(); });
    });
});
