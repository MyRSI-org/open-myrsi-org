import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';
import type { PersonnelRecord, User, WikiPage, WikiTextSegment } from '../types';

// =============================================================================
// The screen half: `[[` in the member record's two staff notes
// =============================================================================
// Every screen that shows a staff note draws the server's projection for this reader (`staffNoteLinks`,
// lib/db/staffNoteLinks.ts): its words, each link the Wiki's chip (a page opens in the Wiki), a link the reader may not
// read the one withheld node, never the stored token; "Links unavailable" when the server could not read them. A page's
// Linked from draws its Staff notes as the server sent them. (The server half, each reader's projection and the writes,
// is tests/staffNoteLinks.test.ts.)

const SUBJECT = 11;
const PAGE = '7d0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b';

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    wikiPages: [] as unknown[],
    detail: null as null | Record<string, unknown>,
    updateUserRecord: vi.fn(async (_id: number, _patch: Record<string, unknown>): Promise<void> => undefined),
    openWiki: vi.fn(),
    addToast: vi.fn(),
    fmt: Object.assign((s?: string | null) => `T(${s ?? ''})`, {
        date: (s?: string | null) => `D(${(s ?? '').slice(0, 10)})`,
        time: (s?: string | null) => `t(${s ?? ''})`,
        prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
    }),
}));

vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [...h.perms] },
        hasPermission: (p: string) => h.perms.has(p),
        clearDuty: vi.fn(async () => undefined),
        syncCurrentUserRoles: vi.fn(),
    }),
    useFormatDate: () => h.fmt,
}));
const fetchUserDetail = vi.fn(async () => h.detail);
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        orgMeta: { clientRoleId: 1, features: h.features }, fetchUserDetail, rpcAction: vi.fn(async () => undefined), refreshHR: vi.fn(async () => undefined),
        refreshMainState: vi.fn(async () => undefined), governmentsFeatureConfig: { enabled: false }, hydratedServiceRequests: [],
        wikiPages: h.wikiPages, wikiPagesMeta: { complete: true }, refreshWiki: vi.fn(async () => undefined),
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ requestsMeta: null }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: [{ id: SUBJECT, name: 'Ann Able' }, { id: 5, name: 'Pilot Five' }], dutyMode: 'off', shiftFor: () => null, clientRoleId: 1,
        units: [], ranks: [], roles: [{ id: 1, name: 'Client' }, { id: 2, name: 'Member' }], securityClearances: [], limitingMarkers: [],
        updateUserRecord: h.updateUserRecord, updateUserClearance: vi.fn(), revokeCertification: vi.fn(), revokeCommendation: vi.fn(), promoteUserToMember: vi.fn(),
    }),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrPositions: [], hrApplicants: [], hrTransfers: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({
    useModalRegistry: () => ({
        setIsManageSpecializationsModalOpen: vi.fn(), openAwardSingleCertModal: vi.fn(), openAwardSingleCommendModal: vi.fn(),
        openAddConductEntryModal: vi.fn(), openGenericCaseFileModal: vi.fn(), openSecurityVettingModal: vi.fn(), openReputationHistoryModal: vi.fn(),
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ openFinances: vi.fn(), openQuartermaster: vi.fn(), openPeopleOps: vi.fn(), viewRequestDetails: vi.fn(), openWiki: h.openWiki }),
}));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readMemberCasework: async () => ({ rows: [], next: null }),
    readMemberPlatformBan: async () => ({ banned: false, bannedAt: null, reason: null }),
    peopleOpsAct: vi.fn(async () => ({})),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    MemberAvatar: () => <span data-avatar="" />,
    default: ({ person }: { person?: { name: string } | null }) => <span data-chip="">{person?.name ?? ''}</span>,
}));

const { default: apiService } = await import('../services/apiService');
const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;
const ManagePanel = (await import('../components/views/personnel/record/ManagePanel')).default;
const ClientRecord = (await import('../components/views/admin/console/people/ClientRecord')).default;
const { LinkedFrom } = await import('../components/views/wiki/reader/WikiFoot');
const { WIKI_TEXT_LINKS_UNAVAILABLE } = await import('../components/views/wiki/reader/WikiText');

