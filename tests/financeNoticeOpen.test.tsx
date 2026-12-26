import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// A notice that names a Finances page opens THAT page through the bell's one opener
// (hooks/useOpenNotificationLink.ts), never the Treasury by default; "You've been paid" opens My money for a treasury
// reader too, the desk's owed work opens the desk, one member's money keeps its who=. The Finances gate still decides
// first (a Client, or Finances off: refused with the view notice, nothing opened). Driven with the real
// NavigationProvider, as consoleAddress.test.tsx drives the console's pages.
// =============================================================================

const { addToast, gate } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>(), features: {} as Record<string, unknown>, roleId: 2 },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, role: 'Member', roleId: gate.roleId }, hasPermission: (p: string) => gate.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: gate.features, clientRoleId: 1 } }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { useOpenNotificationLink } from '../hooks/useOpenNotificationLink';
import { FINANCE_DESK_LINK, FINANCE_MY_MONEY_LINK } from '../lib/ledger';
import { statementLink } from '../lib/treasuryStatements';
import { formatAddress, parseAddress } from '../lib/addressable';

function Probe({ link }: { link: string }) {
    const nav = useNavigation();
    const openLink = useOpenNotificationLink();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}:${nav.financePage}:${nav.financeWho ?? ''}`}</span>
            <span data-testid="statement">{nav.financeStatement ?? ''}</span>
            <button type="button" onClick={() => nav.openFinances('ledger')}>go-ledger</button>
            <button type="button" onClick={() => nav.openFinances('treasury', null, null, undefined, link)}>open-statement</button>
            <button type="button" onClick={() => nav.openFinances('desk', null, null, undefined, link)}>open-desk-naming</button>
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-dashboard</button>
            <button type="button" onClick={() => openLink(link)}>open</button>
        </div>
    );
}
const where = () => screen.getByTestId('where').textContent;
const openWith = async (link: string) => {
    render(<NavigationProvider><Probe link={link} /></NavigationProvider>);
    await act(async () => { screen.getByText('go-dashboard').click(); });
    await act(async () => { screen.getByText('open').click(); });
};

beforeEach(() => {
    addToast.mockReset();
    window.history.replaceState({}, '', '/');
    gate.perms = new Set(['finance:view', 'finance:approve']);
    gate.features = { finances: { enabled: true } };
    gate.roleId = 2;
});
afterEach(cleanup);

describe('The review notice opens its statement on the Treasury', () => {
    const ID = 'ABCDEF01-2345-4678-89AB-CDEF01234567';
    const statement = () => screen.getByTestId('statement').textContent;

    it('the owed review link opens the sheet\'s statement, the id folded; moving to another page drops it', async () => {
        gate.perms = new Set(['finance:view']);
        await openWith(statementLink(ID));
        expect(where()).toBe('finances:treasury:');
        expect(statement()).toBe(ID.toLowerCase());
        await act(async () => { screen.getByText('go-ledger').click(); });
        expect(where()).toBe('finances:ledger:');
        expect(statement()).toBe('');
    });

    it('only the Treasury holds a statement: another page named with one drops it', async () => {
        render(<NavigationProvider><Probe link={ID} /></NavigationProvider>);
        await act(async () => { screen.getByText('open-desk-naming').click(); });
        expect(where()).toBe('finances:desk:');
        expect(statement()).toBe('');
    });

    it('a link whose id is out of shape opens the Treasury with nothing on it', async () => {
        await openWith('?view=finances&page=treasury&statement=12');
        expect(where()).toBe('finances:treasury:');
        expect(statement()).toBe('');
    });

    it('a Client: refused with the view notice, no statement opened', async () => {
        gate.roleId = 1;
        await openWith(statementLink(ID));
        expect(where()).toBe('dashboard:treasury:');
        expect(statement()).toBe('');
        expect(addToast).toHaveBeenCalledTimes(1);
    });

    it('the address round-trips on the Treasury alone: read with or without page=, written without it, never on another page', () => {
        const id = ID.toLowerCase();
        expect(parseAddress(`?view=finances&page=treasury&statement=${ID}`)).toMatchObject({ view: 'finances', financePage: 'treasury', financeStatement: id });
        expect(parseAddress(`?view=finances&statement=${ID}`)).toMatchObject({ view: 'finances', financePage: 'treasury', financeStatement: id });
        expect(parseAddress(`?view=finances&page=ledger&statement=${ID}`).financeStatement).toBeUndefined();
        expect(formatAddress('/', { view: 'finances', financePage: 'treasury', financeStatement: id })).toContain(`statement=${id}`);
        expect(formatAddress('/', { view: 'finances', financePage: 'desk', financeStatement: id })).not.toContain('statement=');
    });
});

describe('The statement in the address bar', () => {
    const ID = 'abcdef01-2345-4678-89ab-cdef01234567';
    const statement = () => screen.getByTestId('statement').textContent;
    const Authed = () => <NavigationProvider><AddressableRecords /><Probe link={ID} /></NavigationProvider>;

    it('a link at boot opens the statement and the address keeps it', async () => {
        gate.perms = new Set(['finance:view']);
        window.history.replaceState({}, '', `/?view=finances&page=treasury&statement=${ID}`);
        render(<Authed />);
        await waitFor(() => expect(statement()).toBe(ID));
        await waitFor(() => expect(window.location.search).toBe(`?view=finances&statement=${ID}`));
    });

    it('opened in the app it is one entry: Back closes it, Forward opens it again, and neither mints another', async () => {
        gate.perms = new Set(['finance:view']);
        window.history.replaceState({}, '', '/?view=finances');
        render(<Authed />);
        await waitFor(() => expect(where()).toBe('finances:treasury:'));
        const before = window.history.length;
        await act(async () => { screen.getByText('open-statement').click(); });
        await waitFor(() => expect(window.location.search).toBe(`?view=finances&statement=${ID}`));
        expect(window.history.length).toBe(before + 1);
        await act(async () => { window.history.back(); });
        await waitFor(() => expect(statement()).toBe(''));
        expect(window.location.search).toBe('?view=finances');
        await act(async () => { window.history.forward(); });
        await waitFor(() => expect(statement()).toBe(ID));
        expect(window.history.length).toBe(before + 1);
    });
});

describe('A Finances notice opens the page it names', () => {
    it('a money notice opens My money, even for a treasury reader (never the Treasury it used to fall to)', async () => {
        await openWith(FINANCE_MY_MONEY_LINK);
        expect(where()).toBe('finances:money:');
        expect(addToast).not.toHaveBeenCalled();
    });
    it('owed work opens the desk; one member\'s money keeps the member', async () => {
        await openWith(FINANCE_DESK_LINK);
        expect(where()).toBe('finances:desk:');
        cleanup();
        await openWith('?view=finances&page=member&who=4');
        expect(where()).toBe('finances:member:4');
    });
    it('a Client, or Finances switched off: refused with the view notice, nothing opened', async () => {
        gate.roleId = 1;
        await openWith(FINANCE_MY_MONEY_LINK);
        expect(where()).toBe('dashboard:treasury:');
        expect(addToast).toHaveBeenCalledTimes(1);
        cleanup();
        addToast.mockReset();
        gate.roleId = 2;
        gate.features = { finances: { enabled: false } };
        await openWith(FINANCE_MY_MONEY_LINK);
        expect(where()).toBe('dashboard:treasury:');
        expect(addToast).toHaveBeenCalledTimes(1);
    });
});
