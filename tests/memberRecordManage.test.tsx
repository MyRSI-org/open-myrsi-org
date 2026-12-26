import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within, act } from '@testing-library/react';
import { watchDialogCode } from './helpers/watchDialogCode';
import { timeBudget } from './helpers/timeBudget';
import { expectFocusAtPageTop } from './helpers/pageTop';
import { readFileSync } from 'node:fs';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';
import type { PersonnelRecord } from '../types';

// =============================================================================
// The staff tools as a full tab, every control on its OWN permission
// =============================================================================
// AdminUserDetailView is gone; its controls live in the record's Manage tab. What this pins, each as a render of
// the real record with the real ManagePanel.
//   - a block renders ONLY under its permission, and holding one permission never brings another
//     block along (the old page greyed controls out instead — capability disclosed);
//   - the Manage tab is drawn only when the panel has something for this viewer (none without permissions, none
//     when everything the viewer holds is refused on this record);
//   - no reputation control, history or "client ratings" on a member subject (the old
//     ratings list showed the ADMIN's ratings — a dispatcher-forcing bug).
//   - on your own record the controls the server refuses for self are absent (sign out, demote, ban, profile clear);
//   - a save sends only what changed: a notes save never carries the other note (0e — a stripped
//     blank must never overwrite), a standing save only the field edited;
//   - the layout: independent stacks, the notes as one block side by side, the consequences one danger block in a
//     row; nothing in the record scrolls on its own; the member's details are read only once Manage is opened, and a
//     draft survives a look at another tab.

const SUBJECT = 11;
const SELF = 5;

const h = vi.hoisted(() => ({
    permissions: new Set<string>(),
    shift: null as null | Record<string, unknown>,
    updateUserRecord: vi.fn(async (_id: number, _patch: Record<string, unknown>): Promise<void> => undefined),
    updateUserClearance: vi.fn(async (_id: number, _levelId: number | null | undefined, _markers?: number[], _reason?: string): Promise<void> => undefined),
    markers: [] as Array<{ id: number; code: string; name: string }>,
    /** Levels beyond the org's. */
    extraLevels: [] as Array<{ id: number; level: number; name: string }>,
    rpcAction: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => undefined),
    refreshMain: vi.fn(async (): Promise<void> => undefined),
    allUsers: [{ id: 11, name: 'Ann Able' }, { id: 5, name: 'Pilot Five' }],
    features: {} as Record<string, unknown>,
    detail: null as null | Record<string, unknown>,
    confirm: vi.fn(async (_opts: { title: string; message: string }) => true),
    addToast: vi.fn(),
    revokeCommendation: vi.fn(async (_id: number): Promise<void> => undefined),
    revokeCertification: vi.fn(async (_user: number, _cert: number): Promise<void> => undefined),
    hrFails: false,
    governmentOn: true,
    // The Casework block's by-subject read and the platform-ban marker's read, and the People Ops writes.
    caseworkRows: [] as unknown[],
    caseworkUnsure: false,
    /** A second page of cases, read after the first (the cursor): null for one page. */
    caseworkOlder: null as unknown[] | null,
    caseworkCalls: 0,
    platformBan: { banned: false, bannedAt: null, reason: null } as { banned: boolean; bannedAt: string | null; reason: string | null },
    platformBanFails: false,
    peopleOpsAct: vi.fn(async (_action: string, _payload: Record<string, unknown>): Promise<unknown> => ({})),
    openPeopleOps: vi.fn(),
    leaderOf3: null as number | null,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] },
        hasPermission: (p: string) => h.permissions.has(p),
        clearDuty: vi.fn(async () => undefined),
        syncCurrentUserRoles: vi.fn(),
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
const fetchUserDetail = vi.fn(async () => h.detail);
const refreshHR = vi.fn(async (opts?: { onFailed?: () => void }) => { if (h.hrFails) opts?.onFailed?.(); });
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: 1, features: h.features }, fetchUserDetail, rpcAction: h.rpcAction, refreshHR, governmentsFeatureConfig: { enabled: h.governmentOn } }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
const shiftFor = (id: number) => (h.shift && h.shift.userId === id ? h.shift : null);
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: h.allUsers, dutyMode: 'availability', shiftFor,
        units: [{ id: 3, name: '2nd Flight', leaderId: h.leaderOf3 ?? undefined }, { id: 4, name: '3rd Flight' }], ranks: [{ id: 20, name: 'Ensign' }, { id: 21, name: 'Lieutenant' }],
        roles: [{ id: 1, name: 'Client' }, { id: 2, name: 'Member' }], securityClearances: [{ id: 30, level: 1, name: 'Restricted' }, ...h.extraLevels], limitingMarkers: h.markers,
        updateUserRecord: h.updateUserRecord, updateUserClearance: h.updateUserClearance, refreshRoster: h.refreshMain,
        revokeCertification: h.revokeCertification, revokeCommendation: h.revokeCommendation,
    }),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrPositions: [{ id: 7, name: 'Rescue Pilot' }], hrApplicants: [], hrTransfers: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({
        setIsManageSpecializationsModalOpen: vi.fn(), openAwardSingleCertModal: vi.fn(), openAwardSingleCommendModal: vi.fn(),
        openAddConductEntryModal: vi.fn(), openGenericCaseFileModal: vi.fn(), openSecurityVettingModal: vi.fn(),
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
// Manage's Money and kit links navigate (Finances, the Q-Record); their own tests are memberRecordView's.
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openFinances: vi.fn(), openQuartermaster: vi.fn(), openPeopleOps: h.openPeopleOps }) }));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readMemberCasework: async (_memberId: number, _size: number, cursor?: string | null) => {
        h.caseworkCalls += 1;
        if (h.hrFails) throw new Error('member_casework unreadable');
        if (typeof cursor === 'string' && h.caseworkOlder) return { rows: h.caseworkOlder, next: null };
        return { rows: h.caseworkRows, next: h.caseworkOlder ? 'cursor-c' : null, ...(h.caseworkUnsure ? { unsure: true } : {}) };
    },
    readMemberPlatformBan: async () => {
        if (h.platformBanFails) throw new Error('member_platform_ban unreadable');
        return h.platformBan;
    },
    peopleOpsAct: h.peopleOpsAct,
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;
const ManagePanel = (await import('../components/views/personnel/record/ManagePanel')).default;
const { managePermitted, leadsAnyUnit, STAFF_BLOCK_PERMS } = await import('../components/views/personnel/record/manageGates');
const { NO_READABLE_CASES } = await import('../components/views/personnel/record/PeopleOpsManage');
const { DEPARTURE_CONSEQUENCES } = await import('../lib/departureWords');

/** user_detail as the server projects it for this viewer (only the keys Manage reads). */
const DETAIL: Record<string, unknown> = {
    id: SUBJECT, name: 'Ann Able', roleId: 2, rank: { id: 21, name: 'Lieutenant' }, unit: { id: 3, name: '2nd Flight' },
    position: { id: 7, name: 'Rescue Pilot' }, tenureStartDate: null, clearanceLevel: null, limitingMarkers: [],
    adminNotes: 'Watch the fuel logs.', personnelNotes: 'Good in a crisis.', certifications: [], commendations: [], reputation: 900,
};
const ALL_PERMS = (): Set<string> => new Set<string>(Object.values(STAFF_BLOCK_PERMS).flat().concat('user:manage:personnel_notes', 'admin:award:commendation', 'admin:revoke:certification', 'admin:revoke:commendation'));

const withProfile = (r: PersonnelRecord): PersonnelRecord => ({ ...r, profile: { callsign: 'Ghost', intro: 'I fly medical.' } });

/** Once the panel has said what it has, open the Manage tab when the record draws one. */
const openManage = async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const tab = screen.queryByRole('tab', { name: 'Manage' });
    if (tab) fireEvent.click(tab);
    return tab;
};
const renderManage = async (ui: React.ReactElement) => {
    const utils = render(ui);
    await screen.findByRole('heading', { level: 2 });
    await openManage();
    return utils;
};
const renderManagePanel = async (id = SUBJECT, over: Partial<PersonnelRecord> & { isSelf?: boolean } = {}) => {
    const rec = withProfile(recordFor(id, id === SELF ? 'Pilot Five' : 'Ann Able', { conduct: [], ...over }));
    vi.stubGlobal('fetch', vi.fn(recordFetch({ [id]: rec })));
    return renderManage(<MemberRecord userId={id} manage={<ManagePanel />} />);
};
const blocks = () => Array.from(document.querySelectorAll('[data-manage-block]')).map((b) => b.getAttribute('data-manage-block'));