/** A note as the reader's editor holds it (the field) and as the server drew it for them (the segments). */
function projected(words: string) {
    const text = `${words} [[page:${PAGE}#nidlive01|Boarding doctrine]] then [[page#nidseal01]].`;
    const segments: WikiTextSegment[] = [
        { text: `${words} ` },
        { link: { kind: 'page', id: PAGE, nid: 'nidlive01', title: 'Boarding doctrine', meta: null } },
        { text: ' then ' },
        { link: { kind: 'page', nid: 'nidseal01' } },
        { text: '.' },
    ];
    return { text, segments };
}

/** The projection drawn: the live page a real link into the Wiki that opens in place, the withheld node uniform, no token. */
function expectProjection(el: HTMLElement, words: string) {
    expect(el).toHaveTextContent(words);
    const live = within(el).getByRole('link', { name: 'Boarding doctrine' });
    expect(live.getAttribute('href')).toContain(PAGE);
    fireEvent.click(live);
    expect(h.openWiki).toHaveBeenCalledWith('home', { page: PAGE });
    expect(within(el).getByRole('button', { name: 'Wiki page · not available to you' })).toHaveAttribute('data-wiki-chip', 'withheld');
    expect(el.textContent).not.toContain('[[');
    expect(el.textContent).not.toContain('nidseal01');
}

const page = (id: string, title: string) => ({ id, title, slug: title.toLowerCase().replace(/\s+/g, '-'), parentPageId: null, updatedAt: '2026-09-01T00:00:00Z', tags: [] }) as unknown as WikiPage;
const typeIn = (box: HTMLTextAreaElement, value: string) => fireEvent.change(box, { target: { value } });
const picker = () => screen.queryByTestId('wiki-link-picker');

