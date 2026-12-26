import React, { use, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';

// =============================================================================
// Picture reach by relation: what the report sheet's host hands the sheet when it opens. The one record's id (`frameRecord`)
// and the page as drawn (`frameDrawn`, lib/support/drawnRelation.ts), taken once, as the address and the page held them. A
// PIN operation's stub names nothing: its address draws the Operations board under the code dialog.
// =============================================================================

const h = vi.hoisted(() => ({
    nav: { activeView: 'operation-detail', selectedOperation: null, selectedUnitDetailId: null, wikiPageId: null } as {
        activeView: string; selectedOperation: unknown; selectedUnitDetailId: number | null; wikiPageId: string | null;
        selectedEventId?: string | null; marketplaceRecord?: { kind: string; id: string } | null; fleetHull?: number | null;
        academyRecord?: { kind: string; id: string; phase?: string } | null;
    },
    props: [] as Array<Record<string, unknown>>,
    currentUser: { id: 105, name: 'Mira', roleId: 3, isDuty: false, clearanceLevel: null, permissions: [] },
}));
vi.mock('../contexts/HIDPTTContext', () => ({ useHIDPTT: () => ({ isPTTActive: false }) }));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ currentUser: h.currentUser }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ roles: [], orgMeta: { clientRoleId: 9 } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => h.nav }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], shifts: [], myElement: null }) }));
vi.mock('../components/help/report/useReportFrame', () => ({ useReportFrame: () => null }));
vi.mock('../components/help/report/ReportSheet', () => ({ default: (p: Record<string, unknown>) => { h.props.push(p); return null; } }));

const { ReportSheetProvider } = await import('../components/help/report/ReportSheetHost');
const { ReportSheetContext } = await import('../components/help/report/reportSheetContext');
const { holdDrawnRelation } = await import('../lib/support/drawnRelation');

const OP = 'c0000000-0000-4000-8000-000000000001';

function Opener() {
    const api = use(ReportSheetContext);
    useEffect(() => { api?.openReport('bug'); }, [api]);
    return null;
}
async function sheetProps(): Promise<Record<string, unknown>> {
    render(<ReportSheetProvider><Opener /></ReportSheetProvider>);
    await waitFor(() => expect(h.props.length).toBeGreaterThan(0));
    return h.props[h.props.length - 1];
}

const releases: Array<() => void> = [];
beforeEach(() => { h.props = []; });
afterEach(() => {
    cleanup();
    while (releases.length > 0) releases.pop()?.();
});