beforeEach(() => {
    h.permissions = new Set();
    h.shift = null;
    h.governmentOn = true;
    h.features = {};
    h.hrFails = false;
    h.detail = { ...DETAIL };
    h.updateUserRecord.mockClear();
    h.rpcAction.mockClear();
    h.refreshMain.mockClear();
    h.confirm.mockClear();
    h.revokeCommendation.mockClear();
    h.revokeCertification.mockReset();
    h.addToast.mockClear();
    fetchUserDetail.mockClear();
    refreshHR.mockClear();
    h.caseworkRows = [];
    h.caseworkUnsure = false;
    h.caseworkOlder = null;
    h.caseworkCalls = 0;
    h.platformBan = { banned: false, bannedAt: null, reason: null };
    h.platformBanFails = false;
    h.peopleOpsAct.mockClear();
    h.openPeopleOps.mockClear();
    h.leaderOf3 = null;
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('Manage — each block on its own permission', () => {
    const cases: [string, string[], string[]][] = [
        ['admin:user:update', ['admin:user:update'], ['Standing', 'Profile', 'Staff notes']],
        ['admin:user:manage_clearance', ['admin:user:manage_clearance'], ['Clearance']],
        ['admin:award:certification', ['admin:award:certification'], ['Awards']],
        ['admin:revoke:commendation', ['admin:revoke:commendation'], ['Awards']],
        ['user:manage:conduct_record', ['user:manage:conduct_record'], ['Conduct']],
        // REVISED: personnel notes save through admin:update_user (admin:user:update), so
        // user:manage:personnel_notes ALONE cannot save them.
        ['user:manage:personnel_notes', ['user:manage:personnel_notes'], []],
        ['user:manage:personnel_notes + admin:user:update', ['user:manage:personnel_notes', 'admin:user:update'], ['Standing', 'Profile', 'Staff notes']],
        // Sign out everywhere and Demote to client sit under Consequences, with Ban from this org.
        ['admin:user:update_role', ['admin:user:update_role'], ['consequences']],
        ['admin:user:ban', ['admin:user:ban'], ['consequences']],
        // Record a departure sits under Consequences on its own permission; Casework on hr:recruiter; Propose a
        // transfer on hr:manager.
        ['personnel:record_departure', ['personnel:record_departure'], ['consequences']],
        ['hr:recruiter', ['hr:recruiter'], ['Casework']],
        ['hr:manager', ['hr:manager'], ['Transfer']],
    ];
    for (const [label, perms, expected] of cases) {
        it(`${label} alone renders exactly ${expected.join(', ') || 'nothing (no Manage tab)'}`, async () => {
            h.permissions = new Set(perms);
            await renderManagePanel();
            if (expected.length === 0) {
                // "Nothing" is only proven once the panel has settled: it reports itself empty and the
                // record draws no Manage tab (a block still loading would otherwise pass as "nothing").
                expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
                await new Promise((r) => setTimeout(r, 20));
            }
            await waitFor(() => expect(blocks().sort()).toEqual([...expected].sort()));
        });
    }

    it('user:manage:personnel_notes without admin:user:update draws no personnel-notes editor', async () => {
        h.permissions = new Set(['user:manage:personnel_notes', 'admin:user:manage_clearance']);
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toContain('Clearance'));
        expect(screen.queryByLabelText('Personnel notes')).toBeNull();
        cleanup();
        h.permissions = new Set(['user:manage:personnel_notes', 'admin:user:update']);
        await renderManagePanel();
        expect(await screen.findByLabelText('Personnel notes')).toBeInTheDocument();
    });

    it('request:dispatch renders Duty only while the member holds a LIVE shift', async () => {
        h.permissions = new Set(['request:dispatch']);
        h.shift = { id: 's', userId: SUBJECT, state: 'available', endsAt: new Date(Date.now() + 3_600_000).toISOString(), endedAt: null, capability: null, channel: null };
        await renderManagePanel();
        expect(blocks()).toEqual(['Duty']);
        cleanup();
        h.shift = null;
        await renderManagePanel();
        expect(blocks()).toEqual([]);
        // Nothing to offer ⇒ no Manage tab at all (hidden, never greyed).
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
    });

    it('casework needs hr:recruiter AND People Ops on; it reads the cases about this member (member_casework), never the v15 bundle', async () => {
        h.permissions = new Set(['hr:recruiter']);
        h.features = { hr: { enabled: false } };
        await renderManagePanel();
        expect(blocks()).toEqual([]);
        expect(h.caseworkCalls).toBe(0);
        cleanup();
        h.features = {};
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toEqual(['Casework']));
        // Readable rows only (a withheld case is never counted): an empty list says what it knows.
        expect(await screen.findByText(NO_READABLE_CASES)).toBeInTheDocument();
        expect(h.caseworkCalls).toBe(1);
        expect(refreshHR).not.toHaveBeenCalled();
    });

    it('a case in Casework opens its file at its address; Open a case names this member as the subject', async () => {
        h.permissions = new Set(['hr:recruiter']);
        h.caseworkRows = [{
            id: '11111111-1111-4111-8111-111111111111', withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'restricted',
            subject: { userId: SUBJECT, name: 'Ann Able', handle: null }, ladderStage: 'reported', stageId: null, ownerId: null, outcome: null,
            createdAt: '2026-09-01T00:00:00Z', stageDueAt: null, overdue: false,
        }];
        await renderManagePanel();
        const casework = await waitFor(() => { const el = document.querySelector('[data-manage-block="Casework"]'); if (!el) throw new Error('no casework'); return el as HTMLElement; });
        fireEvent.click(await within(casework).findByRole('button', { name: /Conduct · Reported/ }));
        expect(h.openPeopleOps).toHaveBeenCalledWith(null, { caseId: '11111111-1111-4111-8111-111111111111' });
        fireEvent.click(within(casework).getByRole('button', { name: 'Open a case' }));
        expect((await screen.findByTestId('people-open-case-subject')).querySelector('input[type="radio"]:checked')).toHaveAttribute('value', String(SUBJECT));
        // The record's sheet offers Vetting beside Conduct (the org's levels passed).
        expect(within(screen.getByTestId('people-open-case-kind')).getByRole('radio', { name: 'Vetting' })).toBeInTheDocument();
    });

    it('Older in Casework takes the focus to the top of the new page, never left on the Pager at its foot', async () => {
        h.permissions = new Set(['hr:recruiter']);
        const kase = (id: string, kind: string) => ({
            id, withheld: false, level: 'full', canWrite: true, kind, tier: 'restricted',
            subject: { userId: SUBJECT, name: 'Ann Able', handle: null }, ladderStage: 'reported', stageId: null, ownerId: null, outcome: null,
            createdAt: '2026-09-01T00:00:00Z', stageDueAt: null, overdue: false,
        });
        h.caseworkRows = [kase('11111111-1111-4111-8111-111111111111', 'conduct')];
        h.caseworkOlder = [kase('22222222-2222-4222-8222-222222222222', 'conduct')];
        await renderManagePanel();
        const casework = await waitFor(() => { const el = document.querySelector('[data-manage-block="Casework"]'); if (!el) throw new Error('no casework'); return el as HTMLElement; });
        const pager = await within(casework).findByRole('navigation', { name: 'Casework pages' });
        await act(async () => { fireEvent.click(within(pager).getByRole('button', { name: 'Older' })); });
        await waitFor(() => expect(pager).toHaveTextContent('Page 2'));
        expectFocusAtPageTop(within(casework).getByTestId('manage-casework'), 'Casework, page 2');
    });

    it('the role select is inside Standing only with admin:user:update_role as well', async () => {
        h.permissions = new Set(['admin:user:update']);
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toContain('Standing'));
        expect(screen.queryByLabelText('Role')).toBeNull();
        cleanup();
        h.permissions = new Set(['admin:user:update', 'admin:user:update_role']);
        await renderManagePanel();
        expect(await screen.findByLabelText('Role')).toBeInTheDocument();
    });

    it('no reputation control, history or client ratings for a member subject, whatever the viewer holds', async () => {
        h.permissions = new Set(Object.values(STAFF_BLOCK_PERMS).flat());
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toContain('Standing'));
        expect(document.body.textContent).not.toMatch(/reputation|rating/i);
        expect(document.body.textContent).not.toContain('900');
    });

    it('on your own record the controls the server refuses for self are absent (clear duty, remove a field, sign out)', async () => {
        h.permissions = new Set(Object.values(STAFF_BLOCK_PERMS).flat());
        h.shift = { id: 's', userId: SELF, state: 'available', endsAt: new Date(Date.now() + 3_600_000).toISOString(), endedAt: null, capability: null, channel: null };
        await renderManagePanel(SELF, { isSelf: true });
        await waitFor(() => expect(blocks()).toContain('Standing'));
        expect(blocks()).not.toContain('Duty');
        expect(blocks()).not.toContain('Profile');
        expect(blocks()).not.toContain('consequences');
    });

    it('on your own record the rank and the staff notes are someone else\'s (lib/ownRecord.ts); an admin has them, and so does an officer on anyone else', async () => {
        const officer = ['admin:user:update', 'user:manage:personnel_notes'];
        const seen = () => [screen.queryByLabelText('Rank') !== null, screen.queryByLabelText('Unit') !== null, blocks().some((b) => /notes/i.test(b ?? ''))];
        const draw = async (permissions: string[], id: number, isSelf: boolean) => {
            h.permissions = new Set(permissions);
            await renderManagePanel(id, { isSelf });
            await screen.findByLabelText('Unit');
            const got = seen();
            cleanup();
            return got;
        };
        expect(await draw(officer, SELF, true)).toEqual([false, true, false]);
        expect(await draw([...officer, 'admin:config:roles'], SELF, true)).toEqual([true, true, true]);
        expect(await draw(officer, SUBJECT, false)).toEqual([true, true, true]);
    });

    it('neither award is offered on your own record; another member\'s has both', async () => {
        h.permissions = new Set(['admin:award:commendation', 'admin:award:certification', 'admin:user:update']);
        await renderManagePanel(SUBJECT);
        expect(await screen.findByRole('button', { name: 'Award commendation' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Award certification' })).toBeInTheDocument();
        cleanup();
        await renderManagePanel(SELF, { isSelf: true });
        await waitFor(() => expect(blocks()).toContain('Standing'));
        expect(screen.queryByRole('button', { name: 'Award certification' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Award commendation' })).toBeNull();
    });

    it("the awards and the conduct entry start their dialog's code when about to be pressed", async () => {
        h.permissions = new Set(['admin:award:commendation', 'admin:award:certification', 'admin:user:update', 'user:manage:conduct_record']);
        const started = watchDialogCode();
        await renderManagePanel(SUBJECT);
        fireEvent.pointerDown(await screen.findByRole('button', { name: 'Award certification' }));
        fireEvent.focus(screen.getByRole('button', { name: 'Award commendation' }));
        fireEvent.pointerDown(await screen.findByRole('button', { name: 'Add conduct entry' }));
        expect(started).toEqual(['award-cert', 'award-commend', 'conduct']);
    });

    it('with only that permission, your own record draws no Awards block at all', async () => {
        h.permissions = new Set(['admin:award:commendation', 'admin:user:update']);
        await renderManagePanel(SELF, { isSelf: true });
        await waitFor(() => expect(blocks()).toContain('Standing'));
        expect(blocks()).not.toContain('Awards');
    });

    it('From offices is admin:config:roles’ alone, and never on your own record (that is the record’s own From your offices)', async () => {
        h.permissions = new Set(['admin:config:roles']);
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toContain('office-grants'));
        cleanup();
        // Never while Government is off (no office gives anything then), so admin:config:roles alone draws none.
        h.governmentOn = false;
        await renderManagePanel();
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(blocks()).not.toContain('office-grants');
        h.governmentOn = true;
        cleanup();
        h.permissions = new Set(Object.values(STAFF_BLOCK_PERMS).flat().filter((p) => p !== 'admin:config:roles'));
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toContain('Standing'));
        expect(blocks()).not.toContain('office-grants');
        cleanup();
        h.permissions = new Set(Object.values(STAFF_BLOCK_PERMS).flat());
        await renderManagePanel(SELF, { isSelf: true });
        await waitFor(() => expect(blocks()).toContain('Standing'));
        expect(blocks()).not.toContain('office-grants');
    });

    it('managePermitted: no staff permission ⇒ no Manage panel at all; any one ⇒ one', () => {
        expect(managePermitted(() => false)).toBe(false);
        expect(managePermitted((p) => p === 'user:toggle_duty' || p === 'hr:view' || p === 'user:view:roster')).toBe(false);
        for (const perm of Object.values(STAFF_BLOCK_PERMS).flat()) expect(managePermitted((p) => p === perm), perm).toBe(true);
    });
});

describe('Manage — a save sends only what changed', () => {
    it('a note saves itself on leaving the box, sending only its own key, once, with no toast', async () => {
        h.permissions = new Set(['user:manage:personnel_notes', 'admin:user:update']);
        await renderManagePanel();
        const notes = await screen.findByLabelText('Personnel notes');
        fireEvent.change(notes, { target: { value: 'Good in a crisis. Steady.' } });
        expect(h.updateUserRecord).not.toHaveBeenCalled();
        fireEvent.blur(notes);
        // At once, not on the pause.
        expect(h.updateUserRecord).toHaveBeenCalledTimes(1);
        expect(h.updateUserRecord).toHaveBeenCalledWith(SUBJECT, { personnelNotes: 'Good in a crisis. Steady.' });
        await waitFor(() => expect(within(notes.closest('[data-note]') as HTMLElement).getByRole('status')).toHaveTextContent('Saved just now'));
        expect(h.addToast).not.toHaveBeenCalled();
        fireEvent.blur(notes);
        expect(h.updateUserRecord).toHaveBeenCalledTimes(1);
    });

    it('a note sends after a pause of 800 ms without leaving the box', async () => {
        h.permissions = new Set(['admin:user:update']);
        await renderManagePanel();
        const notes = await screen.findByLabelText('Admin notes');
        fireEvent.change(notes, { target: { value: 'Watch the fuel logs. And the cargo.' } });
        await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
        expect(h.updateUserRecord).not.toHaveBeenCalled();
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledWith(SUBJECT, { adminNotes: 'Watch the fuel logs. And the cargo.' }), { timeout: 2000 });
        expect(h.updateUserRecord).toHaveBeenCalledTimes(1);
    });

    it("a refused note keeps the words, says the server's and offers Try again", async () => {
        h.permissions = new Set(['admin:user:update']);
        h.updateUserRecord.mockImplementationOnce(async () => { throw new Error('Notes are too long.'); });
        await renderManagePanel();
        const notes = await screen.findByLabelText('Admin notes');
        fireEvent.change(notes, { target: { value: 'Draft.' } });
        fireEvent.blur(notes);
        const block = notes.closest('[data-note]') as HTMLElement;
        await waitFor(() => expect(within(block).getByRole('alert')).toHaveTextContent('Not saved. Notes are too long.'));
        expect(notes).toHaveValue('Draft.');
        expect(h.addToast).not.toHaveBeenCalled();
        fireEvent.click(within(block).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledTimes(2));
        expect(h.updateUserRecord).toHaveBeenLastCalledWith(SUBJECT, { adminNotes: 'Draft.' });
    });

    it('notes have no Save; standing still sends nothing until its Save', async () => {
        h.permissions = new Set(['user:manage:personnel_notes', 'admin:user:update']);
        await renderManagePanel();
        await screen.findByLabelText('Personnel notes');
        expect(screen.queryByRole('button', { name: /save (personnel|admin) notes/i })).toBeNull();
        const standing = await waitFor(() => {
            const el = document.querySelector('[data-manage-block="Standing"]:not([aria-busy])');
            if (!el) throw new Error('no standing');
            return el as HTMLElement;
        });
        const rank = within(standing).getByLabelText('Rank');
        fireEvent.change(rank, { target: { value: '20' } });
        fireEvent.blur(rank);
        fireEvent.change(within(standing).getByLabelText(/Reason for the rank change/), { target: { value: 'Steady.' } });
        await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
        expect(h.updateUserRecord).not.toHaveBeenCalled();
        fireEvent.click(within(standing).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledTimes(1));
    });

    it('a standing save sends only the field edited', async () => {
        h.permissions = new Set(['admin:user:update']);
        await renderManagePanel();
        const standing = await waitFor(() => {
            const el = document.querySelector('[data-manage-block="Standing"]:not([aria-busy])');
            if (!el) throw new Error('no standing');
            return el as HTMLElement;
        });
        fireEvent.change(within(standing).getByLabelText('Unit'), { target: { value: '4' } });
        fireEvent.click(within(standing).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledTimes(1));
        expect(h.updateUserRecord).toHaveBeenCalledWith(SUBJECT, { unitId: 4 });
    });

    it('removing a profile field asks, then clears through personnel:clear_profile_field and nothing else', async () => {
        h.permissions = new Set(['admin:user:update']);
        await renderManagePanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Remove callsign' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('personnel:clear_profile_field', { targetUserId: SUBJECT, field: 'callsign' }));
        expect(h.updateUserRecord).not.toHaveBeenCalled();
    });

    it('the intro is removed as the "about line", the word the member reads everywhere else', async () => {
        h.permissions = new Set(['admin:user:update']);
        await renderManagePanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Remove about line' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('personnel:clear_profile_field', { targetUserId: SUBJECT, field: 'intro' }));
    });
});

// 066: a rank change is an attributed act with a reason. Standing asks for it while the rank moves, requires it from one
// rank to another, counts it to 500 characters and refuses a save without it in the server's own words.
describe('Manage — a rank change says why', () => {
    const standingBlock = () => waitFor(() => {
        const el = document.querySelector('[data-manage-block="Standing"]:not([aria-busy])');
        if (!el) throw new Error('no standing');
        return el as HTMLElement;
    });
    const reasonBox = (standing: HTMLElement) => within(standing).queryByLabelText(/Reason for the rank change/);
    afterEach(() => { h.updateUserRecord.mockImplementation(async () => undefined); });

    it('rank to rank: asked, required and counted; a save without it is refused in words and sends nothing; with it, the reason goes trimmed', async () => {
        h.permissions = new Set(['admin:user:update']);
        await renderManagePanel();
        const standing = await standingBlock();
        expect(reasonBox(standing)).toBeNull();
        fireEvent.change(within(standing).getByLabelText('Rank'), { target: { value: '20' } });
        const reason = reasonBox(standing) as HTMLElement;
        expect(reason).toBeRequired();
        expect(reason).toHaveAttribute('maxLength', '500');
        expect(within(standing).getByTestId('rank-reason-count')).toHaveTextContent('0 / 500');
        // One line under the field says who reads it, and the field is described by it.
        expect(reason).toHaveAccessibleDescription('Only the member and the officers who keep conduct records can read this.');
        fireEvent.click(within(standing).getByRole('button', { name: 'Save' }));
        expect(await within(standing).findByRole('alert')).toHaveTextContent('Give a reason for the rank change.');
        expect(h.updateUserRecord).not.toHaveBeenCalled();
        fireEvent.change(reason, { target: { value: '  Led the convoy home.  ' } });
        expect(within(standing).getByTestId('rank-reason-count')).toHaveTextContent('24 / 500');
        expect(within(standing).queryByRole('alert')).toBeNull();
        fireEvent.click(within(standing).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledWith(SUBJECT, { rankId: 20, rankReason: 'Led the convoy home.' }));
    });

    it('the rank put back takes the reason away; a move to no rank asks for one but does not require it', async () => {
        h.permissions = new Set(['admin:user:update']);
        await renderManagePanel();
        const standing = await standingBlock();
        fireEvent.change(within(standing).getByLabelText('Rank'), { target: { value: '20' } });
        expect(reasonBox(standing)).not.toBeNull();
        fireEvent.change(within(standing).getByLabelText('Rank'), { target: { value: '21' } });
        expect(reasonBox(standing)).toBeNull();
        fireEvent.change(within(standing).getByLabelText('Rank'), { target: { value: '' } });
        expect(reasonBox(standing)).not.toBeRequired();
        fireEvent.click(within(standing).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledWith(SUBJECT, { rankId: null }));
    });

    it('a first rank may carry a reason and is saved without one', async () => {
        h.permissions = new Set(['admin:user:update']);
        h.detail = { ...DETAIL, rank: null };
        await renderManagePanel();
        const standing = await standingBlock();
        fireEvent.change(within(standing).getByLabelText('Rank'), { target: { value: '20' } });
        expect(reasonBox(standing)).not.toBeRequired();
        fireEvent.click(within(standing).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledWith(SUBJECT, { rankId: 20 }));
    });

    it("the server's refusal lands on the reason in its own words, never a generic toast", async () => {
        h.permissions = new Set(['admin:user:update']);
        h.updateUserRecord.mockImplementation(async () => { throw new Error('Keep the reason to 500 characters.'); });
        await renderManagePanel();
        const standing = await standingBlock();
        fireEvent.change(within(standing).getByLabelText('Rank'), { target: { value: '20' } });
        fireEvent.change(reasonBox(standing) as HTMLElement, { target: { value: 'Promoted.' } });
        fireEvent.click(within(standing).getByRole('button', { name: 'Save' }));
        expect(await within(standing).findByRole('alert')).toHaveTextContent('Keep the reason to 500 characters.');
        expect(h.addToast).not.toHaveBeenCalledWith('Not saved', null, '', expect.anything());
    });
});

// =============================================================================
// Saving one block keeps every other block's unsaved draft
// =============================================================================
// Each block used to reset its WHOLE form whenever the member object changed identity, and every
// save re-reads the member (a fresh object): typing an admin note and then saving the personnel
// notes lost the admin note, and a Clearance save wiped a half-edited Standing. The server is
// modelled honestly here: each read of user_detail is a NEW object, carrying what was saved.
describe('Manage — a save in one block never wipes another block\'s draft', () => {
    beforeEach(() => {
        fetchUserDetail.mockImplementation(async () => ({ ...h.detail }));
        h.updateUserRecord.mockImplementation(async (_id: number, patch: Record<string, unknown>) => {
            h.detail = { ...h.detail, ...patch };
        });
        h.updateUserClearance.mockImplementation(async (_id: number, levelId: number | null | undefined) => {
            if (levelId === undefined) return; // no level sent: the level is not changed
            h.detail = { ...h.detail, clearanceLevel: levelId === null ? null : { id: levelId, level: 1, name: 'Restricted' } };
        });
    });
    afterEach(() => {
        fetchUserDetail.mockImplementation(async () => h.detail);
        h.updateUserRecord.mockImplementation(async () => undefined);
        h.updateUserClearance.mockImplementation(async () => undefined);
    });

    it('an unsaved admin note survives the personnel note saving itself, and then saves on its own', async () => {
        h.permissions = new Set(['user:manage:personnel_notes', 'admin:user:update']);
        await renderManagePanel();
        const admin = await screen.findByLabelText('Admin notes');
        fireEvent.change(admin, { target: { value: 'Draft: check the fuel logs again.' } });
        const personnel = screen.getByLabelText('Personnel notes');
        fireEvent.change(personnel, { target: { value: 'Steady under pressure.' } });
        const reads = fetchUserDetail.mock.calls.length;
        fireEvent.blur(personnel);
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledWith(SUBJECT, { personnelNotes: 'Steady under pressure.' }));
        // The member is read again after the save (a new object) ...
        await waitFor(() => expect(fetchUserDetail.mock.calls.length).toBeGreaterThan(reads));
        // ... and the other note's draft is still there, then goes on its own pause, alone.
        expect(screen.getByLabelText('Admin notes')).toHaveValue('Draft: check the fuel logs again.');
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledWith(SUBJECT, { adminNotes: 'Draft: check the fuel logs again.' }), { timeout: 2000 });
        expect(h.updateUserRecord).toHaveBeenCalledTimes(2);
    });

    it('a half-edited standing survives a clearance save', async () => {
        h.permissions = new Set(['admin:user:update', 'admin:user:manage_clearance']);
        await renderManagePanel();
        const standing = await waitFor(() => {
            const el = document.querySelector('[data-manage-block="Standing"]:not([aria-busy])');
            if (!el) throw new Error('no standing');
            return el as HTMLElement;
        });
        fireEvent.change(within(standing).getByLabelText('Rank'), { target: { value: '20' } });
        const clearance = document.querySelector('[data-manage-block="Clearance"]:not([aria-busy])') as HTMLElement;
        fireEvent.change(within(clearance).getByLabelText('Level'), { target: { value: '30' } });
        const reads = fetchUserDetail.mock.calls.length;
        fireEvent.click(within(clearance).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.updateUserClearance).toHaveBeenCalledWith(SUBJECT, 30, [], undefined));
        await waitFor(() => expect(fetchUserDetail.mock.calls.length).toBeGreaterThan(reads));
        await waitFor(() => expect(within(clearance).queryByRole('button', { name: 'Save' })).toBeNull());
        expect(within(standing).getByLabelText('Rank')).toHaveValue('20');
        expect(within(standing).getByRole('button', { name: 'Save' })).toBeInTheDocument();
        expect(h.updateUserRecord).not.toHaveBeenCalled();
    });
});

