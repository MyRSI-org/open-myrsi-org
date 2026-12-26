import React from 'react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen, within, act } from '@testing-library/react';

// =============================================================================
// What the classified net could not reach, each through the REAL component and the real takeSnapshot + prepareFrame +
// frameSvg.
//
// - Intelligence drawn outside the Intelligence views: the risk verdict (the MDT on Dispatch, the request's caution rail) and
//   the dispatch subject strip. Their words are in no net (a report's summary, an advisory's instruction, a walk-in's handle):
//   the mark alone keeps them out.
// - An operation the centre names by a cut ("Overlaps KESTREL"), a PIN operation and a draft: the mark on the cut, and the net
//   holding the cuts the centre makes.
// - An operation named by a read outside the operations store (the store is a window): the read carries its marking.
// - Search's recents: the re-check's answer says whether a wiki page or an operation is classified, so an open page titled with
//   a common word is never netted when the wiki tree has not been read.
//
// Each case: a control (the DOM holds the words), then the words absent from the copy and the SVG, and an open record's kept.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['intel:view', 'intel:create', 'request:dispatch', 'operations:view', 'finance:manage']),
    getStateSubset: vi.fn(),
    rpcAction: (async () => []) as (action: string, payload?: unknown) => Promise<unknown>,
}));

const iso = (v?: string | null) => String(v ?? '');
const FMT = Object.assign(iso, { date: iso, time: () => '02:41', prefs: {} });

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, name: 'Pilot Seven', role: 'Member', organizationId: 'org-ours', clearanceLevel: { level: 5 }, limitingMarkers: [] }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => FMT,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: {} }, rpcAction: h.rpcAction, wikiPages: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: null, governmentConfig: null }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [], limitingMarkers: [], dutyMode: 'off', myShift: null }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn(), viewOperationDetails: vi.fn(), openFinances: vi.fn() }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }), useHeldOperations: () => [] }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: h.getStateSubset } }));

const { takeSnapshot, prepareFrame } = await import('../lib/capture/frameClone');
const { buildNameNet, EMPTY_NAME_NET } = await import('../lib/capture/frameNets');
const { frameSvg } = await import('../lib/capture/drawFrame');
const { forgetHeldClassified, heldCandidates, heldClassified } = await import('../lib/capture/heldClassified');
const { classifiedTitlesOf } = await import('../components/help/report/classifiedTitles');
const { holdRecentsForTheNet, landRecheckAnswer } = await import('../hooks/useSearchRecents');
const { isClassifiedOperation } = await import('../lib/operations/classified');
const MDTPanel = (await import('../components/views/operations/dispatch/MDTPanel')).default;
const SubjectStrip = (await import('../components/views/operations/dispatch/SubjectStrip')).default;
const RequestCautionRail = (await import('../components/views/operations/requests/RequestCautionRail')).default;
const { SubjectChipGateContext } = await import('../components/shared/ui/surface/subjectChipGate');
const LaneRow = (await import('../components/views/operations/centre/LaneRow')).default;
const { ReadyRow } = await import('../components/views/finances/desk/DeskRows');
const SettlePage = (await import('../components/views/finances/settle/SettlePage')).default;
const { HistoryEntry } = await import('../components/views/personnel/record/HistoryStream');
const { buildHistory } = await import('../components/views/personnel/record/recordFormat');
const { pickHistoryPage } = await import('../lib/recordHistory');

type NameNet = ReturnType<typeof buildNameNet>;
type Stores = Parameters<typeof classifiedTitlesOf>[0];

/** The net as ReportSheetHost builds it when the sheet opens: the stores, what the reads hold, the candidates. */
const sheetNet = (stores: Stores = {}): NameNet => buildNameNet([], new Set([7]), classifiedTitlesOf({
    ...stores, held: heldClassified(), candidates: heldCandidates(),
}));

