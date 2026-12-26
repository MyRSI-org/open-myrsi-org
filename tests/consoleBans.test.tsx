import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup, act } from '@testing-library/react';
import { CANVAS_NOW, OWNER_PERMISSIONS, canvasHome, pageMeta } from './fixtures/consoleCanvasOrg';
import {
    GRIX, KESTREL, PEOPLE_MEMBERS, PEOPLE_OWNER_EXTRA, PEOPLE_RANKS, PEOPLE_ROLES, PEOPLE_UNITS, PEOPLE_USERS, SET, TAM, canvasAppeals, canvasBans,
} from './fixtures/consolePeopleCanvas';
import type { ConsolePageId } from '../lib/adminConsole/pages';
import type { OrgBan } from '../types';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// People › Bans & appeals, through the REAL console. Pinned.
//   - APPEALS FIRST, oldest first, the first one open; the bans in force under them; Accept lifts in the same
//     act, Reject asks first (it spends the one appeal); lifting is ONE click; nothing shortens a ban.
//   - the issue panel: under the SEAL band, length as radio chips, the reason "shown to {name}", the true list of what
//     happens, the peer and last-lifter rules said BEFORE the button, armed only by the typed handle; the server's
//     refusal said in its words; the picker leaves out yourself and anyone already banned;
//   - Lists that could not be read say so with Try again — never "Nobody is banned"; a full list says it is cut.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    reads: new Map<string, () => unknown>(),
    subsetCalls: [] as string[],
    members: {} as Record<string, unknown>,
    data: {} as Record<string, unknown>,
    rpc: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    addToast: vi.fn(),
    confirm: vi.fn<(opts: Record<string, unknown>) => Promise<boolean>>(),
    formatDate: Object.assign((s?: string | null) => (s ? new Date(s).toISOString().slice(0, 16).replace('T', ' ') : '—'), {
        date: (s?: string | null) => (s ? new Date(s).toISOString().slice(0, 10) : '—'),
        time: (s?: string | null) => (s ? new Date(s).toISOString().slice(11, 16) : '—'),
        prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
    }),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.subsetCalls.push(q);
            const answer = h.reads.get(q) ?? h.reads.get(q.split('&')[0]);
            if (!answer) throw new Error(`no read for ${q}`);
            return answer();
        },
    },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 107, name: 'Jim Halloran', roleId: 4, permissions: [...h.perms], timezone: 'UTC' },
        hasPermission: (p: string) => h.perms.has(p),
    }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        brandingConfig: { name: 'Jim’s Rescue', iconUrl: '' },
        discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: {}, themeConfig: {}, starCommsConfig: { configured: false },
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: () => undefined }), useOptionalModalRegistry: () => null }));
vi.mock('../contexts/OperationsContext', () => ({ useOperationsConfig: () => ({ debriefLockDays: 14 }) }));
// An appeal's case record mounts the case file, which reads the v15 application slice.
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [] }) }));
// The address writer (AddressableRecords) mounts in the history case only; it opens a broadcast through this hook.
vi.mock('../contexts/EamContext', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useOpenEam: () => () => undefined }));

// The first render loads the People area's lazy chunk: on a loaded machine it can take longer than vitest's 5 s.
vi.setConfig({ testTimeout: timeBudget(30_000) });

const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const AdminPanelView = (await import('../components/views/admin/AdminPanelView')).default;
const AddressableRecords = (await import('../components/layout/AddressableRecords')).default;

/** The console with its address written to the browser's history, so Back is the browser's own. */
function ConsoleWithHistory() {
    return (
        <NavigationProvider>
            <Open page="people.bans" item={null} />
            <AddressableRecords />
            <AdminPanelView />
            <Probe />
        </NavigationProvider>
    );
}