// The select shows the level the member READS, so a save never sends it back unasked; a marker edit sends no level, and
// the level shown goes only with a reason (the renewal).
describe('Manage — the Clearance block sends the level only when it changed or a reason came', () => {
    afterEach(() => { h.markers.length = 0; });
    const clearanceBlock = () => waitFor(() => {
        const el = document.querySelector('[data-manage-block="Clearance"]:not([aria-busy])');
        if (!el) throw new Error('no clearance');
        return el as HTMLElement;
    });
    it('a marker edit sends no level', async () => {
        h.permissions = new Set(['admin:user:manage_clearance']);
        h.markers.push({ id: 8, code: 'NF', name: 'No foreign' });
        h.detail = { ...h.detail, clearanceLevel: { id: 30, level: 1, name: 'Restricted' } };
        await renderManagePanel();
        const block = await clearanceBlock();
        fireEvent.click(within(block).getByRole('button', { name: 'NF' }));
        fireEvent.click(within(block).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.updateUserClearance).toHaveBeenCalledWith(SUBJECT, undefined, [8], undefined));
    });
    it('the level shown with a reason is sent, with the reason (a renewal)', async () => {
        h.permissions = new Set(['admin:user:manage_clearance']);
        h.detail = { ...h.detail, clearanceLevel: { id: 30, level: 1, name: 'Restricted' } };
        await renderManagePanel();
        const block = await clearanceBlock();
        expect(within(block).queryByRole('button', { name: 'Save' })).toBeNull();
        fireEvent.change(within(block).getByLabelText('Reason'), { target: { value: '  Reviewed: still needed.  ' } });
        fireEvent.click(within(block).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.updateUserClearance).toHaveBeenCalledWith(SUBJECT, 30, [], 'Reviewed: still needed.'));
    });
    it('a Client (by the Client role id) is offered no level at 4 or above, and the field says why (owner, 2026-11-22)', async () => {
        h.permissions = new Set(['admin:user:manage_clearance']);
        h.extraLevels.push({ id: 34, level: 4, name: 'Secret' });
        try {
            const levels = (block: HTMLElement) => Array.from((within(block).getByLabelText('Level') as HTMLSelectElement).options).map((o) => o.textContent);
            h.detail = { ...h.detail, roleId: 2 };
            await renderManagePanel();
            expect(levels(await clearanceBlock())).toEqual(['No clearance', 'L1 · Restricted', 'L4 · Secret']);
            expect(screen.queryByText("A Client can't hold clearance level 4 or above.")).toBeNull();
            cleanup();
            h.detail = { ...h.detail, roleId: 1 };
            await renderManagePanel();
            const block = await clearanceBlock();
            expect(levels(block)).toEqual(['No clearance', 'L1 · Restricted']);
            expect(within(block).getByText("A Client can't hold clearance level 4 or above.")).toBeInTheDocument();
        } finally {
            h.extraLevels.length = 0;
        }
    });
});