describe('the one record and the page as drawn, handed to the sheet when it opens', () => {
    it("an operation's page: its id and the tie its page was drawn with", async () => {
        h.nav = { activeView: 'operation-detail', selectedOperation: { id: OP }, selectedUnitDetailId: null, wikiPageId: null };
        releases.push(holdDrawnRelation('operation', OP, { tie: 'deputy', awards: true }));
        expect(await sheetProps()).toMatchObject({ frameRecord: OP, frameDrawn: { tie: 'deputy', awards: true } });
    });
    it("a PIN operation's stub: nothing, whatever a page holds", async () => {
        h.nav = { activeView: 'operation-detail', selectedOperation: { id: OP, withheld: 'code' }, selectedUnitDetailId: null, wikiPageId: null };
        releases.push(holdDrawnRelation('operation', OP, { tie: 'roster' }));
        expect(await sheetProps()).toMatchObject({ frameRecord: null, frameDrawn: null });
    });
    it("a unit's page: its id as text and the access its page was drawn with; no page held, no drawn value", async () => {
        h.nav = { activeView: 'unit-detail', selectedOperation: null, selectedUnitDetailId: 10, wikiPageId: null };
        releases.push(holdDrawnRelation('unit', 10, { tie: 'member', owes: true }));
        expect(await sheetProps()).toMatchObject({ frameRecord: '10', frameDrawn: { tie: 'member', owes: true } });
        cleanup();
        h.props = [];
        h.nav = { activeView: 'unit-detail', selectedOperation: null, selectedUnitDetailId: 11, wikiPageId: null };
        expect(await sheetProps()).toMatchObject({ frameRecord: '11', frameDrawn: null });
    });
    it("a wiki page: its id and the targets the page drew live; the Wiki's home names nothing", async () => {
        const PAGE = 'e0000000-0000-4000-8000-000000000001';
        h.nav = { activeView: 'wiki', selectedOperation: null, selectedUnitDetailId: null, wikiPageId: PAGE };
        releases.push(holdDrawnRelation('wiki', PAGE, { tie: 'reader', reads: ['record:d0000000-0000-4000-8000-000000000001'] }));
        expect(await sheetProps()).toMatchObject({ frameRecord: PAGE, frameDrawn: { tie: 'reader', reads: ['record:d0000000-0000-4000-8000-000000000001'] } });
        cleanup();
        h.props = [];
        h.nav = { activeView: 'wiki', selectedOperation: null, selectedUnitDetailId: null, wikiPageId: null };
        expect(await sheetProps()).toMatchObject({ frameRecord: null, frameDrawn: null });
    });
    it("a hull's page on the Fleet: its id as text and the record held; the register with no hull open names nothing", async () => {
        const none = { selectedOperation: null, selectedUnitDetailId: null, wikiPageId: null };
        releases.push(holdDrawnRelation('hull', '41', { tie: 'listed', reads: [] }));
        const cases: Array<[typeof h.nav, Record<string, unknown>]> = [
            [{ activeView: 'fleet', ...none, fleetHull: 41 }, { frameRecord: '41', frameDrawn: { tie: 'listed', reads: [] } }],
            [{ activeView: 'fleet', ...none, fleetHull: null }, { frameRecord: null, frameDrawn: null }],
        ];
        for (const [nav, want] of cases) {
            cleanup();
            h.props = [];
            h.nav = nav;
            expect(await sheetProps(), JSON.stringify(nav)).toMatchObject(want);
        }
    });
    it("an event's page and a listing's page: their ids and the page held; the Events tab, a contract and a trading record name nothing", async () => {
        const EVENT = 'f1000000-0000-4000-8000-000000000001';
        const LISTING = 'f2000000-0000-4000-8000-000000000001';
        const none = { selectedOperation: null, selectedUnitDetailId: null, wikiPageId: null };
        releases.push(holdDrawnRelation('event', EVENT, { tie: 'reader', reads: [] }));
        releases.push(holdDrawnRelation('listing', LISTING, { tie: 'reader', reads: [] }));
        const cases: Array<[typeof h.nav, Record<string, unknown>]> = [
            [{ activeView: 'event-detail', ...none, selectedEventId: EVENT }, { frameRecord: EVENT, frameDrawn: { tie: 'reader', reads: [] } }],
            [{ activeView: 'event-detail', ...none, selectedEventId: null }, { frameRecord: null, frameDrawn: null }],
            [{ activeView: 'marketplace', ...none, marketplaceRecord: { kind: 'listing', id: LISTING } }, { frameRecord: LISTING, frameDrawn: { tie: 'reader', reads: [] } }],
            [{ activeView: 'marketplace', ...none, marketplaceRecord: { kind: 'contract', id: LISTING } }, { frameRecord: null, frameDrawn: null }],
            [{ activeView: 'marketplace', ...none, marketplaceRecord: { kind: 'seller', id: LISTING } }, { frameRecord: null, frameDrawn: null }],
            [{ activeView: 'marketplace', ...none, marketplaceRecord: null }, { frameRecord: null, frameDrawn: null }],
        ];
        for (const [nav, want] of cases) {
            cleanup();
            h.props = [];
            h.nav = nav;
            expect(await sheetProps(), JSON.stringify(nav)).toMatchObject(want);
        }
    });
    it("a course's page: its id and the page held; its workspace, a run, an enrolment and a training record name nothing", async () => {
        const COURSE = 'f3000000-0000-4000-8000-000000000001';
        const none = { selectedOperation: null, selectedUnitDetailId: null, wikiPageId: null };
        releases.push(holdDrawnRelation('course', COURSE, { tie: 'reader', reads: [] }));
        const cases: Array<[typeof h.nav, Record<string, unknown>]> = [
            [{ activeView: 'academy', ...none, academyRecord: { kind: 'course', id: COURSE } }, { frameRecord: COURSE, frameDrawn: { tie: 'reader', reads: [] } }],
            [{ activeView: 'academy', ...none, academyRecord: { kind: 'course', id: COURSE, phase: 'build' } }, { frameRecord: null, frameDrawn: null }],
            [{ activeView: 'academy', ...none, academyRecord: { kind: 'run', id: COURSE } }, { frameRecord: null, frameDrawn: null }],
            [{ activeView: 'academy', ...none, academyRecord: { kind: 'enrolment', id: COURSE } }, { frameRecord: null, frameDrawn: null }],
            [{ activeView: 'academy', ...none, academyRecord: { kind: 'member', id: '5' } }, { frameRecord: null, frameDrawn: null }],
            [{ activeView: 'academy', ...none, academyRecord: null }, { frameRecord: null, frameDrawn: null }],
        ];
        for (const [nav, want] of cases) {
            cleanup();
            h.props = [];
            h.nav = nav;
            expect(await sheetProps(), JSON.stringify(nav)).toMatchObject(want);
        }
    });
});