beforeEach(() => {
    h.perms = new Set(['wiki:view']);
    h.features = {};
    h.wikiPages = [page(PAGE, 'Boarding doctrine')];
    h.detail = null;
    h.updateUserRecord.mockClear();
    h.openWiki.mockReset();
    vi.spyOn(apiService, 'getWikiLinkTargets').mockImplementation(async () => ({ targets: {}, narrow: [] }));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function showRecord(rec: PersonnelRecord, manage = false) {
    vi.stubGlobal('fetch', vi.fn(recordFetch({ [rec.subject.id]: rec })));
    render(<MemberRecord userId={rec.subject.id} manage={manage ? <ManagePanel /> : undefined} />);
    await screen.findByRole('heading', { level: 2, name: rec.subject.name });
}

describe('your own personnel notes on your record', () => {
    // w6: the notes are a fold of the Private card, folded on their first line; opened here to read them.
    const card = () => {
        const fold = document.querySelector('[data-private-fold="record-personnel-notes"]') as HTMLElement;
        const toggle = within(fold).getByRole('button', { name: /Personnel notes/ });
        if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
        return fold;
    };

    it("draw the server's segments: the page opens in the Wiki, the withheld node uniform, never the token", async () => {
        const note = projected('Good in a crisis; read');
        await showRecord(recordFor(SUBJECT, 'Ann Able', { isSelf: true, personnelNotes: note.text, staffNoteLinks: { personnelNotes: note.segments } }));
        expectProjection(card(), 'Good in a crisis; read');
        expect(within(card()).queryByText(WIKI_TEXT_LINKS_UNAVAILABLE)).toBeNull();
    });

    it('a note whose links could not be read says Links unavailable', async () => {
        const text = 'See [[page#nidaaaa01]].';
        await showRecord(recordFor(SUBJECT, 'Ann Able', {
            isSelf: true, personnelNotes: text, staffNoteLinks: { personnelNotes: [{ text: 'See ' }, { link: { kind: 'page', nid: 'nidaaaa01' } }, { text: '.' }] }, staffNoteLinksUnavailable: true,
        }));
        expect(within(card()).getByRole('status')).toHaveTextContent(WIKI_TEXT_LINKS_UNAVAILABLE);
        expect(card().textContent).not.toContain('[[');
    });
});

describe("Manage's Staff notes: the picker in both boxes", () => {
    async function manage() {
        h.detail = { id: SUBJECT, name: 'Ann Able', roleId: 2, limitingMarkers: [], certifications: [], commendations: [], adminNotes: '', personnelNotes: '' };
        await showRecord(recordFor(SUBJECT, 'Ann Able', { conduct: [] }), true);
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        fireEvent.click(screen.getByRole('tab', { name: 'Manage' }));
        return {
            personnel: await screen.findByRole('textbox', { name: /Personnel notes/ }) as HTMLTextAreaElement,
            admin: screen.getByRole('textbox', { name: /Admin notes/ }) as HTMLTextAreaElement,
        };
    }

    it("[[ opens it on the author's own pages in each note; a pick writes the token, and leaving the box sends it", async () => {
        h.perms = new Set(['wiki:view', 'admin:user:update', 'user:manage:personnel_notes']);
        const boxes = await manage();
        for (const box of [boxes.personnel, boxes.admin]) {
            typeIn(box, 'See [[boa');
            expect(within(picker() as HTMLElement).getAllByRole('option')[0]).toHaveTextContent('Boarding doctrine');
            fireEvent.keyDown(box, { key: 'Enter' });
            expect(box.value).toBe(`See [[page:${PAGE}|Boarding doctrine]] `);
            expect(picker()).toBeNull();
        }
        fireEvent.blur(boxes.admin);
        await waitFor(() => expect(h.updateUserRecord).toHaveBeenCalledWith(SUBJECT, { adminNotes: `See [[page:${PAGE}|Boarding doctrine]] ` }));
    });

    it('a member who may not read the Wiki, or an org with it off, gets the plain boxes', async () => {
        h.perms = new Set(['admin:user:update', 'user:manage:personnel_notes']);
        let boxes = await manage();
        typeIn(boxes.personnel, 'See [[boa');
        typeIn(boxes.admin, 'See [[boa');
        expect(picker()).toBeNull();
        cleanup();
        h.perms = new Set(['wiki:view', 'admin:user:update', 'user:manage:personnel_notes']);
        h.features = { wiki: { enabled: false } };
        boxes = await manage();
        typeIn(boxes.personnel, 'See [[boa');
        typeIn(boxes.admin, 'See [[boa');
        expect(picker()).toBeNull();
    });
});

describe("a client's Admin notes", () => {
    const client = (over: Partial<User> = {}): User => ({
        id: 201, name: 'Vex Marlow', roleId: 1, role: 'Client', reputation: 40, createdAt: '2026-01-04T00:00:00Z', discordId: '', ...over,
    }) as unknown as User;
    const notes = () => screen.getByTestId('client-notes');

    it("draw the server's segments, and Links unavailable when flagged", () => {
        h.perms = new Set(['wiki:view', 'admin:user:update']);
        const note = projected('Paid late twice; read');
        const r = render(<ClientRecord client={client({ adminNotes: note.text, staffNoteLinks: { adminNotes: note.segments } })} />);
        expectProjection(notes(), 'Paid late twice; read');
        expect(within(notes()).queryByText(WIKI_TEXT_LINKS_UNAVAILABLE)).toBeNull();
        r.unmount();
        render(<ClientRecord client={client({ adminNotes: note.text, staffNoteLinks: { adminNotes: note.segments }, staffNoteLinksUnavailable: true })} />);
        expect(within(notes()).getByRole('status')).toHaveTextContent(WIKI_TEXT_LINKS_UNAVAILABLE);
    });

    it('the edit box takes the picker with wiki:view; without it, the plain box', () => {
        h.perms = new Set(['wiki:view', 'admin:user:update']);
        const r = render(<ClientRecord client={client()} />);
        fireEvent.click(within(notes()).getByRole('button', { name: /Add a note/ }));
        let box = within(notes()).getByRole('textbox', { name: 'Admin notes' }) as HTMLTextAreaElement;
        typeIn(box, 'Watch [[boa');
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(box.value).toBe(`Watch [[page:${PAGE}|Boarding doctrine]] `);
        r.unmount();
        h.perms = new Set(['admin:user:update']);
        render(<ClientRecord client={client()} />);
        fireEvent.click(within(notes()).getByRole('button', { name: /Add a note/ }));
        box = within(notes()).getByRole('textbox', { name: 'Admin notes' }) as HTMLTextAreaElement;
        typeIn(box, 'Watch [[boa');
        expect(picker()).toBeNull();
    });
});

describe("Linked from's Staff notes on the page", () => {
    const EMPTY = { items: [], withheld: 0, next: null };
    const group = () => document.querySelector('[data-wiki-linked-staff-notes]') as HTMLElement | null;

    it("each member says which note links here, and N more; the pages' \"No page links here\" gives way", () => {
        render(<LinkedFrom view={EMPTY} pages={[]} staffNotes={{
            state: 'ok',
            items: [
                { memberId: 11, name: 'Ann Able', admin: true, personnel: false },
                { memberId: 12, name: 'Bo Brand', admin: false, personnel: true },
                { memberId: 13, name: 'Cy Crane', admin: true, personnel: true },
                // Neither note named: nothing the reader may read links here, so the member is not drawn.
                { memberId: 14, name: 'Di Dale', admin: false, personnel: false },
            ],
            more: 3,
        }} />);
        const g = group() as HTMLElement;
        expect(within(g).getByText('Staff notes')).toBeInTheDocument();
        expect(within(g).getAllByRole('listitem').map((r) => r.textContent)).toEqual([
            'Ann Able in the admin notes', 'Bo Brand in the personnel notes', 'Cy Crane in the admin and personnel notes',
        ]);
        expect(within(g).getByText('and 3 more')).toBeInTheDocument();
        expect(screen.queryByText('No page links here')).toBeNull();
    });

    it('none links here: no group; a failed or misshapen read is Unavailable in words, never an empty group', () => {
        const r = render(<LinkedFrom view={EMPTY} pages={[]} staffNotes={{ state: 'ok', items: [], more: 0 }} />);
        expect(group()).toBeNull();
        expect(screen.getByText('No page links here')).toBeInTheDocument();
        r.unmount();
        for (const raw of [{ state: 'unavailable' }, null, { state: 'ok' }]) {
            const s = render(<LinkedFrom view={EMPTY} pages={[]} staffNotes={raw} />);
            expect(group()?.getAttribute('data-wiki-linked-staff-notes')).toBe('unavailable');
            expect(within(group() as HTMLElement).getByText('Unavailable')).toBeInTheDocument();
            s.unmount();
        }
    });
});

// A read cut at its ceiling says so in words, never a confident list or a confident nothing.
describe("Linked from's Staff notes cut at the ceiling", () => {
    const EMPTY = { items: [], withheld: 0, next: null };
    const group = () => document.querySelector('[data-wiki-linked-staff-notes]') as HTMLElement;

    it('the members read stay drawn, and the group says it could not read every note; with none read it still says so', () => {
        const r = render(<LinkedFrom view={EMPTY} pages={[]} staffNotes={{ state: 'ok', items: [{ memberId: 11, name: 'Ann Able', admin: true, personnel: false }], more: 2, cut: true }} />);
        expect(within(group()).getByText('and 2 more')).toBeInTheDocument();
        expect(within(group()).getByText("Couldn't read every staff note linking here.")).toBeInTheDocument();
        r.unmount();
        render(<LinkedFrom view={EMPTY} pages={[]} staffNotes={{ state: 'ok', items: [], more: 0, cut: true }} />);
        expect(within(group()).getByText("Couldn't read every staff note linking here.")).toBeInTheDocument();
    });

    it('a read not cut says nothing of the kind', () => {
        render(<LinkedFrom view={EMPTY} pages={[]} staffNotes={{ state: 'ok', items: [{ memberId: 11, name: 'Ann Able', admin: true, personnel: false }], more: 0, cut: false }} />);
        expect(screen.queryByText("Couldn't read every staff note linking here.")).toBeNull();
    });
});