// An owed clearance grant sends its writers to this record, so the Clearance block shows the level the vetting granted and
// sets exactly it (admin:write_owed_clearance), never a level the writer did not see.
describe('Manage — an owed clearance grant: the level owed, and its Set', () => {
    const clearanceBlock = () => waitFor(() => {
        const el = document.querySelector('[data-manage-block="Clearance"]:not([aria-busy])');
        if (!el) throw new Error('no clearance');
        return el as HTMLElement;
    });
    const owed = (data: { level: { id: number; name: string } | null; held: boolean; mayGrant: boolean }) => ({ owedClearance: { state: 'ok' as const, data } });
    it('says the level the vetting granted; Set clearance sends exactly that level, then the record and the bell read again', async () => {
        h.permissions = new Set(['admin:user:manage_clearance']);
        h.updateUserClearance.mockClear();
        await renderManagePanel(SUBJECT, owed({ level: { id: 34, name: 'L4 · Secret' }, held: false, mayGrant: true }));
        const block = await clearanceBlock();
        expect(within(block).getByText('Their vetting granted L4 · Secret.')).toBeInTheDocument();
        h.rpcAction.mockResolvedValueOnce({ success: true, data: { wrote: 'set', changed: 1 } });
        fireEvent.click(within(block).getByRole('button', { name: 'Set clearance' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('admin:write_owed_clearance', { targetUserId: SUBJECT, levelId: 34 }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Clearance set.', null, '', { variant: 'success' }));
        expect(h.refreshMain).toHaveBeenCalled();
        expect(h.updateUserClearance).not.toHaveBeenCalled();
    });

    it('a member who already holds it: said, and Close closes the owed row', async () => {
        h.permissions = new Set(['admin:user:manage_clearance']);
        await renderManagePanel(SUBJECT, owed({ level: { id: 34, name: 'L4 · Secret' }, held: true, mayGrant: true }));
        const block = await clearanceBlock();
        expect(within(block).getByText('They already hold L4 · Secret.')).toBeInTheDocument();
        h.rpcAction.mockResolvedValueOnce({ success: true, data: { wrote: 'held', changed: 0 } });
        fireEvent.click(within(block).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Closed. They already hold it.', null, '', { variant: 'success' }));
    });

    it("a level above the writer's own clearance: said, and no act offered; the server's refusal is said in its words", async () => {
        h.permissions = new Set(['admin:user:manage_clearance']);
        await renderManagePanel(SUBJECT, owed({ level: { id: 34, name: 'L4 · Secret' }, held: false, mayGrant: false }));
        const block = await clearanceBlock();
        expect(within(block).getByText('Their vetting granted L4 · Secret. It is above your own clearance, so you cannot set it.')).toBeInTheDocument();
        expect(within(block).queryByRole('button', { name: 'Set clearance' })).toBeNull();
        cleanup();
        await renderManagePanel(SUBJECT, owed({ level: { id: 34, name: 'L4 · Secret' }, held: false, mayGrant: true }));
        h.rpcAction.mockRejectedValueOnce(Object.assign(new Error('Refused (ref: r1)'), { body: { message: 'The level owed has changed. Look again.' } }));
        fireEvent.click(within(await clearanceBlock()).getByRole('button', { name: 'Set clearance' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Not set', null, '', { variant: 'error', description: 'The level owed has changed. Look again.' }));
    });

    it('a level that could not be found asks for it by hand; a read that could not be told says so; none owed, no line', async () => {
        h.permissions = new Set(['admin:user:manage_clearance']);
        await renderManagePanel(SUBJECT, owed({ level: null, held: false, mayGrant: false }));
        expect(within(await clearanceBlock()).getByText("A vetting was granted, but its level couldn't be found. Set it here.")).toBeInTheDocument();
        cleanup();
        await renderManagePanel(SUBJECT, { owedClearance: { state: 'unavailable' } });
        expect(within(await clearanceBlock()).getByText("Couldn't check for an owed clearance.")).toBeInTheDocument();
        cleanup();
        await renderManagePanel();
        expect((await clearanceBlock()).querySelector('[data-owed-clearance]')).toBeNull();
    });
});

describe('Manage — a profile that could not be read', () => {
    it('says so in the Profile block with Try again, never an absent block', async () => {
        h.permissions = new Set(['admin:user:update']);
        const rec = { ...recordFor(SUBJECT, 'Ann Able', { conduct: [] }), profile: null, profileUnavailable: true as const };
        const calls: string[] = [];
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [SUBJECT]: rec }, calls)));
        await renderManage(<MemberRecord userId={SUBJECT} manage={<ManagePanel />} />);
        await screen.findByRole('heading', { level: 2 });
        const block = await waitFor(() => {
            const el = document.querySelector('[data-manage-block="Profile"]');
            if (!el) throw new Error('no profile block');
            return el as HTMLElement;
        });
        expect(within(block).getByText("Couldn't read this section.")).toBeInTheDocument();
        expect(within(block).queryByRole('button', { name: /remove/i })).toBeNull();
        const before = calls.length;
        fireEvent.click(within(block).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(calls.length).toBe(before + 1));
    });
});

// Fold 3: the notes say who reads them, and withdrawing a commendation says it leaves a line in
// the member's history.
describe('Manage — the notes and the withdrawal say what the member will see', () => {
    it('Admin notes are described "Staff only."; Personnel notes "The member reads these on their record."', async () => {
        h.permissions = new Set(['user:manage:personnel_notes', 'admin:user:update']);
        await renderManagePanel();
        expect(await screen.findByLabelText('Admin notes')).toHaveAccessibleDescription('Staff only.');
        expect(screen.getByLabelText('Personnel notes')).toHaveAccessibleDescription('The member reads these on their record.');
    });

    // The award leaves its list at once, while the write is out; the record and the roster are read again (forced) once it
    // lands, and nothing waits on that read.
    it('revoking a commendation asks with the withdrawal words, then leaves the list at once and reads the roster again after the write', async () => {
        h.permissions = new Set(['admin:revoke:commendation']);
        let settle: () => void = () => {};
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'admin:revoke_commendation') await new Promise<void>((r) => { settle = r; });
            return undefined;
        });
        await renderManagePanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Revoke Recovery under fire' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('admin:revoke_commendation', { awardedCommendationId: 2 }));
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.confirm.mock.calls[0][0]).toMatchObject({
            title: 'Revoke Recovery under fire?',
            message: 'It comes off their record and they are told. Their history shows you withdrew it.',
        });
        // Gone before the server answers.
        expect(screen.queryByRole('button', { name: 'Revoke Recovery under fire' })).toBeNull();
        expect(h.refreshMain).not.toHaveBeenCalled();
        await act(async () => { settle(); });
        await waitFor(() => expect(h.refreshMain).toHaveBeenCalledTimes(1));
        expect(h.addToast).not.toHaveBeenCalled();
        h.rpcAction.mockImplementation(async () => undefined);
    });

    // The revoke dialog says the line a withdrawn certificate leaves (dated, attributed, no reason, the member told) and
    // asks for no words (the server takes none); a refusal puts the row back with the server's words in it.
    it("revoking a certificate says the line it leaves, asks no reason, and a refusal puts the row back in the server's words", async () => {
        h.permissions = new Set(['admin:revoke:certification']);
        h.rpcAction.mockImplementation(async (action: string) => {
            if (action === 'admin:revoke_certification') throw new Error('Certification does not belong to this organization.');
            return undefined;
        });
        await renderManagePanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Revoke Combat medic' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('admin:revoke_certification', { targetUserId: SUBJECT, certificationId: 1 }));
        expect(h.confirm.mock.calls[0][0]).toMatchObject({
            title: 'Revoke Combat medic?',
            message: 'It comes off their record and they are told. Their history shows you withdrew it.',
        });
        expect(h.confirm.mock.calls[0][0]).not.toHaveProperty('input');
        const row = (await screen.findByRole('button', { name: 'Revoke Combat medic' })).closest('li') as HTMLElement;
        await waitFor(() => expect(within(row).getByRole('alert')).toHaveTextContent('Certification does not belong to this organization.'));
        expect(h.addToast).not.toHaveBeenCalled();
        h.rpcAction.mockImplementation(async () => undefined);
    });
});