const words = (n: Node) => (n.textContent ?? '').replace(/\s+/g, ' ');
async function picture(view: string, names: NameNet) {
    const snap = takeSnapshot({ view, names });
    const copy = prepareFrame(snap, { reveal: false, brush: [] });
    const svg = await frameSvg({ snapshot: snap, reveal: false, brush: [] }, { font: false });
    return { copy: words(copy), svg: words(svg) };
}
const held = (s: readonly string[]) => { for (const w of s) expect(document.body.textContent).toContain(w); };
const expectOut = (p: { copy: string; svg: string }, secrets: readonly string[]) => {
    for (const s of secrets) { expect(p.copy).not.toContain(s); expect(p.svg).not.toContain(s); }
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

function Shell({ children }: { children?: React.ReactNode }) {
    return <div><header><span data-capture-chrome="">Org header</span></header><main data-capture-content=""><p>Page body</p>{children}</main></div>;
}

const realToDataUrl = HTMLCanvasElement.prototype.toDataURL;
beforeAll(() => { HTMLCanvasElement.prototype.toDataURL = () => 'data:,'; });
afterAll(() => { HTMLCanvasElement.prototype.toDataURL = realToDataUrl; });
beforeEach(() => {
    forgetHeldClassified();
    h.getStateSubset.mockReset();
});
afterEach(cleanup);

// ── Intelligence drawn outside the Intelligence views ────────────────────────────────────────────────────────────────

const SUBJECT_ID = '5ab1ec70-0000-4000-8000-000000000001';
const HANDLE = 'DeadeyeDrayton';
const SUMMARY = 'Dumped stolen cargo at Grim HEX with two Cutlasses';
const INSTRUCTION = 'Do not engage alone; call the watch officer';
const peekAnswer = {
    intelPeek: {
        subject: { id: SUBJECT_ID, kind: 'person', handle: HANDLE },
        word: 'hostile', confidence: 'corroborated', records: 2, lastAt: '2026-11-10T00:00:00Z',
        advisory: { severity: 'high', instruction: INSTRUCTION },
        latest: [{ id: 'r1', kind: 'report', summary: SUMMARY, at: '2026-11-10T00:00:00Z', state: 'accepted', by: null }],
    },
};
const indexPage = {
    intelIndex: [{ id: SUBJECT_ID, kind: 'person', handle: HANDLE, word: 'hostile', confidence: 'corroborated', clearsAll: true, records: 2, lastAt: null, openAdvisory: true, nextStepAt: null }],
    intelIndexNext: null, intelIndexMeta: { cap: 100, returned: 1, saturated: false, oldestIncludedAt: null }, intelIndexCounts: {}, intelIndexFigures: {}, intelIndexAbove: 0,
};
const answerReads = () => h.getStateSubset.mockImplementation(async (q: string) => (
    q.startsWith('intel_index') ? indexPage : q.startsWith('intel_peek') ? peekAnswer : new Promise(() => {})));

describe('Intelligence on Dispatch and on a request: the verdict and the subject strip are blocks', () => {
    it('the MDT (view `dispatch`): the evidence, the advisory and the verdict foot are out; the MDT and its form stay', async () => {
        answerReads();
        render(<Shell><SubjectChipGateContext value={{ canOpen: true, open: vi.fn() }}><MDTPanel target={HANDLE} canViewIntel onChangeTarget={vi.fn()} /></SubjectChipGateContext></Shell>);
        const found = await screen.findByTestId('mdt-found');
        await within(found).findByTestId('mdt-evidence');
        held([HANDLE, SUMMARY, INSTRUCTION, 'Hostile · Corroborated']);
        const p = await picture('dispatch', sheetNet());
        expectOut(p, [HANDLE, SUMMARY, INSTRUCTION, 'Corroborated']);
        expect(p.copy).toContain('Look up');
    });

    it('the request\'s caution rail (view `request-detail`): the handle, the evidence and the advisory are out; the reason box stays', async () => {
        answerReads();
        render(<Shell><SubjectChipGateContext value={{ canOpen: true, open: vi.fn() }}><RequestCautionRail
            verdict={{ state: 'checked', subject: { id: SUBJECT_ID, handle: HANDLE, kind: 'person' }, word: 'hostile', confidence: 'corroborated', records: 2 } as never}
            onAccept={vi.fn()} onRefuse={vi.fn()} busy={false} accepting={false}
        /></SubjectChipGateContext></Shell>);
        await screen.findByTestId('rail-evidence');
        held([HANDLE, SUMMARY, INSTRUCTION]);
        const p = await picture('request-detail', EMPTY_NAME_NET);
        expectOut(p, [HANDLE, SUMMARY, INSTRUCTION, 'Corroborated']);
        expect(p.copy).toContain('Why you are taking it anyway');
    });

    it('the MDT on a subject not yet assessed: the record count on file is out', async () => {
        h.getStateSubset.mockImplementation(async (q: string) => (q.startsWith('intel_index')
            ? { ...indexPage, intelIndex: [{ ...indexPage.intelIndex[0], word: null, confidence: null, records: 7 }] }
            : new Promise(() => {})));
        render(<Shell><SubjectChipGateContext value={{ canOpen: true, open: vi.fn() }}><MDTPanel target={HANDLE} canViewIntel onChangeTarget={vi.fn()} /></SubjectChipGateContext></Shell>);
        await screen.findByTestId('mdt-not-checked');
        held(['Not checked · 7 records']);
        const p = await picture('dispatch', sheetNet());
        expectOut(p, ['7 records', HANDLE]);
    });

    it('A walk-in\'s handle and Intelligence\'s word are out', async () => {
        render(<Shell><SubjectStrip requests={[{ id: 'req-7f3a9c21-0000', clientId: 99, client: null, unregisteredClientRsiHandle: HANDLE, assessment: 'hostile', location: null }] as never} /></Shell>);
        held([HANDLE, 'Hostile', 'Client on incident']);
        const p = await picture('dispatch', sheetNet());
        expectOut(p, [HANDLE, 'Hostile', 'Client on incident']);
        expect(p.copy).toContain('Subjects on live incidents');
    });
});

// ── The operations centre: a cut name, a PIN operation, a draft ──────────────────────────────────────────────────────

const start = new Date(Date.now() + 30 * 3_600_000).toISOString();
const end = new Date(Date.now() + 33 * 3_600_000).toISOString();
const sched = (over: Record<string, unknown>) => ({
    id: 'aaaaaaaa-1111-4222-8333-444455556666', name: 'Fuel run to Daymar', status: 'Scheduled', type: 'Logistics',
    startTime: start, scheduledStart: start, scheduledEnd: end, participants: [], clearanceLevel: 0, limitingMarkers: [], ...over,
});
const KESTREL_FULL = 'OP KESTREL — Yela strike';
const CLASSIFIED_OP = sched({ id: 'cccccccc-1111-4222-8333-444455556666', name: KESTREL_FULL, type: 'Combat', clearanceLevel: 3 });
const OPEN_OP = sched({});
const PIN_NAME = 'NIGHTFALL extraction at Orison';
const PIN_OP = sched({ id: 'dddddddd-1111-4222-8333-444455556666', name: PIN_NAME, isSpecial: true });
const DRAFT_NAME = 'Tempest convoy rehearsal';
const DRAFT_OP = sched({ id: 'eeeeeeee-1111-4222-8333-444455556666', name: DRAFT_NAME, status: 'Planning' });
const laneRow = (op: unknown, overlaps?: unknown) => (
    <LaneRow op={op as never} {...(overlaps ? { overlaps: overlaps as never } : {})} lane="later" now={Date.now()} onOpen={() => undefined} onCta={() => undefined} />
);

describe('the operations centre', () => {
    it('an open row that overlaps a classified operation: the cut name ("KESTREL") is out by its mark alone; the open row stays', async () => {
        render(<Shell>{laneRow(OPEN_OP, CLASSIFIED_OP)}</Shell>);
        held(['Overlaps KESTREL']);
        const p = await picture('operations', EMPTY_NAME_NET);
        expectOut(p, ['KESTREL']);
        expect(p.copy).toContain('Fuel run to Daymar');
        expect(p.copy).toContain('Overlaps');
    });

    it('the net holds the cuts the centre makes of a classified operation\'s name (a refusal line, the move question)', async () => {
        render(<Shell><p>OP KESTREL: That seat is taken.</p><p>Move OP KESTREL?</p><p>Overlaps KESTREL</p><p>Fuel run to Daymar</p></Shell>);
        const p = await picture('operations', sheetNet({ operations: [CLASSIFIED_OP, OPEN_OP] as never }));
        expectOut(p, ['KESTREL']);
        expect(p.copy).toContain('That seat is taken.');
        expect(p.copy).toContain('Fuel run to Daymar');
    });

    it('a PIN operation and a draft are classified (the projection refuses both off their roster); a PIN stub is not', () => {
        expect(isClassifiedOperation(PIN_OP)).toBe(true);
        expect(isClassifiedOperation(DRAFT_OP)).toBe(true);
        expect(isClassifiedOperation({ ...PIN_OP, withheld: 'code' })).toBe(false);
        expect(isClassifiedOperation(OPEN_OP)).toBe(false);
        expect(classifiedTitlesOf({ operations: [PIN_OP, DRAFT_OP, OPEN_OP] as never })).toEqual(expect.arrayContaining([PIN_NAME, DRAFT_NAME]));
        expect(classifiedTitlesOf({ operations: [OPEN_OP] as never })).toEqual([]);
    });

    it('a PIN operation the reporter sits on: its row is a block by its mark alone; an open row stays', async () => {
        render(<Shell>{laneRow(PIN_OP)}{laneRow(OPEN_OP)}</Shell>);
        held([PIN_NAME]);
        const p = await picture('operations', EMPTY_NAME_NET);
        expectOut(p, [PIN_NAME, 'NIGHTFALL']);
        expect(p.copy).toContain('Fuel run to Daymar');
    });
});

// ── An operation named by a read outside the operations store ────────────────────────────────────────────────────────

const OLD = 'BLACKOUT raid on the Pyro gate';
const OPEN_OLD = 'Salvage sweep at Yela';
const ready = (id: string, name: string, classified: boolean) => ({
    id, name, settleReadyAt: '2025-01-10T00:00:00Z', tracksUec: true, totalUec: 120000, totalCosts: 0, ...(classified ? { classified: true as const } : {}),
});

describe('a classified operation the store does not hold (the store is a window), named by its own read', () => {
    it('Finances › Desk: a ready row the read marks classified is out with nothing in the net; an open one stays', async () => {
        render(<Shell>
            <ReadyRow op={ready('op-old', OLD, true)} onSettle={() => undefined} now={Date.now()} fmt={{ date: iso }} index={0} />
            <ReadyRow op={ready('op-open', OPEN_OLD, false)} onSettle={() => undefined} onOpenOp={() => undefined} now={Date.now()} fmt={{ date: iso }} index={1} />
            <ReadyRow op={ready('op-old2', 'GHOSTLIGHT recovery', true)} onSettle={() => undefined} onOpenOp={() => undefined} now={Date.now()} fmt={{ date: iso }} index={2} />
        </Shell>);
        held([OLD, OPEN_OLD, 'GHOSTLIGHT recovery']);
        const p = await picture('finances', EMPTY_NAME_NET);
        expectOut(p, [OLD, 'GHOSTLIGHT recovery']);
        expect(p.copy).toContain(OPEN_OLD);
    });

    it("the Settle page from the desk: a classified operation's page is a classified view (drawn as shapes, its crumbs and name out, as its record is); an open one's name stays", async () => {
        h.rpcAction = async (action) => { if (action === 'finance:list_accounts') return []; throw new Error('not now'); };
        render(<Shell><SettlePage operationId="op-old" operationName={OLD} classified onOperations={() => undefined} onOperation={() => undefined} onSettled={() => undefined} /></Shell>);
        await settle();
        held([OLD]);
        const p = await picture('finances', EMPTY_NAME_NET);
        expectOut(p, [OLD]);
        expect(p.copy).not.toContain('Operations');
        cleanup();
        render(<Shell><SettlePage operationId="op-open" operationName={OPEN_OLD} onOperations={() => undefined} onOperation={() => undefined} onSettled={() => undefined} /></Shell>);
        await settle();
        expect((await picture('finances', EMPTY_NAME_NET)).copy).toContain(OPEN_OLD);
    });

    it('the member record carries the marking from the wire to the row: a history page lands it, the history builds it', () => {
        const opId = 'ffffffff-1111-4222-8333-444455556666';
        const openId = 'ffffffff-1111-4222-8333-444455556667';
        const at = '2025-01-10T00:00:00+00:00';
        const page = pickHistoryPage({ state: 'ok', data: { rows: [
            { id: opId, name: OLD, status: 'Concluded', at, role: null, classified: true },
            { id: openId, name: OPEN_OLD, status: 'Concluded', at, role: null },
        ], next: null } }, 'operations');
        if (!page) throw new Error('the page did not land');
        expect(page.rows.map((r) => r.classified ?? null)).toEqual([true, null]);
        const none = { state: 'unavailable' };
        const rows = buildHistory({ operations: { state: 'ok', data: page.rows }, requests: none, positions: none, events: none, certifications: [], commendations: [] } as never);
        expect(Object.fromEntries(rows.map((r) => (r.kind === 'operations' ? [r.title, r.classified ?? null] : ['other', null])))).toEqual({ [OLD]: true, [OPEN_OLD]: null });
    });

    it('the member record\'s history: a classified operation\'s title is out (opener or not); an open one stays', async () => {
        const row = (id: string, title: string, classified: boolean) => ({
            key: `op-${id}`, kind: 'operations' as const, id, at: '2025-01-10T00:00:00Z', title, detail: null, status: 'Closed', ...(classified ? { classified: true as const } : {}),
        });
        const opId = 'ffffffff-1111-4222-8333-444455556666';
        render(<Shell><ul>
            <HistoryEntry row={row(opId, OLD, true)} prefs={{ timezone: 'UTC' }} openers={{ operation: () => undefined }} />
            <HistoryEntry row={row('a', 'GHOSTLIGHT recovery', true)} prefs={{ timezone: 'UTC' }} />
            <HistoryEntry row={row('b', OPEN_OLD, false)} prefs={{ timezone: 'UTC' }} />
        </ul></Shell>);
        held([OLD, 'GHOSTLIGHT recovery', OPEN_OLD]);
        const p = await picture('member-record', EMPTY_NAME_NET);
        expectOut(p, [OLD, 'GHOSTLIGHT recovery']);
        expect(p.copy).toContain(OPEN_OLD);
    });
});

// ── Search's recents: judged by the re-check's own marking ───────────────────────────────────────────────────────────

describe('Search\'s recents: a wiki page or an operation is judged by the marking the re-check answered', () => {
    const FLEET = '5a000000-0000-4000-8000-0000000000f1';
    const SECRET = '5a000000-0000-4000-8000-0000000000f2';
    const UNSAID = '5a000000-0000-4000-8000-0000000000f3';
    const OP_SECRET = 'a0000000-0000-4000-8000-000000000009';
    const rec = (kind: 'wiki' | 'operation', id: string, title: string, classified?: boolean) => ({
        kind, id, title, sub: '', link: kind === 'wiki' ? `?view=wiki&page=${id}` : `?view=operation-detail&operation=${id}`,
        ...(classified === undefined ? {} : { classified }),
    });
    const page = () => (
        <Shell>
            <nav><span>Home</span><span>Fleet</span></nav>
            <h1>Fleet readiness</h1>
            <p>Ironclad routes</p><p>Quiet harbour notes</p><p>Hollow Moon</p>
        </Shell>
    );

    it('the wiki tree not read this session: an open page ("Fleet") stays; a classified page and operation are out; one unsaid fails closed', async () => {
        const asked = [{ kind: 'wiki', id: FLEET }, { kind: 'wiki', id: SECRET }, { kind: 'operation', id: OP_SECRET }, { kind: 'wiki', id: UNSAID }] as const;
        const landed = landRecheckAnswer({ records: [
            rec('wiki', FLEET, 'Fleet', false), rec('wiki', SECRET, 'Ironclad routes', true),
            rec('operation', OP_SECRET, 'Hollow Moon', true), rec('wiki', UNSAID, 'Quiet harbour notes'),
        ], failed: [] }, asked as never);
        if (!landed) throw new Error('the answer did not land');
        expect(landed.records.map((r) => r.classified)).toEqual([false, true, true, undefined]);
        holdRecentsForTheNet(landed.records);
        render(page());
        held(['Fleet readiness', 'Ironclad routes', 'Hollow Moon', 'Quiet harbour notes']);
        const p = await picture('fleet', sheetNet({ wikiPages: [], operations: [] }));
        expect(p.copy).toContain('Fleet readiness');
        // Every 'Fleet' stays: the nav's and the heading's.
        expect(p.copy.match(/Fleet/g)?.length).toBe(2);
        expectOut(p, ['Ironclad routes', 'Hollow Moon', 'Quiet harbour notes']);
    });

    it('a classified answer for an open-looking store row still nets (the answer is the newer word)', async () => {
        holdRecentsForTheNet([rec('wiki', FLEET, 'Fleet', true)] as never);
        render(page());
        const p = await picture('fleet', sheetNet({ wikiPages: [{ id: FLEET, title: 'Fleet', classificationLevel: 0, limitingMarkers: [] }] as never }));
        expectOut(p, ['Fleet readiness']);
    });
});
