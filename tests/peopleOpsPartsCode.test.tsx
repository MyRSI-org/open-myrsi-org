import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react';

// =============================================================================
// People Ops' first load carries neither the case file, nor Manage › People, nor My unit: each is code of its own
// (lib/preloadable.tsx). Each starts when it is about to be opened, never before: a row that opens a case (the pointer resting on, a
// focus in or a press on the bodies of Action required, Casework and Recruitment's board), the Manage section's tab, the My unit tab;
// and a boot straight onto a case address starts the case file as People Ops' own code lands. Only code moves: nothing is read for it.
// Each mocked module below counts when its code is asked for.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: ['hr:view', 'hr:recruiter'] as string[],
    page: 'needs-you' as string,
    tab: null as string | null,
    peopleOpsCase: null as string | null,
    loaded: { caseFile: 0, manage: 0, unit: 0 },
    reads: [] as string[],
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: 2 }, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: 1 }, refreshHR: async () => undefined }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => false) }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [], hrJobs: [], hrTemplates: [], hrInterviews: [], hrTransfers: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openAddProspectModal: vi.fn(), openCreateJobModal: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        activeView: 'people-ops', peopleOpsPage: h.page, peopleOpsTab: h.tab, peopleOpsAct: null, peopleOpsCase: h.peopleOpsCase,
        openPeopleOps: vi.fn(), replacePeopleOps: vi.fn(), clearPeopleOpsAct: vi.fn(), openConsole: vi.fn(),
        setSelectedCaseFile: vi.fn(), setActiveView: vi.fn(),
    }),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: (subset: string) => {
            h.reads.push(subset);
            if (subset === 'people_needs_you') {
                const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
                const row = {
                    id: '00000000-0000-4000-8000-000000000605', withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'routine',
                    subject: { userId: 45, name: 'Case subject', handle: null }, ladderStage: 'reported', stageId: null, ownerId: 3, outcome: null,
                    createdAt: '2026-10-10T00:00:00.000Z', stageDueAt: null, overdue: false,
                };
                return Promise.resolve({ peopleNeedsYou: { owed: band([]), interviews: band([]), owned: band([row]), unclaimed: band([]), month: null } });
            }
            return new Promise(() => undefined);
        },
        rpc: async () => ({ success: true, data: [] }),
    },
}));
vi.mock('../components/views/peopleOps/caseFile/CaseFilePage', () => ({
    default: ({ caseId }: { caseId: string }) => <div data-testid="case-file-code">{caseId}</div>,
}));
vi.mock('../components/views/peopleOps/manage/ManagePeoplePage', () => ({ default: () => <div data-testid="manage-code" /> }));
vi.mock('../components/views/personnel/unit/UnitPage', () => ({ default: () => null, OwnUnitPage: () => <div data-testid="own-unit-code" /> }));
// Every load a preloadable makes is counted by the module it names (a mocked module is answered from the registry once asked,
// so the count is taken at the loader, the moment the code is asked for).
vi.mock('../lib/preloadable', async (orig) => {
    const real = await orig<typeof import('../lib/preloadable')>();
    const part = (source: string): keyof typeof h.loaded | null =>
        (source.includes('CaseFilePage') ? 'caseFile' : source.includes('ManagePeoplePage') ? 'manage' : source.includes('UnitPage') ? 'unit' : null);
    return {
        ...real,
        preloadable: ((load: () => Promise<unknown>, opts?: Parameters<typeof real.preloadable>[1]) => {
            const which = part(String(load));
            return real.preloadable((() => { if (which) h.loaded[which] += 1; return load(); }) as Parameters<typeof real.preloadable>[0], opts);
        }) as typeof real.preloadable,
    };
});

const CASE = '00000000-0000-4000-8000-000000000605';
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => { setTimeout(r, 0); }); });
const loadView = async () => (await import('../components/views/peopleOps/shell/PeopleOpsView')).default;

beforeEach(() => {
    vi.resetModules();
    h.perms = ['hr:view', 'hr:recruiter'];
    h.page = 'needs-you';
    h.tab = null;
    h.peopleOpsCase = null;
    h.loaded = { caseFile: 0, manage: 0, unit: 0 };
    h.reads = [];
    window.history.replaceState(null, '', '/');
});
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