// Fold 2: withdrawing a conduct entry from Manage reads the record again, so the Conduct card and Manage's own list drop it (the server
// emits nothing for a conduct write).
describe('Manage — a conduct withdrawal refreshes the record', () => {
    it('the entry goes, and the record is read again', async () => {
        h.permissions = new Set(['user:manage:conduct_record']);
        const rec = withProfile(recordFor(SUBJECT, 'Ann Able', {
            conduct: [{ id: 41, type: 'Warning' as never, reason: 'Late to the muster.', createdAt: '2026-08-01T00:00:00Z', enteredBy: null }],
        }));
        const calls: string[] = [];
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [SUBJECT]: rec }, calls)));
        await renderManage(<MemberRecord userId={SUBJECT} manage={<ManagePanel />} />);
        await screen.findByRole('heading', { level: 2 });
        const reads = () => calls.filter((u) => u.includes('personnel_record')).length;
        const before = reads();
        fireEvent.click(await screen.findByRole('button', { name: 'Withdraw conduct entry: Warning' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('admin:withdraw_conduct_entry', { entryId: 41 }));
        await waitFor(() => expect(reads()).toBe(before + 1));
    });

    it('on your own record the entry is read and no withdrawal is offered, with a line saying who can', async () => {
        h.permissions = new Set(['user:manage:conduct_record']);
        const conduct = [{ id: 41, type: 'Warning' as never, reason: 'Late to the muster.', createdAt: '2026-08-01T00:00:00Z', enteredBy: null }];
        await renderManagePanel(SELF, { isSelf: true, conduct });
        expect(await screen.findByText('Warning · Late to the muster.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Withdraw conduct entry/ })).toBeNull();
        expect(screen.getByTestId('conduct-own')).toHaveTextContent('Someone else must withdraw an entry on your own record.');
        cleanup();
        h.permissions = new Set(['user:manage:conduct_record', 'admin:config:roles']);
        await renderManagePanel(SELF, { isSelf: true, conduct });
        expect(await screen.findByRole('button', { name: 'Withdraw conduct entry: Warning' })).toBeInTheDocument();
        expect(screen.queryByTestId('conduct-own')).toBeNull();
    });
});

// The acts that change what a person can do sit under CONSEQUENCES, each with its consequence said before the
// click, in true words; and each on its own permission (hidden, never greyed).
describe('Manage — Consequences', () => {
    const consequence = () => document.querySelector('[data-manage-block="consequences"]') as HTMLElement | null;

    it.each([
        ['admin:user:update_role', ['Sign out everywhere', 'Demote to client']],
        ['admin:user:ban', ['Ban from this org']],
    ])('%s alone draws exactly its own acts', async (perm, acts) => {
        h.permissions = new Set([perm]);
        await renderManagePanel();
        await waitFor(() => expect(consequence()).not.toBeNull());
        const buttons = within(consequence() as HTMLElement).getAllByRole('button').map((b) => b.textContent);
        expect(buttons).toEqual(acts);
    });

    it('says what each act does before it is pressed — no session count, and a demote keeps rank, unit and records', async () => {
        h.permissions = new Set(['admin:user:update_role', 'admin:user:ban']);
        await renderManagePanel();
        const block = await waitFor(() => consequence() as HTMLElement);
        expect(block).toHaveTextContent('Every session they have ends now, and alerts stop on their devices. They can sign straight back in, then turn alerts on again.');
        expect(block).toHaveTextContent('Their permission set becomes Client. Rank, unit and records stay.');
        expect(block).toHaveTextContent("They're locked out at once and see your reason. They can appeal once.");
        expect(block.textContent).not.toMatch(/\d+ active session|re-verify|removes rank|typed reason/i);
    });

    it('Demote to client writes the role alone, for this one member, and the console opens their client record', async () => {
        h.permissions = new Set(['admin:user:update_role']);
        h.rpcAction.mockImplementation(async (action: string) => (action === 'admin:bulk_demote_to_client' ? { updated: 1, total: 1, skipped: 0 } : undefined) as never);
        const onDemoted = vi.fn();
        const rec = withProfile(recordFor(SUBJECT, 'Ann Able', { conduct: [] }));
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [SUBJECT]: rec })));
        await renderManage(<MemberRecord userId={SUBJECT} manage={<ManagePanel onDemoted={onDemoted} />} />);
        await screen.findByRole('heading', { level: 2 });
        fireEvent.click(await screen.findByRole('button', { name: 'Demote to client' }));
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('admin:bulk_demote_to_client', { targetUserIds: [SUBJECT] }));
        expect(h.confirm.mock.calls.at(-1)?.[0]).toMatchObject({ message: 'Their permission set becomes Client. Rank, unit and records stay.' });
        await waitFor(() => expect(onDemoted).toHaveBeenCalledWith(SUBJECT));
        // The role write alone: no standing patch rides along (the Standing block's role picker clears rank and unit; this does not).
        expect(h.updateUserRecord).not.toHaveBeenCalled();
        h.rpcAction.mockReset();
        h.rpcAction.mockImplementation(async () => undefined);
    });

    it('a demote the server skipped is said in words, and nothing moves', async () => {
        h.permissions = new Set(['admin:user:update_role']);
        h.rpcAction.mockImplementation(async (action: string) => (action === 'admin:bulk_demote_to_client' ? { updated: 0, total: 1, skipped: 1 } : undefined) as never);
        const onDemoted = vi.fn();
        const rec = withProfile(recordFor(SUBJECT, 'Ann Able', { conduct: [] }));
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [SUBJECT]: rec })));
        await renderManage(<MemberRecord userId={SUBJECT} manage={<ManagePanel onDemoted={onDemoted} />} />);
        await screen.findByRole('heading', { level: 2 });
        fireEvent.click(await screen.findByRole('button', { name: 'Demote to client' }));
        // Skipped — most often because another officer already made them a client: the toast claims nothing it cannot
        // know ("still on their permission set" would be untrue then), and the record is read again.
        const reads = () => (globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
        const before = reads();
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Not demoted', null, '', expect.objectContaining({ description: 'Nothing changed for Ann Able. Their record has been read again.' })));
        await waitFor(() => expect(reads()).toBeGreaterThan(before));
        expect(onDemoted).not.toHaveBeenCalled();
        h.rpcAction.mockReset();
        h.rpcAction.mockImplementation(async () => undefined);
    });

    it('Ban from this org opens 1i’s panel on this member', async () => {
        h.permissions = new Set(['admin:user:ban']);
        await renderManagePanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Ban from this org' }));
        const panel = await screen.findByTestId('ban-panel');
        expect(within(panel).getByRole('heading', { level: 2 })).toHaveTextContent('Ann Able');
        expect(within(panel).getByTestId('ban-consequences')).toHaveTextContent("They're locked out at once.");
    });

    it('on your own record none of the three is offered', async () => {
        h.permissions = new Set(['admin:user:update_role', 'admin:user:ban', 'admin:user:update']);
        await renderManagePanel(SELF, { isSelf: true });
        await waitFor(() => expect(blocks()).toContain('Standing'));
        expect(consequence()).toBeNull();
    });
});

