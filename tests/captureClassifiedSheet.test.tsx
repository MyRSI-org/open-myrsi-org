import React, { use } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

// =============================================================================
// The sheet builds the classified net when it opens, from the same places and at the same moment as the roster net's names;
// the operations store, the wiki tree, the live bulletins, and what the screens' reads hold (an Intelligence read's handles,
// a recent record the stores cannot vouch for). An open record is never in it.
// =============================================================================

const h = vi.hoisted(() => ({
    currentUser: { id: 7, name: 'Mira', roleId: 3, isDuty: false, clearanceLevel: { id: 2, level: 2, name: 'L2' }, permissions: [] },
    frameOptions: [] as Array<Record<string, unknown>>,
    ops: [] as unknown[],
    pages: [] as unknown[],
    bulletins: [] as unknown[],
}));

vi.mock('../contexts/HIDPTTContext', () => ({ useHIDPTT: () => ({ isPTTActive: false }) }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ roles: [], orgMeta: { clientRoleId: 9 }, wikiPages: h.pages }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ activeView: 'dashboard' }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [{ id: 7, name: 'Mira' }], shifts: [], myElement: null }) }));
vi.mock('../contexts/OperationsContext', () => ({ useHeldOperations: () => h.ops }));
vi.mock('../contexts/IntelContext', () => ({ useHeldBulletins: () => h.bulletins }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn() } }));
vi.mock('../components/help/report/useReportFrame', () => ({
    useReportFrame: (o: Record<string, unknown>) => { h.frameOptions.push(o); return null; },
}));

const { ReportSheetProvider } = await import('../components/help/report/ReportSheetHost');
const { ReportSheetContext } = await import('../components/help/report/reportSheetContext');
const { forgetHeldClassified, holdCandidates, holdIntelRead } = await import('../lib/capture/heldClassified');
const { SubsetCurrentContext } = await import('../contexts/useWatchSubset');

function Opener() {
    const api = use(ReportSheetContext);
    return <button type="button" onClick={() => api?.openReport('bug')}>Report it</button>;
}

const op = (id: string, name: string, clearanceLevel: number, markers: number) => ({
    id, name, clearanceLevel, limitingMarkers: Array.from({ length: markers }, () => ({ id: 'm1', name: 'Eyes only', code: 'EO' })),
});
const page = (id: string, title: string, level: number) => ({ id, title, classificationLevel: level, limitingMarkers: [] });

beforeEach(() => {
    forgetHeldClassified();
    h.frameOptions = [];
    h.ops = [op('op-1', 'KESTREL strike on Yela outpost', 3, 0), op('op-2', 'Night Owl escort', 0, 1), op('op-3', 'Fuel run to Daymar', 0, 0)];
    h.pages = [page('p1', 'Operation KESTREL ingress plan', 3), page('p2', 'Fuel SOP', 0)];
    h.bulletins = [{ title: 'Ninetails convoy at Yela belt' }];
});
afterEach(cleanup);

describe('the sheet builds the classified net when it opens', () => {
    it('from the stores and what the reads hold, never an open record', () => {
        holdIntelRead('intel_index&limit=25', { intelIndex: [{ id: 's1', kind: 'person', handle: 'DeadeyeDrayton' }] });
        holdCandidates('search:recents', [{ kind: 'wiki', id: 'p9', title: 'Deep Space Relay SOP' }, { kind: 'wiki', id: 'p2', title: 'Fuel SOP' }]);
        render(<ReportSheetProvider><Opener /></ReportSheetProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'Report it' }));
        const opened = h.frameOptions.find((o) => o.enabled === true);
        expect(opened).toBeDefined();
        const titles = opened?.classified as string[];
        expect(titles).toEqual(expect.arrayContaining([
            'KESTREL strike on Yela outpost', 'Night Owl escort', 'Operation KESTREL ingress plan', 'Ninetails convoy at Yela belt', 'DeadeyeDrayton', 'Deep Space Relay SOP',
        ]));
        expect(titles).not.toContain('Fuel run to Daymar');
        expect(titles).not.toContain('Fuel SOP');
    });

    it('taken once, as the sheet opened: a store that changes after does not move it', () => {
        render(<ReportSheetProvider><Opener /></ReportSheetProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'Report it' }));
        const first = h.frameOptions.find((o) => o.enabled === true)?.classified;
        h.ops = [];
        fireEvent.click(screen.getByRole('button', { name: 'Report it' }));
        expect(h.frameOptions.filter((o) => o.enabled === true).every((o) => o.classified === first)).toBe(true);
    });

    it('A wiki tree no screen has followed since it was read vouches for no recent page', () => {
        holdCandidates('search:recents', [{ kind: 'wiki', id: 'p2', title: 'Fuel SOP' }]);
        render(<SubsetCurrentContext value={(subset) => subset !== 'wiki'}><ReportSheetProvider><Opener /></ReportSheetProvider></SubsetCurrentContext>);
        fireEvent.click(screen.getByRole('button', { name: 'Report it' }));
        const titles = h.frameOptions.find((o) => o.enabled === true)?.classified as string[];
        expect(titles).toEqual(expect.arrayContaining(['Operation KESTREL ingress plan', 'Fuel SOP']));
    });
});