describe('People Ops loads without the three parts', () => {
    it('the shell names none of the three in a static import (each is its own chunk in the build)', () => {
        const source = fs.readFileSync(path.resolve(__dirname, '../components/views/peopleOps/shell/PeopleOpsView.tsx'), 'utf8');
        const statics = [...source.matchAll(/^import[^;]*?from\s+'([^']+)'/gms)].map((m) => m[1]);
        expect(statics.filter((p) => /CaseFilePage|ManagePeoplePage|unit\/UnitPage/.test(p))).toEqual([]);
        expect(source).toContain("import('../caseFile/CaseFilePage')");
        expect(source).toContain("import('../manage/ManagePeoplePage')");
        expect(source).toContain("import('../../personnel/unit/UnitPage')");
    });


    it('Action required drawn: none of the three is asked for', async () => {
        const PeopleOpsView = await loadView();
        render(<PeopleOpsView />);
        await flush();
        expect(document.querySelector('[data-needs-you-band="yours"] [data-needs-you-row]')).not.toBeNull();
        expect(h.loaded).toEqual({ caseFile: 0, manage: 0, unit: 0 });
    });

    it('a focus on a row that opens a case starts the case file\'s code, and nothing is read for it', async () => {
        const PeopleOpsView = await loadView();
        render(<PeopleOpsView />);
        await flush();
        const reads = h.reads.length;
        const open = document.querySelector('[data-needs-you-band="yours"] [data-needs-you-row] button') as HTMLElement;
        fireEvent.focus(open);
        await flush();
        expect(h.loaded.caseFile).toBe(1);
        expect(h.reads.length).toBe(reads);
        expect(h.loaded.manage + h.loaded.unit).toBe(0);
    });

    it('The pointer resting on the Manage section starts Manage › People\'s code', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            const PeopleOpsView = await loadView();
            render(<PeopleOpsView />);
            await flush();
            const manage = screen.getByRole('link', { name: /^Manage/ });
            fireEvent.pointerEnter(manage);
            fireEvent.pointerLeave(manage);
            await act(async () => { await vi.advanceTimersByTimeAsync(200); });
            expect(h.loaded.manage).toBe(0);
            fireEvent.pointerEnter(manage);
            await act(async () => { await vi.advanceTimersByTimeAsync(100); });
            await flush();
            expect(h.loaded.manage).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('a focus on the My unit tab starts its code', async () => {
        h.page = 'openings';
        h.tab = 'openings';
        const PeopleOpsView = await loadView();
        render(<PeopleOpsView />);
        await flush();
        expect(h.loaded.unit).toBe(0);
        fireEvent.focus(screen.getByRole('tab', { name: 'My unit' }));
        await flush();
        expect(h.loaded.unit).toBe(1);
    });

    it('each part is drawn when its page is opened, its code asked for then', async () => {
        h.page = 'manage';
        h.tab = 'members';
        const PeopleOpsView = await loadView();
        render(<PeopleOpsView />);
        expect(await screen.findByTestId('manage-code')).toBeInTheDocument();
        expect(h.loaded.manage).toBe(1);
    });
});

describe('a boot straight onto a case', () => {
    it('its file\'s code starts as People Ops\' own lands, before anything is drawn, and the case is drawn at once', async () => {
        window.history.replaceState(null, '', `/?view=people-ops&case=${CASE}`);
        const PeopleOpsView = await loadView();
        await flush();
        expect(h.loaded.caseFile).toBe(1);
        expect(h.loaded.manage + h.loaded.unit).toBe(0);
        h.peopleOpsCase = CASE;
        render(<PeopleOpsView />);
        expect(screen.getByTestId('case-file-code')).toHaveTextContent(CASE);
        expect(h.loaded.caseFile).toBe(1);
    });

    it('any other address: the case file is not started', async () => {
        window.history.replaceState(null, '', '/?view=people-ops&page=casework');
        await loadView();
        await flush();
        expect(h.loaded.caseFile).toBe(0);
    });

    it('a Government court case (`view=government&case=`) is not People Ops\' case: nothing is started', async () => {
        window.history.replaceState(null, '', `/?view=government&page=cases&case=${CASE}`);
        await loadView();
        await flush();
        expect(h.loaded.caseFile).toBe(0);
    });
});