// The staff tools are a full tab; drawn only when there is something, laid out as independent stacks, with nothing
// scrolling on its own.
describe('Manage — the tab', () => {
    it('no staff permission: no Manage tab at all; the tab is the last one when there is something', async () => {
        await renderManagePanel();
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        expect(blocks()).toEqual([]);
        cleanup();
        h.permissions = new Set(['admin:user:ban']);
        await renderManagePanel();
        const tabs = screen.getAllByRole('tab').map((t) => t.querySelector('span')?.textContent);
        expect(tabs.at(-1)).toBe('Manage');
        expect(screen.getByRole('tab', { name: 'Manage' })).toHaveAttribute('aria-selected', 'true');
    });

    it('your own record, viewed by staff whose every permission there is refused for self, draws no Manage tab', async () => {
        h.permissions = new Set(['admin:user:ban', 'admin:user:update_role', 'request:dispatch', 'finance:approve', 'qm:manage']);
        await renderManagePanel(SELF, { isSelf: true });
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        expect(blocks()).toEqual([]);
    });

    it('your own record hides sign out, demote, ban and the profile clears; your standing and notes stay', async () => {
        h.permissions = ALL_PERMS();
        await renderManagePanel(SELF, { isSelf: true });
        await waitFor(() => expect(blocks()).toContain('Standing'));
        for (const name of ['Sign out everywhere', 'Demote to client', 'Ban from this org', 'Remove callsign', 'Remove about line', 'Their money', 'Their kit', 'Clear duty']) {
            expect(screen.queryByRole('button', { name })).toBeNull();
        }
        expect(blocks()).toEqual(expect.arrayContaining(['Standing', 'Clearance', 'Awards', 'Conduct', 'Staff notes']));
    });

    it('the member\'s details are read only once Manage is opened (the tab itself is drawn on permission)', async () => {
        h.permissions = new Set(['admin:user:update']);
        const rec = withProfile(recordFor(SUBJECT, 'Ann Able', { conduct: [] }));
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [SUBJECT]: rec })));
        render(<MemberRecord userId={SUBJECT} manage={<ManagePanel />} />);
        await screen.findByRole('heading', { level: 2 });
        await screen.findByRole('tab', { name: 'Manage' });
        expect(fetchUserDetail).not.toHaveBeenCalled();
        expect(blocks()).toEqual([]);
        fireEvent.click(screen.getByRole('tab', { name: 'Manage' }));
        await waitFor(() => expect(fetchUserDetail).toHaveBeenCalledWith(SUBJECT));
    });

    it('a half-typed note survives a look at another tab (the panel stays, hidden)', async () => {
        h.permissions = new Set(['user:manage:personnel_notes', 'admin:user:update']);
        await renderManagePanel();
        fireEvent.change(await screen.findByLabelText('Admin notes'), { target: { value: 'Draft in progress.' } });
        fireEvent.click(screen.getByRole('tab', { name: /^Service/ }));
        expect(screen.queryByRole('textbox', { name: 'Admin notes' })).toBeNull();
        // The draft is marked on the Manage tab while another tab is on screen (said to assistive tech too).
        const manageTab = screen.getByRole('tab', { name: /^Manage/ });
        expect(manageTab.querySelector('[data-manage-dirty]')).not.toBeNull();
        // TabStrip puts one space before every badge.
        expect(manageTab).toHaveAccessibleName('Manage unsaved changes');
        fireEvent.click(manageTab);
        expect(screen.getByLabelText('Admin notes')).toHaveValue('Draft in progress.');
        expect(fetchUserDetail).toHaveBeenCalledTimes(1);
        // Back to the saved text: no draft, no mark.
        fireEvent.change(screen.getByLabelText('Admin notes'), { target: { value: 'Watch the fuel logs.' } });
        await waitFor(() => expect(screen.getByRole('tab', { name: 'Manage' }).querySelector('[data-manage-dirty]')).toBeNull());
    });

    it('a Standing or Clearance draft marks the Manage tab too; a clean panel carries no mark', async () => {
        h.permissions = new Set(['admin:user:update', 'admin:user:manage_clearance']);
        await renderManagePanel();
        const dot = () => screen.getByRole('tab', { name: /^Manage/ }).querySelector('[data-manage-dirty]');
        await screen.findByLabelText('Rank');
        expect(dot()).toBeNull();
        fireEvent.change(screen.getByLabelText('Rank'), { target: { value: '20' } });
        await waitFor(() => expect(dot()).not.toBeNull());
        fireEvent.change(screen.getByLabelText('Rank'), { target: { value: '21' } });
        await waitFor(() => expect(dot()).toBeNull());
        fireEvent.change(screen.getByLabelText('Level'), { target: { value: '30' } });
        await waitFor(() => expect(dot()).not.toBeNull());
    });

    it('a tab addressed as Manage for a viewer with none opens Overview and corrects the address (a replace)', async () => {
        const rec = withProfile(recordFor(SUBJECT, 'Ann Able', { conduct: [] }));
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [SUBJECT]: rec })));
        const onTab = vi.fn();
        render(<MemberRecord userId={SUBJECT} manage={<ManagePanel />} tab="manage" onTab={onTab} />);
        await screen.findByRole('heading', { level: 2 });
        await waitFor(() => expect(onTab).toHaveBeenCalledWith('record', { replace: true }));
        expect(screen.getByRole('tabpanel')).toHaveAttribute('data-record-panel', 'record');
    });

    it('a tab addressed as Manage for a viewer with something opens Manage, never corrected away while the record loads', async () => {
        h.permissions = new Set(['admin:user:ban']);
        const rec = withProfile(recordFor(SUBJECT, 'Ann Able', { conduct: [] }));
        vi.stubGlobal('fetch', vi.fn(recordFetch({ [SUBJECT]: rec })));
        const onTab = vi.fn();
        render(<MemberRecord userId={SUBJECT} manage={<ManagePanel />} tab="manage" onTab={onTab} />);
        await screen.findByRole('heading', { level: 2 });
        // The panel draws its blocks, then says it has some, and only then is the tab drawn.
        await waitFor(() => expect(blocks()).toEqual(['consequences']));
        expect(await screen.findByRole('tab', { name: 'Manage' })).toHaveAttribute('aria-selected', 'true');
        expect(onTab).not.toHaveBeenCalled();
    });
});

describe('Manage — the layout: one scroll, independent stacks', () => {
    it('every staff permission: three stacks (Standing, Clearance and From offices | Awards | Conduct, Duty, Profile, Casework), then notes, then consequences', async () => {
        h.permissions = ALL_PERMS();
        h.shift = { id: 's', userId: SUBJECT, state: 'available', endsAt: new Date(Date.now() + 3_600_000).toISOString(), endedAt: null, capability: null, channel: null };
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toContain('Standing'));
        const grid = document.querySelector('[data-manage-grid]') as HTMLElement;
        expect(grid).toHaveAttribute('data-manage-grid', '3');
        expect(grid.className).toMatch(/@5xl\/record:grid-cols-3/);
        const stack = (n: string) => Array.from(document.querySelectorAll(`[data-manage-stack="${n}"] > [data-manage-block]`)).map((b) => b.getAttribute('data-manage-block'));
        // What reaches the member only through an office sits where their role is managed (admin:config:roles). Its
        // block lands on its own read, after Standing; under full-suite load the check ran before it.
        await waitFor(() => expect(stack('standing')).toEqual(['Standing', 'Clearance', 'office-grants']));
        expect(stack('awards')).toEqual(['Awards']);
        expect(stack('duty')).toEqual(['Conduct', 'Duty', 'Profile', 'Casework', 'Transfer']);
        // The notes and the consequences run across the tab, after the stacks.
        const order = blocks();
        expect(order.slice(-2)).toEqual(['Staff notes', 'consequences']);
    });

    it('the staff notes are one block, the two notes side by side when it is wide; the consequences one danger block, its acts in a row', async () => {
        h.permissions = new Set(['user:manage:personnel_notes', 'admin:user:update', 'admin:user:update_role', 'admin:user:ban']);
        await renderManagePanel();
        const notes = await waitFor(() => { const el = document.querySelector('[data-manage-block="Staff notes"]:not([aria-busy])'); if (!el) throw new Error('no notes'); return el as HTMLElement; });
        await within(notes).findByLabelText('Admin notes');
        expect(notes.querySelectorAll('[data-note]')).toHaveLength(2);
        expect((notes.querySelector('[data-note]')?.parentElement as HTMLElement).className).toMatch(/@xl\/block:grid-cols-2/);
        const consequences = document.querySelector('[data-manage-block="consequences"]') as HTMLElement;
        const row = within(consequences).getByRole('button', { name: 'Sign out everywhere' }).closest('.grid') as HTMLElement;
        expect(row.className).toMatch(/@xl\/block:grid-cols-3/);
        expect(row.children).toHaveLength(3);
    });

    it('only the stacks with something are drawn: two stacks sit two across, one stands alone (no column beside a hole)', async () => {
        h.permissions = new Set(['admin:award:certification', 'user:manage:conduct_record']);
        await renderManagePanel();
        await waitFor(() => expect(document.querySelector('[data-manage-grid]')).toHaveAttribute('data-manage-grid', '2'));
        cleanup();
        h.permissions = new Set(['user:manage:conduct_record']);
        await renderManagePanel();
        await waitFor(() => expect(document.querySelector('[data-manage-grid]')).toHaveAttribute('data-manage-grid', '1'));
    });

    it('nothing in the record scrolls on its own, sticks, or caps its height, with every staff permission', async () => {
        h.permissions = ALL_PERMS();
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toContain('Standing'));
        const offenders = Array.from(document.querySelectorAll('[data-member-record] *'))
            .filter((el) => /(^|\s)(overflow-y-(auto|scroll)|overflow-auto|sticky|max-h-)/.test(el.getAttribute('class') ?? ''));
        expect(offenders).toEqual([]);
    });

    it('a rule that fails if undone: Manage has no sticky, no height cap and no scroll of its own in its source', () => {
        for (const file of ['ManagePanel.tsx', 'ManageBlock.tsx']) {
            const src = readFileSync(`components/views/personnel/record/${file}`, 'utf8');
            expect(src, file).not.toMatch(/\bsticky\b|max-h-|overflow-y-(auto|scroll)|overflow-auto/);
        }
    });
});