function Console({ item = null }: { item?: string | null }) {
    const page: ConsolePageId = 'people.bans';
    return (
        <NavigationProvider>
            <Open page={page} item={item} />
            <AdminPanelView />
            <Probe />
        </NavigationProvider>
    );
}
function Open({ page, item }: { page: ConsolePageId; item: string | null }) {
    const { openConsole } = useNavigation();
    useEffect(() => { openConsole(page, item); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- open once
    return null;
}
function Probe() {
    const { consolePage, consoleItem, activeView } = useNavigation();
    return <span data-testid="where">{`${activeView}:${consolePage}:${consoleItem ?? ''}`}</span>;
}
const where = () => screen.getByTestId('where').textContent;
const refused = (message: string) => Object.assign(new Error(`${message} (ref: r-1)`), { body: { message } });
const lists = (status: 'ok' | 'fail' = 'ok', over: { bans?: OrgBan[] } = {}) => async (action: string, payload?: unknown) => {
    if (status === 'fail' && action === 'ban:list') throw refused('Could not read the bans.');
    const bans = over.bans ?? canvasBans();
    if (action === 'ban:list') {
        return (payload as { includeLifted?: boolean }).includeLifted
            ? bans
            : bans.filter((b) => !b.liftedAt && (!b.expiresAt || Date.parse(b.expiresAt) > CANVAS_NOW));
    }
    return {};
};
// An appeal is a case. The page lists through the core `ban_appeals` read (the waiting ones on their own) and reads
// each statement from its `ban_appeal?id=` record when the card opens.
type CanvasAppeal = ReturnType<typeof canvasAppeals>[number];
const PENDING_READ = 'ban_appeals&state=pending&limit=100';
const ALL_READ = 'ban_appeals&limit=100';
const coreRow = (a: CanvasAppeal) => ({
    id: a.id, withheld: false, banId: a.banId, caseId: `00000000-0000-4000-8000-${String(a.id).padStart(12, '0')}`, status: a.status,
    outcome: a.status === 'pending' ? null : a.status === 'accepted' ? 'appeal_upheld' : 'appeal_declined',
    subject: { userId: null, name: '', handle: null }, createdAt: a.createdAt, reviewedAt: a.reviewedAt,
});
function appealReads(list: CanvasAppeal[], waiting: () => CanvasAppeal[] = () => list) {
    h.reads.set(PENDING_READ, () => ({ banAppeals: waiting().filter((a) => a.status === 'pending').map(coreRow), banAppealsMeta: null, banAppealsNext: null }));
    h.reads.set(ALL_READ, () => ({ banAppeals: list.map(coreRow), banAppealsMeta: null, banAppealsNext: null }));
    for (const a of list) {
        h.reads.set(`ban_appeal&id=${a.id}`, () => ({
            banAppeal: {
                appeal: { id: a.id, withheld: false, banId: a.banId, status: a.status, createdAt: a.createdAt, reviewedAt: a.reviewedAt },
                record: { view: 'full', canWrite: true, caseFile: { allegation: a.statement }, entries: [], entriesNext: null },
            },
        }));
    }
}
const listReads = () => h.rpc.mock.calls.filter(([a]) => a === 'ban:list').length;
const loaded = () => screen.findByRole('group', { name: 'Bans and appeals' }, { timeout: 20_000 });
const pill = (name: RegExp) => within(screen.getByRole('group', { name: 'Bans and appeals' })).getByRole('button', { name });
const panel = () => screen.findByTestId('ban-panel', undefined, { timeout: 20_000 });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(CANVAS_NOW);
    window.history.replaceState({}, '', '/');
    h.perms = new Set([...OWNER_PERMISSIONS, ...PEOPLE_OWNER_EXTRA]);
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('people.bans', 'admin:user:ban'),
        owed_removals: () => ({ owedRemovals: [], owedRemovalsCut: false }),
    }));
    h.subsetCalls = [];
    appealReads(canvasAppeals());
    h.rpc.mockReset();
    h.rpc.mockImplementation(lists());
    h.addToast.mockClear();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.data = {
        orgMeta: { features: {}, memberCount: 412, memberLimit: 500, clientRoleId: SET.client },
        governmentsFeatureConfig: { enabled: false },
        rpcAction: h.rpc,
        refreshMainState: vi.fn(async () => undefined),
    };
    h.members = { allUsers: PEOPLE_USERS, members: PEOPLE_MEMBERS, units: PEOPLE_UNITS, ranks: PEOPLE_RANKS, roles: PEOPLE_ROLES, clientRoleId: SET.client, rosterState: 'loaded' };
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('Bans & appeals — appeals first (1i)', () => {
    it('opens on the appeals, oldest first and the first one open; the lit choice is all the page shows, Active one tap away', async () => {
        render(<Console />);
        await loaded();
        expect(pill(/^Appeals/)).toHaveAttribute('aria-pressed', 'true');
        const appeals = within(screen.getByTestId('appeals')).getAllByRole('article');
        expect(appeals.map((a) => a.getAttribute('aria-label'))).toEqual(['Appeal from Kestrel_77', 'Appeal from V. Marek']);
        // The statement is the case's text, read from its record (caseAccess decides) when the card opens.
        await waitFor(() => expect(appeals[0]).toHaveTextContent('Check the ops log for Hollow Tide, 21:40.'));
        expect(appeals[0]).toHaveTextContent('Reason: “Abusive in dispatch comms during a live callout, second incident.”');
        expect(within(appeals[0]).queryByRole('button', { name: 'Read appeal' })).toBeNull();
        expect(within(appeals[1]).getByRole('button', { name: 'Read appeal' })).toBeInTheDocument();
        expect(appeals[1]).not.toHaveTextContent('I would like to explain what happened.');
        expect(h.subsetCalls).not.toContain('ban_appeal&id=52');
        fireEvent.click(within(appeals[1]).getByRole('button', { name: 'Read appeal' }));
        await waitFor(() => expect(appeals[1]).toHaveTextContent('I would like to explain what happened.'));
        // One list, one page footer: the bans in force are not drawn under the appeals.
        expect(screen.queryByRole('region', { name: 'Bans in force' })).toBeNull();
        expect(screen.getAllByRole('navigation').filter((n) => /pages$/.test(n.getAttribute('aria-label') ?? ''))).toHaveLength(1);
        // The lit Appeals choice lights as every quick row does (the accent), never an amber outline.
        expect(pill(/^Appeals/).className).not.toMatch(/warn/);

        fireEvent.click(pill(/^Active/));
        expect(screen.queryByTestId('appeals')).toBeNull();
        const inForce = screen.getByRole('region', { name: 'Bans in force' });
        const rows = within(within(inForce).getByTestId('active-bans')).getAllByRole('listitem');
        expect(rows[0]).toHaveTextContent('grix_9');
        expect(within(rows[0]).getByRole('button', { name: 'Lift the ban on grix_9' })).toHaveTextContent('Lift now');
        expect(rows.at(-1)).toHaveTextContent('V. Marek');
        expect(rows.at(-1)).toHaveTextContent('permanent');
    });

    it('Accept lifts the ban in the same act, without asking; the lists are read again', async () => {
        render(<Console />);
        await loaded();
        const before = listReads();
        fireEvent.click(screen.getByRole('button', { name: 'Accept and lift the ban' }));
        // Upheld lifts the ban in the same act, on the server: the page sends the decision alone.
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('ban:decide_appeal', { appealId: 51, decision: 'upheld' }));
        expect(h.confirm).not.toHaveBeenCalled();
        await waitFor(() => expect(listReads()).toBeGreaterThan(before));
    });

    it('Reject needs the reason they will read, then asks first (it spends the one appeal); a no records nothing', async () => {
        h.confirm.mockResolvedValueOnce(false);
        render(<Console />);
        await loaded();
        // No reason: the field says so, nothing is asked or sent.
        fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
        expect(await screen.findByText('Give the reason they will read.')).toBeInTheDocument();
        expect(h.confirm).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Reason if you reject · shown to Kestrel_77'), { target: { value: 'Second incident in a month.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Reject the appeal from Kestrel_77?', message: 'The ban stands, and they can’t appeal it again.' });
        expect(h.rpc).not.toHaveBeenCalledWith('ban:decide_appeal', expect.anything());
        fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('ban:decide_appeal', { appealId: 51, decision: 'declined', reason: 'Second incident in a month.' }));
    });

    it('lifting is one click — no confirm, no reason asked — and nothing on the page shortens a ban', async () => {
        render(<Console />);
        await loaded();
        fireEvent.click(pill(/^Active/));
        fireEvent.click(screen.getByRole('button', { name: 'Lift the ban on grix_9' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('ban:lift', { banId: 3 }));
        expect(h.confirm).not.toHaveBeenCalled();
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Ban lifted', null, '', { variant: 'success', description: 'grix_9 can sign in again.' }));
        expect(screen.queryByRole('button', { name: /shorten/i })).toBeNull();
        expect(document.body.textContent).not.toMatch(/shorten/i);
    });

    it('a lift the server refuses is said in its words — and the page is read again, so a ban somebody else lifted goes', async () => {
        // Two officers: the other one lifted grix_9 a moment ago. This page still lists it in force.
        let liftedElsewhere = false;
        h.rpc.mockImplementation(async (action: string, payload?: unknown) => {
            if (action === 'ban:lift') { liftedElsewhere = true; throw refused('That ban is not active in this organization.'); }
            if (action === 'ban:list' && liftedElsewhere) {
                const bans = canvasBans().map((b) => (b.id === 3 ? { ...b, liftedAt: new Date(CANVAS_NOW - 60_000).toISOString(), liftedById: 106 } : b));
                return lists('ok', { bans })(action, payload);
            }
            return lists()(action, payload);
        });
        render(<Console />);
        await loaded();
        const before = listReads();
        fireEvent.click(pill(/^Active/));
        fireEvent.click(screen.getByRole('button', { name: 'Lift the ban on grix_9' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Not lifted', null, '', { variant: 'error', description: 'That ban is not active in this organization.' }));
        await waitFor(() => expect(listReads()).toBeGreaterThan(before));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Lift the ban on grix_9' })).toBeNull());
    });

    it('a decision another officer made first is said, and the queue is read again', async () => {
        let decided = false;
        appealReads(canvasAppeals(), () => (decided ? canvasAppeals().filter((a) => a.id !== 51) : canvasAppeals()));
        h.rpc.mockImplementation(async (action: string, payload?: unknown) => {
            if (action === 'ban:decide_appeal') { decided = true; throw refused('This appeal is decided.'); }
            return lists()(action, payload);
        });
        render(<Console />);
        await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Accept and lift the ban' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Not recorded', null, '', { variant: 'error', description: 'This appeal is decided.' }));
        await waitFor(() => expect(within(screen.getByTestId('appeals')).getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['Appeal from V. Marek']));
    });

    it('the waiting appeals are read on their own (the core read\'s state facet), so decided ones never push one off the page', async () => {
        render(<Console />);
        await loaded();
        expect(h.subsetCalls).toContain(PENDING_READ);
        expect(h.subsetCalls).toContain(ALL_READ);
        expect(h.rpc.mock.calls.map(([a]) => a)).not.toContain('ban:list_appeals');
    });

    it('an appeal whose case the (its ban ended) is not waiting on anyone', async () => {
        h.reads.set(PENDING_READ, () => ({ banAppeals: canvasAppeals().map((a) => ({ ...coreRow(a), outcome: a.id === 51 ? 'closed' : null })), banAppealsNext: null }));
        render(<Console />);
        await loaded();
        expect(within(screen.getByTestId('appeals')).getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['Appeal from V. Marek']);
    });

    it('an appeal on a ban that is already over says so: no "ban stands", and nothing is lifted', async () => {
        // Somebody pressed Lift on Kestrel_77's ban in the list below the appeal, instead of deciding the appeal.
        const bans = canvasBans().map((b) => (b.id === 1 ? { ...b, liftedAt: new Date(CANVAS_NOW - 3_600_000).toISOString(), liftedById: 107 } : b));
        h.rpc.mockImplementation(lists('ok', { bans }));
        render(<Console />);
        await loaded();
        const card = within(screen.getByTestId('appeals')).getAllByRole('article')[0];
        expect(card).toHaveAttribute('aria-label', 'Appeal from Kestrel_77');
        expect(within(card).getByTestId('appeal-ban-over')).toHaveTextContent(/^This ban is already over. Lifted .* by Jim Halloran\.$/);
        expect(within(card).queryByRole('button', { name: 'Reject' })).toBeNull();
        expect(within(card).queryByRole('button', { name: 'Accept and lift the ban' })).toBeNull();
        fireEvent.change(within(card).getByLabelText('Reason if you reject · shown to Kestrel_77'), { target: { value: 'Lifted by hand already.' } });
        fireEvent.click(within(card).getByRole('button', { name: 'Decline' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(h.confirm.mock.calls[0][0]).toMatchObject({
            title: 'Decline the appeal from Kestrel_77?',
            message: 'The ban is already over, so nothing changes for them. The appeal is recorded as declined.',
        });
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('ban:decide_appeal', { appealId: 51, decision: 'declined', reason: 'Lifted by hand already.' }));
        fireEvent.click(within(card).getByRole('button', { name: 'Accept' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('ban:decide_appeal', { appealId: 51, decision: 'upheld' }));
    });

    it('with no appeal waiting the page opens on the bans in force', async () => {
        appealReads([]);
        render(<Console />);
        await loaded();
        expect(pill(/^Active/)).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByTestId('active-bans')).toBeInTheDocument();
        fireEvent.click(pill(/^Appeals/));
        expect(screen.getByTestId('appeals-empty')).toHaveTextContent(/^No appeals waiting.$/);
    });

    it('History: who lifted a ban, or that it ran out — and how its appeal went', async () => {
        const past = { id: 60, banId: 100, status: 'rejected' as const, statement: 'Please reconsider.', createdAt: new Date(CANVAS_NOW - 50 * 864e5).toISOString(), reviewedById: null, reviewedAt: null, reviewNote: null };
        appealReads([...canvasAppeals(), past]);
        render(<Console />);
        await loaded();
        fireEvent.click(pill(/^History/));
        const items = within(screen.getByTestId('ban-history')).getAllByRole('listitem');
        expect(items).toHaveLength(23);
        const first = items.find((x) => x.textContent?.includes('Declined')) as HTMLElement;
        expect(first).toHaveTextContent(/Lifted .* by Jim Halloran/);
        // The statement is the case's: read from its record on request, never riding on the ban.
        expect(first).not.toHaveTextContent('Please reconsider.');
        fireEvent.click(within(first).getByRole('button', { name: 'Read appeal' }));
        await waitFor(() => expect(first).toHaveTextContent('Please reconsider.'));
        expect(items.some((x) => /Ran out/.test(x.textContent ?? ''))).toBe(true);
    });
});

describe('Bans & appeals — issuing a ban (1i, the panel)', () => {
    const fill = (p: HTMLElement, reason: string, handle: string) => {
        fireEvent.change(within(p).getByLabelText(/^Reason · shown to/), { target: { value: reason } });
        fireEvent.change(within(p).getByLabelText(/^Type the handle to confirm|^Type their name to confirm/), { target: { value: handle } });
    };

    it('who, how long, the reason shown to them, what happens, the two rules before the button, and the typed handle', async () => {
        render(<Console />);
        await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Issue a ban' }));
        const p = await panel();
        expect(within(p).getByTestId('ban-hazard-band')).toBeInTheDocument();
        fireEvent.change(within(p).getByRole('searchbox'), { target: { value: 'tam' } });
        fireEvent.click(within(within(p).getByRole('list', { name: 'People matching' })).getByRole('button', { name: /Tam Boyle/ }));
        expect(within(p).getByRole('heading', { level: 2 })).toHaveTextContent('Tam Boyle · tamb');
        const lengths = within(within(p).getByRole('radiogroup')).getAllByRole('radio');
        expect(lengths.map((r) => r.textContent)).toEqual(['24 hours', '7 days', '30 days', '90 days', 'Permanent']);
        expect(lengths[1]).toHaveAttribute('aria-checked', 'true');
        expect(within(p).getByLabelText('Reason · shown to Tam')).toBeInTheDocument();
        expect(within(p).getByTestId('ban-consequences').querySelectorAll('li')).toHaveLength(3);
        expect(within(p).getByTestId('ban-consequences')).toHaveTextContent("They're locked out at once.Their record stays as it is.They can appeal once.");
        expect(within(p).getByTestId('ban-rules')).toHaveTextContent("Members who can manage bans can't be banned. Take that permission away first.");
        expect(within(p).getByTestId('ban-rules')).toHaveTextContent('A ban that would leave nobody able to lift bans is refused.');

        const button = within(p).getByRole('button', { name: 'Ban Tam Boyle for 7 days' });
        expect(button).toBeDisabled();
        fill(p, 'Took a salvage payout that belonged to the crew.', 'tam');
        expect(button).toBeDisabled();
        fill(p, 'Took a salvage payout that belonged to the crew.', 'tamb');
        expect(button).toBeEnabled();
        fireEvent.click(button);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('ban:place', {
            targetUserId: TAM, reason: 'Took a salvage payout that belonged to the crew.', expiresAt: new Date(CANVAS_NOW + 7 * 864e5).toISOString(),
        }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Ban placed', null, '', { variant: 'success', description: 'Tam Boyle is locked out.' }));
        await waitFor(() => expect(pill(/^Active/)).toHaveAttribute('aria-pressed', 'true'));
        expect(screen.queryByTestId('ban-panel')).toBeNull();
    });

    it('a permanent ban says it ends any government seat, and sends no expiry', async () => {
        render(<Console item={`ban-${TAM}`} />);
        const p = await panel();
        fireEvent.click(within(p).getByRole('radio', { name: 'Permanent' }));
        expect(within(p).getByTestId('ban-consequences')).toHaveTextContent('A permanent ban ends any government seat they hold.');
        fill(p, 'Sold org intel.', 'tamb');
        fireEvent.click(within(p).getByRole('button', { name: 'Ban Tam Boyle permanently' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('ban:place', { targetUserId: TAM, reason: 'Sold org intel.', expiresAt: null }));
    });

    it('the server’s refusal — the peer rule, the last lifter — is said in its words, and the panel stays', async () => {
        h.rpc.mockImplementation(async (action: string, payload?: unknown) => {
            if (action === 'ban:place') throw refused('Members who can manage bans can’t be banned.');
            return lists()(action, payload);
        });
        render(<Console item={`ban-${TAM}`} />);
        const p = await panel();
        fill(p, 'Reason.', 'tamb');
        fireEvent.click(within(p).getByRole('button', { name: 'Ban Tam Boyle for 7 days' }));
        expect(await within(p).findByRole('alert')).toHaveTextContent(/^Members who can manage bans can’t be banned\.$/);
        expect(screen.getByTestId('ban-panel')).toBeInTheDocument();
    });

    it('the picker leaves out the viewer and anyone already banned', async () => {
        render(<Console />);
        await loaded();
        fireEvent.click(screen.getByRole('button', { name: 'Issue a ban' }));
        const p = await panel();
        fireEvent.change(within(p).getByRole('searchbox'), { target: { value: 'halloran' } });
        expect(within(p).getByText('Nobody by that name who can be banned.')).toBeInTheDocument();
        fireEvent.change(within(p).getByRole('searchbox'), { target: { value: 'grix' } });
        expect(within(p).queryByRole('button', { name: /grix_9/ })).toBeNull();
        fireEvent.change(within(p).getByRole('searchbox'), { target: { value: 'kestrel' } });
        expect(within(p).queryByRole('button', { name: /Kestrel_77/ })).toBeNull();
        expect(PEOPLE_USERS.some((u) => u.id === GRIX) && PEOPLE_USERS.some((u) => u.id === KESTREL)).toBe(true);
    });

    it('an address naming a person opens the panel on them; Cancel clears the address', async () => {
        render(<Console item={`ban-${TAM}`} />);
        const p = await panel();
        expect(within(p).getByRole('heading', { level: 2 })).toHaveTextContent('Tam Boyle · tamb');
        expect(within(p).queryByRole('searchbox')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Issue a ban' })).toBeNull();
        fireEvent.click(within(p).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(where()).toBe('admin:people.bans:'));
        expect(screen.queryByTestId('ban-panel')).toBeNull();
    });
});

describe('Bans & appeals on the filter bar and page footer', () => {
    it('the search narrows each list by name, handle or reason; the quick row counts what it leaves; Clear all puts it back', async () => {
        render(<Console />);
        await loaded();
        expect(pill(/^Active/)).toHaveTextContent('5');
        fireEvent.click(pill(/^Active/));
        const search = screen.getByRole('searchbox', { name: 'Search bans and appeals' });
        fireEvent.change(search, { target: { value: 'grix' } });
        expect(pill(/^Active/)).toHaveTextContent('1');
        expect(within(screen.getByTestId('active-bans')).getAllByRole('listitem')).toHaveLength(1);
        fireEvent.change(search, { target: { value: 'nobody-by-this-name' } });
        expect(screen.getByText('No ban in force matches that.')).toBeInTheDocument();
        fireEvent.click(screen.getAllByRole('button', { name: 'Clear all' })[0]);
        expect((search as HTMLInputElement).value).toBe('');
        // Clear all puts the quick row back on its opening choice too: the appeals, while one waits.
        expect(pill(/^Appeals/)).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(pill(/^Active/));
        expect(within(screen.getByTestId('active-bans')).getAllByRole('listitem')).toHaveLength(5);
    });

    it('Issue a ban is a record view: People › Bans & appeals › Issue a ban, its own address, the lists kept under it for the crumb', async () => {
        render(<Console />);
        await loaded();
        fireEvent.click(pill(/^Active/));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search bans and appeals' }), { target: { value: 'grix' } });
        fireEvent.click(screen.getByRole('button', { name: 'Issue a ban' }));
        await waitFor(() => expect(where()).toBe('admin:people.bans:ban-new'));
        await panel();
        const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
        expect(within(crumbs).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['People', 'Bans & appeals', 'Issue a ban']);
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Issue a ban']);
        // The lists are out of the way, not beside the form; the act that opened it is not offered again.
        expect(screen.queryByRole('group', { name: 'Bans and appeals' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Issue a ban' })).toBeNull();
        fireEvent.click(within(crumbs).getByRole('button', { name: 'Bans & appeals' }));
        await waitFor(() => expect(where()).toBe('admin:people.bans:'));
        expect(screen.queryByTestId('ban-panel')).toBeNull();
        expect(screen.getByRole('searchbox', { name: 'Search bans and appeals' })).toHaveValue('grix');
        expect(pill(/^Active/)).toHaveAttribute('aria-pressed', 'true');
        expect(within(screen.getByTestId('active-bans')).getAllByRole('listitem')).toHaveLength(1);
    });

    it('an address naming nobody on the roster says so on the record’s bar, never the list as if nothing were asked', async () => {
        render(<Console item="ban-99999" />);
        expect(await screen.findByTestId('ban-target-gone', undefined, { timeout: 20_000 })).toHaveTextContent("That person isn't on the roster.");
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Issue a ban']);
        expect(screen.queryByRole('group', { name: 'Bans and appeals' })).toBeNull();
    });

    it('a list longer than a page ends in the Pager: page one holds 25, Next shows the rest', async () => {
        const many = Array.from({ length: 30 }, (_, i) => ({ ...canvasBans()[0], id: 900 + i, liftedAt: new Date(CANVAS_NOW - (i + 1) * 864e5).toISOString(), liftedById: 106 })) as OrgBan[];
        appealReads([]);
        h.rpc.mockImplementation(lists('ok', { bans: many }));
        render(<Console />);
        await loaded();
        fireEvent.click(pill(/^History/));
        expect(within(screen.getByTestId('ban-history')).getAllByRole('listitem')).toHaveLength(25);
        const pager = screen.getByRole('navigation', { name: 'History pages' });
        expect(pager).toHaveTextContent('Page 1 of 2');
        fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
        await waitFor(() => expect(within(screen.getByTestId('ban-history')).getAllByRole('listitem')).toHaveLength(5));
    });
});

describe('Bans & appeals — honest results', () => {
    it('lists that could not be read are "Couldn’t read this." with Try again — never "Nobody is banned"', async () => {
        h.rpc.mockImplementation(lists('fail'));
        render(<Console />);
        const status = await screen.findByText("Couldn't read this.", undefined, { timeout: 20_000 });
        expect(screen.queryByText('Nobody is banned right now.')).toBeNull();
        expect(screen.queryByRole('group', { name: 'Bans and appeals' })).toBeNull();
        h.rpc.mockImplementation(lists());
        fireEvent.click(within(status.closest('[data-console-unavailable]') as HTMLElement).getByRole('button', { name: 'Try again' }));
        await loaded();
        expect(screen.getByTestId('appeals')).toBeInTheDocument();
    });

    it('an answer that is not a list is not drawn as an empty one', async () => {
        h.reads.set(PENDING_READ, () => ({ nope: true }));
        render(<Console />);
        expect(await screen.findByText("Couldn't read this.", undefined, { timeout: 20_000 })).toBeInTheDocument();
        expect(screen.queryByTestId('appeals-empty')).toBeNull();
    });

    it('an appeal list that failed is "Couldn’t read this.", never "No appeals waiting"', async () => {
        h.reads.set(PENDING_READ, () => { throw new Error('down'); });
        render(<Console />);
        expect(await screen.findByText("Couldn't read this.", undefined, { timeout: 20_000 })).toBeInTheDocument();
        expect(screen.queryByTestId('appeals-empty')).toBeNull();
    });

    it('a list that came back full says the older ones are not shown', async () => {
        const many = Array.from({ length: 200 }, (_, i) => ({
            id: 1000 + i, userId: null, reason: 'Old.', bannedAt: new Date(CANVAS_NOW - (100 + i) * 864e5).toISOString(),
            expiresAt: new Date(CANVAS_NOW - (99 + i) * 864e5).toISOString(), bannedById: null, liftedAt: null, liftedById: null, liftReason: null,
        })) as OrgBan[];
        h.rpc.mockImplementation(lists('ok', { bans: many }));
        h.reads.set(ALL_READ, () => ({ banAppeals: canvasAppeals().map(coreRow), banAppealsNext: '2026-01-01T00:00:00.000Z|50' }));
        render(<Console />);
        await loaded();
        expect(screen.getByText('The newest 200 bans are shown; older ones are not.')).toBeInTheDocument();
        expect(screen.getByText('The newest 100 appeals are shown; older ones are not.')).toBeInTheDocument();
    });
});

describe('the appeals read that could not tell', () => {
    it('is cut, never a confident end, with no cursor', async () => {
        h.reads.set(ALL_READ, () => ({ banAppeals: canvasAppeals().map(coreRow), banAppealsNext: null, banAppealsUnsure: true }));
        render(<Console />);
        await loaded();
        expect(screen.getByText('The newest 100 appeals are shown; older ones are not.')).toBeInTheDocument();
    });
});

describe('staff notes on an appeal (owner, 2026-12-23)', () => {
    const entry = (over: Record<string, unknown>) => ({ id: 'e-1', kind: 'note', internal: true, message: 'Checked the ops log.', authorId: 107, statementBy: null, named: null, link: null, action: 'entry', createdAt: '2026-10-18T09:00:00.000Z', editedAt: null, ...over });
    /** The first appeal's record, with these entries; `over` changes the record itself. */
    const recordOf = (entries: unknown, over: Record<string, unknown> = {}) => {
        const a = canvasAppeals().find((x) => x.id === firstId())!;
        return () => ({
            banAppeal: {
                appeal: { id: a.id, withheld: false, banId: a.banId, status: a.status, createdAt: a.createdAt, reviewedAt: null },
                record: { view: 'full', canWrite: true, caseFile: { allegation: a.statement }, entries, entriesNext: null, ...over },
            },
        });
    };
    /** Kestrel's open card: the oldest waiting appeal. */
    const card = () => screen.getByRole('article', { name: 'Appeal from Kestrel_77' });
    const firstId = () => [...canvasAppeals()].filter((a) => a.status === 'pending').sort((x, y) => Date.parse(x.createdAt) - Date.parse(y.createdAt))[0].id;
    const setRecord = (entries: unknown, over?: Record<string, unknown>) => h.reads.set(`ban_appeal&id=${firstId()}`, recordOf(entries, over));
    const notesOf = () => within(card()).findByTestId('appeal-staff-notes');

    it('says it is never shown to the banned member, apart from the reason that is, and draws the case\'s internal notes alone', async () => {
        setRecord([entry({}), entry({ id: 'e-2', kind: 'decision', message: 'A stage line.' }), entry({ id: 'e-3', internal: false, message: 'Shown to them.' })]);
        render(<Console />);
        await loaded();
        const notes = await notesOf();
        expect(notes).toHaveTextContent('Never shown to Kestrel_77');
        expect(notes).toHaveAttribute('data-capture', 'classified');
        expect(within(notes).getAllByRole('listitem')).toHaveLength(1);
        expect(notes).toHaveTextContent('Checked the ops log.');
        expect(notes).not.toHaveTextContent('A stage line.');
        expect(notes).not.toHaveTextContent('Shown to them.');
        const box = within(notes).getByRole('textbox', { name: 'Add a note for other officers' });
        const reason = within(card()).getByRole('textbox', { name: /shown to Kestrel_77$/ });
        expect(box).not.toBe(reason);
        expect(notes).not.toContainElement(reason);
    });

    it('Add note sends the trimmed words once, reads the record again and empties the box; it is never the reason they read', async () => {
        setRecord([]);
        h.rpc.mockImplementation(async (action, payload) => {
            if (action === 'ban:add_appeal_note') { setRecord([entry({ message: (payload as { message: string }).message })]); return { entryId: 'e-1' }; }
            return lists()(action, payload);
        });
        render(<Console />);
        await loaded();
        const notes = await notesOf();
        const box = within(notes).getByRole('textbox') as HTMLTextAreaElement;
        fireEvent.click(within(notes).getByRole('button', { name: 'Add note' }));
        expect(within(notes).getByRole('alert')).toHaveTextContent('Write the note first.');
        expect(h.rpc).not.toHaveBeenCalledWith('ban:add_appeal_note', expect.anything());
        fireEvent.change(box, { target: { value: '  Asked dispatch about it.  ' } });
        fireEvent.click(within(notes).getByRole('button', { name: 'Add note' }));
        await waitFor(() => expect(within(notes).getAllByRole('listitem')).toHaveLength(1));
        expect(h.rpc.mock.calls.filter(([a]) => a === 'ban:add_appeal_note')).toEqual([['ban:add_appeal_note', { appealId: firstId(), message: 'Asked dispatch about it.' }]]);
        expect(notes).toHaveTextContent('Asked dispatch about it.');
        expect(box.value).toBe('');
        expect((within(card()).getByRole('textbox', { name: /shown to Kestrel_77$/ }) as HTMLTextAreaElement).value).toBe('');
    });

    it('a refusal is said in the server\'s words and the note stays in the box', async () => {
        setRecord([]);
        h.rpc.mockImplementation(async (action, payload) => {
            if (action === 'ban:add_appeal_note') throw refused('That appeal isn\'t here.');
            return lists()(action, payload);
        });
        render(<Console />);
        await loaded();
        const notes = await notesOf();
        const box = within(notes).getByRole('textbox') as HTMLTextAreaElement;
        fireEvent.change(box, { target: { value: 'Keep me.' } });
        fireEvent.click(within(notes).getByRole('button', { name: 'Add note' }));
        await waitFor(() => expect(within(notes).getByRole('alert')).toHaveTextContent('That appeal isn\'t here.'));
        expect(box.value).toBe('Keep me.');
    });

    it('a reader who may not write on the case gets the notes and no box; a record they read withheld gives neither', async () => {
        setRecord([entry({})], { canWrite: false });
        render(<Console />);
        await loaded();
        const notes = await notesOf();
        expect(notes).toHaveTextContent('Checked the ops log.');
        expect(within(notes).queryByRole('textbox')).toBeNull();
        expect(within(notes).queryByRole('button', { name: 'Add note' })).toBeNull();
        cleanup();

        // As the officer who placed the ban reads it (caseAccess withholds it, and its row is off their list too).
        setRecord([entry({})], { view: 'withheld', canWrite: true });
        render(<Console />);
        await loaded();
        await waitFor(() => expect(card()).toHaveTextContent('You can\'t read this appeal.'));
        expect(within(card()).queryByTestId('appeal-staff-notes')).toBeNull();
        expect(card()).not.toHaveTextContent('Checked the ops log.');
    });

    it('Notes that did not come are "couldn\'t read", never none; a cut log says older ones may exist', async () => {
        setRecord(undefined);
        render(<Console />);
        await loaded();
        expect(await notesOf()).toHaveTextContent('Couldn\'t read the notes.');
        cleanup();
        setRecord([entry({})], { entriesNext: '2026-10-01T00:00:00.000Z|e-0' });
        render(<Console />);
        await loaded();
        expect(await notesOf()).toHaveTextContent('Older notes may be in the case.');
    });

    it('a decided appeal on History shows its notes with no box', async () => {
        const past = { id: 60, banId: 100, status: 'rejected' as const, statement: 'Please reconsider.', createdAt: new Date(CANVAS_NOW - 50 * 864e5).toISOString(), reviewedById: null, reviewedAt: null, reviewNote: null };
        appealReads([...canvasAppeals(), past]);
        h.reads.set('ban_appeal&id=60', () => ({ banAppeal: { appeal: { id: 60 }, record: { view: 'full', canWrite: true, caseFile: { allegation: past.statement }, entries: [entry({})], entriesNext: null } } }));
        render(<Console />);
        await loaded();
        fireEvent.click(pill(/^History/));
        const row = within(screen.getByTestId('ban-history')).getAllByRole('listitem').find((x) => x.textContent?.includes('Declined')) as HTMLElement;
        fireEvent.click(within(row).getByRole('button', { name: 'Read appeal' }));
        const notes = await within(row).findByTestId('appeal-staff-notes');
        expect(notes).toHaveTextContent('Checked the ops log.');
        expect(within(notes).queryByRole('textbox')).toBeNull();
    });
});

describe('Each appeal links to its case', () => {
    const CASE_51 = '00000000-0000-4000-8000-000000000051';
    it('a reader People Ops opens for goes to the case there; with People Ops off its record is mounted here, read-only', async () => {
        render(<Console />);
        await loaded();
        const first = within(screen.getByTestId('appeals')).getAllByRole('article')[0];
        fireEvent.click(within(first).getByTestId('appeal-open-case'));
        await waitFor(() => expect(where()).toMatch(/^people-ops:/));
        cleanup();

        h.data = { ...h.data, orgMeta: { features: { hr: { enabled: false } }, memberCount: 412, memberLimit: 500, clientRoleId: SET.client } };
        h.members = { ...h.members, securityClearances: [] };
        h.reads.set('ban_appeal&id=51', () => ({
            banAppeal: {
                appeal: { id: 51, withheld: false, banId: 1, status: 'pending', createdAt: new Date(CANVAS_NOW).toISOString(), reviewedAt: null },
                record: {
                    view: 'full', canWrite: true,
                    caseFile: { id: CASE_51, kind: 'ban_appeal', sensitivity: 'restricted', subjectName: 'Kestrel_77', createdAt: new Date(CANVAS_NOW).toISOString(), allegation: 'Check the ops log for Hollow Tide.' },
                    entries: [], entriesNext: 'more', accessList: [],
                },
            },
        }));
        render(<Console />);
        await loaded();
        fireEvent.click(within(within(screen.getByTestId('appeals')).getAllByRole('article')[0]).getByTestId('appeal-open-case'));
        await waitFor(() => expect(where()).toBe('admin:people.bans:appeal-51'));
        const record = await screen.findByTestId('appeal-case-record', undefined, { timeout: 20_000 });
        expect(await within(record).findByText(/Check the ops log for Hollow Tide/, undefined, { timeout: 20_000 })).toBeInTheDocument();
        // Read-only: no claim and no decision here (the appeal is decided on the list), and never People Ops' own read.
        expect(within(record).queryByTestId('case-claim')).toBeNull();
        expect(within(record).queryByRole('button', { name: /^Accept|^Decline|^Uphold/ })).toBeNull();
        expect(h.subsetCalls.some((q) => q.startsWith('people_case'))).toBe(false);
        // A record view in the console, named for whose appeal it is; the crumb is the way back to the lists, still there.
        const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
        expect(within(crumbs).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['People', 'Bans & appeals', 'Appeal from Kestrel_77']);
        // The case file draws its own title, the one h1; People Ops' own crumbs are not drawn here.
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Kestrel_77']);
        expect(screen.getAllByRole('navigation', { name: 'Breadcrumb' })).toHaveLength(1);
        expect(screen.getByTestId('appeals')).not.toBeVisible();
        fireEvent.click(within(crumbs).getByRole('button', { name: 'Bans & appeals' }));
        await waitFor(() => expect(where()).toBe('admin:people.bans:'));
        expect(screen.getByTestId('appeals')).toBeVisible();
    });

    it('every appeal links: a waiting one not yet opened, and a decided one on History', async () => {
        const past = { id: 60, banId: 100, status: 'rejected' as const, statement: 'Please reconsider.', createdAt: new Date(CANVAS_NOW - 50 * 864e5).toISOString(), reviewedById: null, reviewedAt: null, reviewNote: null };
        appealReads([...canvasAppeals(), past]);
        render(<Console />);
        await loaded();
        const second = within(screen.getByTestId('appeals')).getAllByRole('article')[1];
        expect(within(second).getByRole('button', { name: 'Read appeal' })).toBeInTheDocument();
        fireEvent.click(within(second).getByTestId('appeal-open-case'));
        await waitFor(() => expect(where()).toMatch(/^people-ops:/));
        cleanup();

        render(<Console />);
        await loaded();
        fireEvent.click(pill(/^History/));
        const decided = within(screen.getByTestId('ban-history')).getAllByRole('listitem').find((x) => x.textContent?.includes('Declined')) as HTMLElement;
        fireEvent.click(within(decided).getByTestId('past-appeal-open-case'));
        await waitFor(() => expect(where()).toMatch(/^people-ops:/));
    });
});

describe('"Removal recommended", owed from either source', () => {
    const fill = (p: HTMLElement, reason: string, handle: string) => {
        fireEvent.change(within(p).getByLabelText(/^Reason · shown to/), { target: { value: reason } });
        fireEvent.change(within(p).getByLabelText(/^Type the handle to confirm|^Type their name to confirm/), { target: { value: handle } });
    };
    beforeEach(() => {
        h.reads.set('owed_removals', () => ({
            owedRemovals: [
                { sanctionId: 'sa-1', targetUserId: TAM, source: 'hr_case', createdAt: new Date(CANVAS_NOW - 86_400_000).toISOString() },
                { sanctionId: 'sa-2', targetUserId: KESTREL, source: 'judgment', createdAt: new Date(CANVAS_NOW - 2 * 86_400_000).toISOString() },
            ],
            owedRemovalsCut: false,
        }));
    });

    it('both sources are listed; Ban opens the panel on the member, permanent, carrying the row', async () => {
        render(<Console />);
        const owed = await screen.findByTestId('owed-removals', undefined, { timeout: 20_000 });
        expect(owed).toHaveTextContent('Removal recommended · 2');
        expect(owed.querySelector('[data-removal="sa-1"]')).toHaveTextContent('Recommended by a People Ops finding');
        expect(owed.querySelector('[data-removal="sa-2"]')).toHaveTextContent('Recommended by a court judgment');
        fireEvent.click(within(owed).getByRole('button', { name: 'Ban Tam Boyle' }));
        const p = await panel();
        expect(within(p).getByTestId('ban-carries-removal')).toBeInTheDocument();
        expect(within(p).queryByRole('radio', { name: 'Permanent' })).toBeNull();
        fill(p, 'Removed on the finding.', 'tamb');
        fireEvent.click(within(p).getByRole('button', { name: 'Ban Tam Boyle permanently' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('ban:place', { targetUserId: TAM, reason: 'Removed on the finding.', expiresAt: null, sanctionId: 'sa-1' }));
    });

    it('Refuse needs the reason, then sends the ONE refuse action; a refusal is said in its words', async () => {
        render(<Console />);
        const owed = await screen.findByTestId('owed-removals', undefined, { timeout: 20_000 });
        const row = owed.querySelector('[data-removal="sa-2"]') as HTMLElement;
        fireEvent.click(within(row).getByRole('button', { name: /^Refuse the removal of/ }));
        fireEvent.click(within(row).getByRole('button', { name: 'Refuse the removal' }));
        expect(within(row).getByRole('alert')).toHaveTextContent('Give the reason first.');
        expect(h.rpc.mock.calls.filter(([a]) => a === 'personnel:refuse_sanction')).toEqual([]);
        h.rpc.mockImplementation(async (action: string, payload?: unknown) => {
            if (action === 'personnel:refuse_sanction') throw refused('The court rows wait while Government is off.');
            return lists()(action, payload);
        });
        fireEvent.change(within(row).getByLabelText(/^Why you refuse it/), { target: { value: 'Served already.' } });
        fireEvent.click(within(row).getByRole('button', { name: 'Refuse the removal' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('personnel:refuse_sanction', { sanctionId: 'sa-2', reason: 'Served already.' }));
        expect(await within(owed).findByText('The court rows wait while Government is off.')).toBeInTheDocument();
    });

    it('a removal is its own address: Ban pushes a step, the browser\'s Back finds the list with its search kept', async () => {
        render(<ConsoleWithHistory />);
        await loaded();
        await waitFor(() => expect(window.location.search).toContain('page=people.bans'));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search bans and appeals' }), { target: { value: 'Kestrel' } });
        const owed = screen.getByTestId('owed-removals');
        fireEvent.click(within(owed).getByRole('button', { name: 'Ban Tam Boyle' }));
        await waitFor(() => expect(where()).toBe('admin:people.bans:removal-sa-1'));
        await waitFor(() => expect(window.location.search).toContain('item=removal-sa-1'));
        const p = await panel();
        expect(within(p).getByTestId('ban-carries-removal')).toBeInTheDocument();
        const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
        expect(within(crumbs).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['People', 'Bans & appeals', 'Ban Tam Boyle']);
        expect(screen.queryByRole('group', { name: 'Bans and appeals' })).toBeNull();
        await act(async () => { window.history.back(); });
        await waitFor(() => expect(where()).toBe('admin:people.bans:'));
        expect(screen.queryByTestId('ban-panel')).toBeNull();
        expect(screen.getByRole('group', { name: 'Bans and appeals' })).toBeInTheDocument();
        expect(screen.getByRole('searchbox', { name: 'Search bans and appeals' })).toHaveValue('Kestrel');
    });

    it('a removal\'s address opens on its own, resolved in the owed rows; one the rows do not hold opens nothing and says so', async () => {
        render(<Console item="removal-sa-1" />);
        const p = await panel();
        expect(within(p).getByTestId('ban-carries-removal')).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { level: 1 }).map((x) => x.textContent)).toEqual(['Ban Tam Boyle']);
        fill(p, 'Removed on the finding.', 'tamb');
        fireEvent.click(within(p).getByRole('button', { name: 'Ban Tam Boyle permanently' }));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('ban:place', expect.objectContaining({ targetUserId: TAM, sanctionId: 'sa-1' })));
        cleanup();
        render(<Console item="removal-sa-9" />);
        expect(await screen.findByTestId('removal-gone', undefined, { timeout: 20_000 })).toHaveTextContent('That removal isn’t on the list.');
        expect(screen.queryByTestId('ban-panel')).toBeNull();
        expect(h.rpc.mock.calls.filter(([a, b]) => a === 'ban:place' && (b as { sanctionId?: string }).sanctionId === 'sa-9')).toEqual([]);
    });

    it('A removals read that failed says so, never nothing', async () => {
        h.reads.set('owed_removals', () => { throw new Error('down'); });
        render(<Console />);
        const owed = await screen.findByTestId('owed-removals', undefined, { timeout: 20_000 });
        expect(owed).toHaveTextContent(/Couldn.t read this/);
    });
});

// A judgment's row names it where the server sent its reference (only for a reader of that case).
describe('"Removal recommended by judgment 2026-04"', () => {
    it('a judgment row with its reference names the judgment; one without keeps the unnamed line', async () => {
        h.reads.set('owed_removals', () => ({
            owedRemovals: [
                { sanctionId: 'sa-1', targetUserId: TAM, source: 'hr_case', createdAt: new Date(CANVAS_NOW - 86_400_000).toISOString(), judgmentRef: '2026-09' },
                { sanctionId: 'sa-2', targetUserId: KESTREL, source: 'judgment', createdAt: new Date(CANVAS_NOW - 2 * 86_400_000).toISOString(), judgmentRef: '2026-04' },
                { sanctionId: 'sa-3', targetUserId: KESTREL, source: 'judgment', createdAt: new Date(CANVAS_NOW - 3 * 86_400_000).toISOString() },
            ],
            owedRemovalsCut: false,
        }));
        render(<Console />);
        const owed = await screen.findByTestId('owed-removals', undefined, { timeout: 20_000 });
        expect(owed.querySelector('[data-removal="sa-2"]')).toHaveTextContent('Removal recommended by judgment 2026-04');
        expect(owed.querySelector('[data-removal="sa-3"]')).toHaveTextContent('Recommended by a court judgment');
        expect(owed.querySelector('[data-removal="sa-3"]')).not.toHaveTextContent(/by judgment/);
        expect(owed.querySelector('[data-removal="sa-1"]')).toHaveTextContent('Recommended by a People Ops finding');
        expect(owed.querySelector('[data-removal="sa-1"]')).not.toHaveTextContent(/2026-09/);
    });
});