describe('Manage review: honest states, the duty it ends, and widths that hold', () => {
    it('a casework read that could not tell says so, never the empty line', async () => {
        h.permissions = new Set(['hr:recruiter']);
        h.caseworkUnsure = true;
        await renderManagePanel();
        const casework = await waitFor(() => { const el = document.querySelector('[data-manage-block="Casework"]'); if (!el) throw new Error('no casework'); return el as HTMLElement; });
        // The kit Pager says it on its line, never "One page".
        const pager = await within(casework).findByRole('navigation', { name: 'Casework pages' });
        expect(pager).toHaveTextContent('Could not tell if there are more');
        expect(pager).not.toHaveTextContent('One page');
        expect(within(casework).queryByText(NO_READABLE_CASES)).toBeNull();
    });

    it('a failed casework read says so with Try again in Casework, never the empty line; Try again reads it again', async () => {
        h.permissions = new Set(['hr:recruiter']);
        h.hrFails = true;
        await renderManagePanel();
        const casework = await waitFor(() => { const el = document.querySelector('[data-manage-block="Casework"]'); if (!el) throw new Error('no casework'); return el as HTMLElement; });
        await within(casework).findByText("Couldn't read this section.");
        expect(within(casework).queryByText(NO_READABLE_CASES)).toBeNull();
        h.hrFails = false;
        fireEvent.click(within(casework).getByRole('button', { name: 'Try again' }));
        expect(await within(casework).findByText(NO_READABLE_CASES)).toBeInTheDocument();
        expect(h.caseworkCalls).toBe(2);
    });

    it('a failed detail read is said inside Awards and Conduct (never an empty frame), and above only for blocks it leaves out', async () => {
        h.permissions = new Set(['admin:award:certification', 'user:manage:conduct_record']);
        h.detail = null;
        await renderManagePanel();
        const awards = await waitFor(() => { const el = document.querySelector('[data-manage-block="Awards"]'); if (!el || !el.textContent?.includes("Couldn't read their details.")) throw new Error('no line'); return el as HTMLElement; });
        expect(within(awards).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        const conduct = document.querySelector('[data-manage-block="Conduct"]') as HTMLElement;
        expect(within(conduct).getByText("Couldn't read their details.")).toBeInTheDocument();
        // Nothing was left out, so no line above the stacks.
        expect(screen.getAllByText("Couldn't read their details.")).toHaveLength(2);
        cleanup();
        h.permissions = new Set(['admin:user:update']);
        await renderManagePanel();
        await waitFor(() => expect(screen.getAllByText("Couldn't read their details.")).toHaveLength(1));
    });

    it('Conduct with an empty record says "Nothing on record."; a conduct list the record did not carry says nothing', async () => {
        h.permissions = new Set(['user:manage:conduct_record']);
        await renderManagePanel();
        const conduct = await waitFor(() => { const el = document.querySelector('[data-manage-block="Conduct"]'); if (!el) throw new Error('no conduct'); return el as HTMLElement; });
        expect(within(conduct).getByText('Nothing on record.')).toBeInTheDocument();
        cleanup();
        await renderManagePanel(SUBJECT, { conduct: undefined });
        const absent = await waitFor(() => { const el = document.querySelector('[data-manage-block="Conduct"]'); if (!el) throw new Error('no conduct'); return el as HTMLElement; });
        expect(within(absent).queryByText('Nothing on record.')).toBeNull();
    });

    it('Duty names the shift Clear duty ends', async () => {
        h.permissions = new Set(['request:dispatch']);
        h.shift = { id: 's', userId: SUBJECT, state: 'available', endsAt: new Date(Date.now() + 3_600_000).toISOString(), endedAt: null, capability: 'Salvage', channel: null };
        await renderManagePanel();
        expect((await screen.findByTestId('manage-duty-line')).textContent).toMatch(/^On shift: Salvage, ends \S.*\.$/);
    });

    it('Manage gone (the shift ended) forgets the tab: a later shift never reopens Manage on its own', async () => {
        h.permissions = new Set(['request:dispatch']);
        h.shift = { id: 's', userId: SUBJECT, state: 'available', endsAt: new Date(Date.now() + 3_600_000).toISOString(), endedAt: null, capability: null, channel: null };
        const utils = await renderManagePanel();
        expect(screen.getByRole('tab', { name: 'Manage' })).toHaveAttribute('aria-selected', 'true');
        const live = h.shift;
        h.shift = null;
        utils.rerender(<MemberRecord userId={SUBJECT} manage={<ManagePanel />} />);
        await waitFor(() => expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull());
        expect(screen.getByRole('tab', { name: /^Overview/ })).toHaveAttribute('aria-selected', 'true');
        h.shift = live;
        utils.rerender(<MemberRecord userId={SUBJECT} manage={<ManagePanel />} />);
        await screen.findByRole('tab', { name: 'Manage' });
        expect(screen.getByRole('tab', { name: 'Manage' })).toHaveAttribute('aria-selected', 'false');
        expect(screen.getByRole('tab', { name: /^Overview/ })).toHaveAttribute('aria-selected', 'true');
    });

    it('the same three tracks for any number of stacks; with three, the last runs under the first two on a middling record', async () => {
        h.permissions = ALL_PERMS();
        await renderManagePanel();
        // Standing is a pending block under the same name until the member's staff detail is read; under load that read can
        // land after the block's name is drawn, so the wait is for its fields, not its name.
        const fields = await waitFor(() => {
            const el = document.querySelector('[data-manage-block="Standing"] .grid');
            if (!el) throw new Error('Standing has not drawn its fields');
            return el as HTMLElement;
        }, { timeout: timeBudget(4_000) });
        const duty = document.querySelector('[data-manage-stack="duty"]') as HTMLElement;
        expect(duty.className).toContain('@2xl/record:col-span-2');
        expect(duty.className).toContain('@2xl/record:grid-cols-2');
        expect(duty.className).toContain('@5xl/record:col-span-1');
        expect((document.querySelector('[data-manage-stack="standing"]') as HTMLElement).className).not.toContain('col-span');
        // Standing pairs its fields in a column (Role and Tenure across), three across when it spans the tab.
        expect(fields.className).toContain('@2xs/block:grid-cols-2');
        expect(fields.className).toContain('@3xl/block:grid-cols-3');
        cleanup();
        for (const perms of [['admin:award:certification', 'user:manage:conduct_record'], ['user:manage:conduct_record']]) {
            h.permissions = new Set(perms);
            await renderManagePanel();
            const grid = await waitFor(() => { const el = document.querySelector('[data-manage-grid]'); if (!el) throw new Error('no grid'); return el as HTMLElement; }, { timeout: timeBudget(4_000) });
            expect(grid.className).toContain('@2xl/record:grid-cols-2');
            expect(grid.className).toContain('@5xl/record:grid-cols-3');
            cleanup();
        }
    });
});

// =============================================================================
// People Ops on another member's record: each block on its own permission, hidden never greyed; Manage drawn
// only when it has something
// =============================================================================
describe('Manage — People Ops', () => {
    const conductEntry = (id: number, judgment: boolean) => ({
        id, type: 'Warning' as never, reason: `Entry ${id}`, createdAt: '2026-09-01T00:00:00Z', enteredBy: null,
        ...(judgment ? { judgment: { id: 'j-1', ref: '2026-04' } } : {}),
    });

    it('Record a departure lists every consequence before its one confirm, then records it for this member', async () => {
        h.permissions = new Set(['personnel:record_departure']);
        await renderManagePanel();
        const consequences = await waitFor(() => { const el = document.querySelector('[data-manage-block="consequences"]'); if (!el) throw new Error('none'); return el as HTMLElement; });
        fireEvent.click(within(consequences).getByRole('button', { name: 'Record a departure' }));
        const list = await screen.findByTestId('departure-consequences');
        expect(Array.from(list.querySelectorAll('li')).map((li) => li.textContent)).toEqual([...DEPARTURE_CONSEQUENCES]);
        // The consequences come before the one confirm in the dialog's reading order.
        const confirm = screen.getByTestId('record-departure-confirm');
        expect(list.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(h.peopleOpsAct).not.toHaveBeenCalled();
        fireEvent.click(confirm);
        await waitFor(() => expect(h.peopleOpsAct).toHaveBeenCalledWith('personnel:record_departure', { memberId: SUBJECT }));
    });

    it('Record a departure is never offered on your own record (the server refuses it)', async () => {
        h.permissions = new Set(['personnel:record_departure']);
        await renderManagePanel(SELF, { isSelf: true });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Record a departure' })).toBeNull();
    });

    it('a judgment\'s conduct entry reads "Withdrawn only on appeal" and offers no withdraw; any other entry offers it', async () => {
        h.permissions = new Set(['user:manage:conduct_record']);
        await renderManagePanel(SUBJECT, { conduct: [conductEntry(1, true), conductEntry(2, false)] });
        const judged = await waitFor(() => { const el = document.querySelector('[data-conduct-entry="1"]'); if (!el) throw new Error('none'); return el as HTMLElement; });
        expect(within(judged).getByText('Withdrawn only on appeal')).toBeInTheDocument();
        expect(within(judged).queryByRole('button')).toBeNull();
        const plain = document.querySelector('[data-conduct-entry="2"]') as HTMLElement;
        expect(within(plain).getByRole('button', { name: 'Withdraw conduct entry: Warning' })).toBeInTheDocument();
        expect(within(plain).queryByText('Withdrawn only on appeal')).toBeNull();
    });

    it('the platform-ban marker is drawn for the ban desk only when the platform has banned them; a failed read is said', async () => {
        h.permissions = new Set(['admin:user:ban']);
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toEqual(['consequences']));
        await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
        expect(screen.queryByTestId('platform-ban-marker')).toBeNull();
        cleanup();
        h.platformBan = { banned: true, bannedAt: '2026-09-14T00:00:00Z', reason: 'Breach of the terms of service.' };
        await renderManagePanel();
        const marker = await screen.findByTestId('platform-ban-marker');
        expect(marker.textContent).toContain('Banned from this server');
        expect(marker.textContent).toContain('Breach of the terms of service.');
        cleanup();
        h.permissions = new Set(['admin:user:update_role']);
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toEqual(['consequences']));
        await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
        expect(screen.queryByTestId('platform-ban-marker')).toBeNull();
        cleanup();
        h.permissions = new Set(['admin:user:ban']);
        h.platformBanFails = true;
        await renderManagePanel();
        expect(await screen.findByTestId('platform-ban-unread')).toBeInTheDocument();
    });

    it('a unit lead with no staff permission gets Manage with Propose a transfer on a member of their unit, and nothing on anyone else', async () => {
        h.leaderOf3 = SELF;
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toEqual(['Transfer']));
        fireEvent.click(screen.getByRole('button', { name: 'Propose a transfer' }));
        fireEvent.change(await screen.findByTestId('propose-transfer-unit'), { target: { value: '4' } });
        fireEvent.change(screen.getByTestId('propose-transfer-reason'), { target: { value: 'Flies cargo most nights.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Propose the transfer' }));
        await waitFor(() => expect(h.peopleOpsAct).toHaveBeenCalledWith('hr:propose_transfer', { memberId: SUBJECT, toUnitId: 4, reason: 'Flies cargo most nights.' }));
        cleanup();
        h.leaderOf3 = 99;
        await renderManagePanel();
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
        expect(leadsAnyUnit([{ leaderId: 5 }], 5)).toBe(true);
        expect(leadsAnyUnit([{ leaderId: 9 }], 5)).toBe(false);
    });

    // hr:withdraw_transfer (the opener's, at any stage) had no control for a lead who proposed.
    it('the transfer just proposed can be taken back; a refusal is said in the block, and the words then say it is withdrawn', async () => {
        h.leaderOf3 = SELF;
        h.peopleOpsAct.mockImplementation(async (action: string) => (action === 'hr:propose_transfer' ? { success: true, data: { caseId: 'case-t' } } : { success: true, data: {} }));
        await renderManagePanel();
        await waitFor(() => expect(blocks()).toEqual(['Transfer']));
        expect(screen.queryByRole('button', { name: 'Withdraw it' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Propose a transfer' }));
        fireEvent.change(await screen.findByTestId('propose-transfer-unit'), { target: { value: '4' } });
        fireEvent.change(screen.getByTestId('propose-transfer-reason'), { target: { value: 'Wrong unit.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Propose the transfer' }));
        const withdraw = await screen.findByRole('button', { name: 'Withdraw it' });
        h.peopleOpsAct.mockRejectedValueOnce(new Error('That transfer is decided.'));
        fireEvent.click(withdraw);
        expect(await screen.findByTestId('withdraw-transfer-refusal')).toHaveTextContent('That transfer is decided.');
        await waitFor(() => expect(screen.getByRole('button', { name: 'Withdraw it' })).toBeEnabled());
        fireEvent.click(screen.getByRole('button', { name: 'Withdraw it' }));
        await screen.findByText('Withdrawn. You can propose another.');
        expect(h.peopleOpsAct).toHaveBeenLastCalledWith('hr:withdraw_transfer', { caseId: 'case-t' });
        expect(screen.queryByRole('button', { name: 'Withdraw it' })).toBeNull();
        expect(screen.queryByTestId('withdraw-transfer-refusal')).toBeNull();
    });

    it('with People Ops off, neither Casework nor Propose a transfer is drawn (hidden, never greyed)', async () => {
        h.permissions = new Set(['hr:recruiter', 'hr:manager']);
        h.features = { hr: { enabled: false } };
        h.leaderOf3 = SELF;
        await renderManagePanel();
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(blocks()).toEqual([]);
        expect(screen.queryByRole('tab', { name: 'Manage' })).toBeNull();
    });

    // Start onboarding for a member already here, while the record says they hold no open track.
    it('Start onboarding opens their track and starts it, after one confirm, for hr:manager', async () => {
        h.permissions = new Set(['hr:manager']);
        h.peopleOpsAct.mockImplementation(async (action: string) => (action === 'hr:open_track' ? { success: true, data: { trackId: 't-1' } } : { success: true, data: {} }));
        await renderManagePanel(SUBJECT, { onboardingOpen: false });
        await waitFor(() => expect(blocks().sort()).toEqual(['Onboarding', 'Transfer']));
        fireEvent.click(screen.getByRole('button', { name: 'Start onboarding' }));
        await waitFor(() => expect(h.peopleOpsAct).toHaveBeenCalledWith('hr:start_onboarding', { trackId: 't-1' }));
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Start onboarding for Ann Able?' });
        expect(h.peopleOpsAct.mock.calls.map(([a, p]) => [a, p])).toEqual([['hr:open_track', { memberId: SUBJECT }], ['hr:start_onboarding', { trackId: 't-1' }]]);
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Onboarding started.', null, '', { variant: 'success' }));
    });

    it('a refusal is said in the block and nothing is started; a track opened but not started says where to start it', async () => {
        h.permissions = new Set(['hr:manager']);
        h.peopleOpsAct.mockImplementation(async (action: string) => {
            if (action === 'hr:open_track') throw new Error('They already have an open onboarding.');
            return {};
        });
        await renderManagePanel(SUBJECT, { onboardingOpen: false });
        fireEvent.click(await screen.findByRole('button', { name: 'Start onboarding' }));
        expect(await screen.findByTestId('manage-onboarding-refusal')).toHaveTextContent('They already have an open onboarding.');
        expect(h.peopleOpsAct.mock.calls.map(([a]) => a)).toEqual(['hr:open_track']);
        cleanup();
        h.peopleOpsAct.mockReset();
        h.peopleOpsAct.mockImplementation(async (action: string) => {
            if (action === 'hr:open_track') return { success: true, data: { trackId: 't-2' } };
            throw new Error('');
        });
        await renderManagePanel(SUBJECT, { onboardingOpen: false });
        fireEvent.click(await screen.findByRole('button', { name: 'Start onboarding' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Onboarding opened, not started', null, '', { variant: 'error', description: 'Start it from People Ops, Onboarding.' }));
    });

    it('Start onboarding is hidden while a track is open, when the record cannot say, on your own record, for a Client, without hr:manager or with People Ops off', async () => {
        const noStart = async () => {
            await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
            expect(blocks()).not.toContain('Onboarding');
            expect(screen.queryByRole('button', { name: 'Start onboarding' })).toBeNull();
            cleanup();
        };
        h.permissions = new Set(['hr:manager']);
        await renderManagePanel(SUBJECT, { onboardingOpen: true });
        await noStart();
        await renderManagePanel(SUBJECT);
        await noStart();
        await renderManagePanel(SELF, { isSelf: true, onboardingOpen: false });
        await noStart();
        h.allUsers = [{ id: 11, name: 'Ann Able', roleId: 1 } as never, { id: 5, name: 'Pilot Five' }];
        await renderManagePanel(SUBJECT, { onboardingOpen: false });
        await noStart();
        h.allUsers = [{ id: 11, name: 'Ann Able' }, { id: 5, name: 'Pilot Five' }];
        h.permissions = new Set(['hr:recruiter']);
        await renderManagePanel(SUBJECT, { onboardingOpen: false });
        await noStart();
        h.permissions = new Set(['hr:manager']);
        h.features = { hr: { enabled: false } };
        await renderManagePanel(SUBJECT, { onboardingOpen: false });
        await noStart();
    });
});

// The ban panel's reason, typed in its sheet on a member record, is asked about first.
describe('the ban sheet on a member record asks before a typed reason is dropped', () => {
    it('Esc asks and Keep holds the reason', async () => {
        h.permissions = new Set(['admin:user:ban']);
        await renderManagePanel();
        fireEvent.click(await screen.findByRole('button', { name: 'Ban from this org' }));
        const panel = await screen.findByTestId('ban-panel');
        const dialog = panel.closest('dialog') as HTMLElement;
        const reason = within(panel).getByLabelText(/^Reason/);
        fireEvent.change(reason, { target: { value: 'Repeated griefing' } });
        h.confirm.mockClear();
        h.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard your changes?' });
        expect(reason).toHaveValue('Repeated griefing');
    });
});
