import React from 'react';
import { createPortal } from 'react-dom';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { render, act, cleanup, screen, fireEvent } from '@testing-library/react';

// =============================================================================
// The surfaces the review found drawing rule-1 and rule-2 words into the picture, each through the REAL component, the real
// takeSnapshot + prepareFrame + frameSvg. Each test asserts what the picture leaves out, and a control what it keeps.
// =============================================================================

// The one Intelligence read here: the Bulletins page's live list; nothing else reads.
const liveBulletins = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('../services/apiService', () => ({
    default: {
        getWikiDrafts: vi.fn(async () => ({ wikiDrafts: { drafts: [], draft: null } })), uploadOrgMedia: vi.fn(), uploadMedia: vi.fn(),
        getStateSubset: vi.fn(async (q: string) => {
            if (q.startsWith('intel_bulletins&state=live')) return { intelBulletins: liveBulletins.rows, intelBulletinsNext: null };
            if (q.startsWith('intel_bulletins&state=filed')) return { intelBulletins: [], intelBulletinsNext: null };
            throw new Error(`no read for ${q}`);
        }),
    },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined, confirm: async () => true }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Unrestricted' }, { level: 3, name: 'Secret' }], limitingMarkers: [], allUsers: [] }) }));
const wikiHome = vi.hoisted(() => ({ value: { status: 'ready', data: null as unknown, retry: () => undefined } }));
vi.mock('../contexts/WikiContext', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useWikiHome: () => wikiHome.value }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => `at ${String(s ?? '')}`, { date: (s?: string | null) => String(s ?? ''), time: () => '02:41', prefs: {} });
    return {
        useFormatDate: () => fmt,
        useAuth: () => ({ hasPermission: () => true, currentUser: { id: 7, clearanceLevel: { level: 5 }, limitingMarkers: [] } }),
    };
});
const stableRpc = vi.hoisted(() => ({ rpcAction: async () => [] }));
vi.mock('../contexts/DataContext', () => ({ useData: () => stableRpc }));
// The real chips carry data-capture="name" on their root; so do these.
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-capture="name">{person?.name}</span>,
    MemberAvatar: () => null,
}));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-capture="name">{subject.handle}</span> }));

import { takeSnapshot, prepareFrame } from '../lib/capture/frameClone';
import { buildNameNet, EMPTY_NAME_NET, type NameNet } from '../lib/capture/frameNets';
import { sweepFrame } from '../lib/capture/frameSweep';
import { frameSvg } from '../lib/capture/drawFrame';
import BulletinsPage from '../components/views/intel/bulletins/BulletinsPage';
import CaseFileView from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase } from '../components/views/peopleOps/caseFile/caseFileModel';
import ReportRow from '../components/views/search/rows/ReportRow';
import AdvisoryRow from '../components/views/search/rows/AdvisoryRow';
import WikiRow from '../components/views/search/rows/WikiRow';
import { Marked } from '../components/views/finances/ledger/LedgerRegister';
import WikiPageEditor from '../components/views/wiki/WikiPageEditor';
import WikiPageTree from '../components/views/wiki/WikiPageTree';
import WikiHomePage from '../components/views/wiki/WikiHomePage';
import LaneRow from '../components/views/operations/centre/LaneRow';
import OperationRow from '../components/views/search/rows/OperationRow';
import { LineAuthor, LineWords } from '../components/views/operations/run/LogWho';
import { NeedsYouRailView } from '../components/views/home/NeedsYouRail';
import { PartnerHeldBy } from '../components/views/fleet/loans/OpenLoanCard';
import { TraderMark } from '../components/views/marketplace/shared/marketParts';
import type { TraderFace } from '../lib/marketplaceReads';
import type { OwedItem } from '../hooks/useActionRequired';
import type { FleetLoanView, HydratedOperation, OperationLogEntry, WikiPage, WikiPageDetail } from '../types';
import type { SearchHit } from '../lib/search/kinds';

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
/** What the picture reads as words: every text node, in order (a name split over two nodes reads whole). */
const words = (n: Node) => (n.textContent ?? '').replace(/\s+/g, ' ');

const realToDataUrl = HTMLCanvasElement.prototype.toDataURL;
beforeAll(() => { HTMLCanvasElement.prototype.toDataURL = () => 'data:,'; });
afterAll(() => { HTMLCanvasElement.prototype.toDataURL = realToDataUrl; });
afterEach(cleanup);

function Shell({ children, record = false }: { children?: React.ReactNode; record?: boolean }) {
    return (
        <div>
            <header><span data-capture-chrome="">Org header</span></header>
            <main data-capture-content="">
                {record ? <div data-capture-view="classified"><p>Case file body</p></div> : <p>Page body</p>}
                {children}
            </main>
        </div>
    );
}

async function picture(view: string, names: NameNet = EMPTY_NAME_NET, reveal = false) {
    const snap = takeSnapshot({ view, names });
    const copy = prepareFrame(snap, { reveal, brush: [] });
    const svg = await frameSvg({ snapshot: snap, reveal, brush: [] }, { font: false });
    return { copy: words(copy), svg: words(svg) };
}

const expectOut = (p: { copy: string; svg: string }, secrets: readonly string[]) => {
    for (const s of secrets) { expect(p.copy).not.toContain(s); expect(p.svg).not.toContain(s); }
};

describe('rule 1: a window over the page (a v15 WindowFrame portal to <body>)', () => {
    // The action list's bulletin window is gone; the bulletin opens on Intelligence's Bulletins page, where its words are
    // shapes in the picture as the window's were.
    const BULLETIN = ['Ninetails convoy at Yela belt', 'Three Cutlasses staging off GrimHEX pad 4', 'Yela belt sector 7'];
    const at = Date.now();
    liveBulletins.rows = [{
        id: 'b0b0b0b0-1111-4222-8333-444455556666', title: BULLETIN[0], body: BULLETIN[1], severity: 'hostile', threatLevel: 'Critical',
        location: BULLETIN[2], level: 3, markers: [], durationMinutes: 60, expiresAt: new Date(at + 3_600_000).toISOString(), filedAt: null,
        live: true, renewals: 0, renewalsUnsighted: 0, lastRenewedAt: null, subject: null, author: null, own: false, sharedWithAllies: false,
        fromAlly: null, createdAt: new Date(at - 60_000).toISOString(),
    }];

    it("the action list's bulletin, on the Bulletins page it now opens, is shapes; the header still words", async () => {
        render(<Shell><BulletinsPage /></Shell>);
        await settle();
        for (const s of BULLETIN) expect(document.body.textContent).toContain(s);
        const p = await picture('intel');
        expectOut(p, BULLETIN);
        expect(p.copy).toContain('Org header');
    });

    // The Internal Investigation window is gone; the application file's investigation opens as its own case page
    // (`?view=people-ops&case=<uuid>`), whose content area is the classified record it carried; its words are shapes there.
    const investigation = landPeopleCase({
        peopleCase: {
            view: 'full', canWrite: false,
            caseFile: {
                id: 'c0c0c0c0-1111-4222-8333-444455556666', kind: 'conduct', sensitivity: 'restricted', subjectName: 'Marlo Quist', subjectHandle: 'QuistM',
                subjectUserId: 20, applicantUserId: null, complainantUserId: null, complainantWithheld: false, ownerId: 9, ladderStage: 'statement_taken',
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null,
                allegation: 'Suspected of leaking op times to Ninetails', createdAt: '2026-11-01T00:00:00Z', stageDueAt: null,
            },
            entries: [], entriesNext: null, accessList: [], recused: [], recusedComplete: true, courtRef: null, appealId: null,
        },
    });
    const CASE = ['Suspected of leaking op times to Ninetails', 'Marlo Quist'];

    it('an investigation opened from the application file is its case page, shapes like the case file', async () => {
        render(
            <Shell>
                <CaseFileView
                    caseId="c0c0c0c0-1111-4222-8333-444455556666" now={Date.parse('2026-11-30T12:00:00Z')} selfId={7} can={() => false}
                    load={async () => investigation} act={async () => ({})} onPeopleOps={() => undefined} onCasework={() => undefined}
                    members={[]} clearances={[]} ranks={[]} units={[]} finances={false} government={false} onToast={() => undefined}
                />
            </Shell>,
        );
        await screen.findAllByText('Marlo Quist');
        for (const s of CASE) expect(document.body.textContent).toContain(s);
        expectOut(await picture('people-ops', buildNameNet([{ id: 20, names: ['Marlo Quist'] }])), CASE);
    });

    function Portal({ role, text }: { role?: string; text: string }) {
        return createPortal(<div role={role}><p>{text}</p></div>, document.body);
    }

    it('on a classified view every layer outside the content area is shapes, marked or not: a dialog, a toast', async () => {
        render(<><Shell record /><Portal role="dialog" text="Window words about Kestrel" /><Portal text="Toast words about Kestrel" /></>);
        const p = await picture('home');
        expectOut(p, ['Window words about Kestrel', 'Toast words about Kestrel', 'Case file body']);
        expect(p.copy).toContain('Org header');
    });

    it('on a view nothing classifies, an unmarked window is shapes too: it is not the page its class judges', async () => {
        render(<><Shell /><Portal role="dialog" text="Window words about Kestrel" /></>);
        const p = await picture('home');
        expect(p.copy).not.toContain('Window words about Kestrel');
        expect(p.copy).toContain('Page body');
    });

    it('the bulletin in the Needs you rail draws its title marked; another item keeps its words', async () => {
        const item = (over: Partial<OwedItem>): OwedItem => ({
            key: 'c-x', kind: 'fyi', title: 'Hostile bulletin', at: new Date().toISOString(), unread: false, origin: 'computed', notificationIds: [], open: () => undefined, ...over,
        });
        render(<Shell><NeedsYouRailView items={[
            item({ key: 'c-bulletin-1', detail: 'Ninetails convoy at Yela belt', classified: true }),
            item({ key: 'c-req-1', title: 'A request waits', detail: 'Fuel at Daymar' }),
        ]} /></Shell>);
        expect(document.body.textContent).toContain('Ninetails convoy at Yela belt');
        const p = await picture('dashboard');
        expectOut(p, ['Ninetails convoy at Yela belt']);
        expect(p.copy).toContain('Hostile bulletin');
        expect(p.copy).toContain('Fuel at Daymar');
    });
});

describe('rule 1: search rows and the wiki tree', () => {
    const report: SearchHit = {
        id: 'r1', kind: 'report' as SearchHit['kind'], title: 'DeadeyeDrayton', sub: 'person · High', at: null, link: '/?view=intel',
        rung: 1 as SearchHit['rung'], why: 'matched', mine: false, snippet: 'Interdicted us at the L1 marker with a Mantis',
    };
    const wiki = (over: Partial<SearchHit>): SearchHit => ({
        id: 'w1', kind: 'wiki' as SearchHit['kind'], title: 'Black Box SOP', sub: 'Exfil', at: null, link: '/?view=wiki', rung: 1 as SearchHit['rung'],
        why: 'matched', mine: false, snippet: 'Exfil through the Lorville maintenance tunnels', ...over,
    });

    it('an intel report\'s summary and a marked wiki page\'s title and words stay out; an open page keeps its words', async () => {
        render(<Shell>
            <ReportRow hit={report} selected={false} onOpen={null} />
            <WikiRow hit={wiki({ marks: ['L3', 'EO'] })} selected={false} onOpen={null} />
            <WikiRow hit={wiki({ id: 'w2', title: 'Fuel SOP', snippet: 'Refuel at Port Olisar', marks: undefined })} selected={false} onOpen={null} />
        </Shell>);
        await settle();
        expect(document.body.textContent).toContain('Interdicted us at the L1 marker');
        const p = await picture('search');
        expectOut(p, ['DeadeyeDrayton', 'Interdicted us at the L1 marker with a Mantis', 'Black Box SOP', 'maintenance tunnels']);
        expect(p.copy).toContain('Fuel SOP');
        expect(p.copy).toContain('Refuel at Port Olisar');
    });

    // An advisory may be classified now, so its severity and instruction or reason are marked like a report's.
    it('an advisory\'s instruction stays out of the picture of the search page; the page around it keeps its words', async () => {
        const advisory: SearchHit = {
            id: 'a1', kind: 'advisory' as SearchHit['kind'], title: 'Ghost', sub: 'Person · Extreme', at: null,
            link: '/?view=intel&subject=5ab1ec70-0000-4000-8000-00000000a405', rung: 1 as SearchHit['rung'], why: 'matched', mine: false,
            snippet: 'Shoot on sight at Yela belt',
        };
        render(<Shell><AdvisoryRow hit={advisory} selected={false} onOpen={null} /></Shell>);
        await settle();
        expect(document.body.textContent).toContain('Shoot on sight at Yela belt');
        const p = await picture('search');
        expectOut(p, ['Shoot on sight at Yela belt', 'Person · Extreme', 'Ghost']);
        expect(p.copy).toContain('Page body');
        expect(p.copy).toContain('Advisory');
    });

    it('the wiki tree draws a classified page\'s title marked, an open page\'s in words', async () => {
        const page = (id: string, title: string, level: number): WikiPage => ({ id, parentPageId: null, title, classificationLevel: level, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-01T00:00:00.000Z' } as unknown as WikiPage);
        render(<Shell><WikiPageTree pages={[page('p1', 'Operation KESTREL ingress plan', 3), page('p2', 'Fuel SOP', 0)]} selectedPageId={null} onSelect={() => undefined} canEdit={false} /></Shell>);
        expect(document.body.textContent).toContain('Operation KESTREL ingress plan');
        const p = await picture('wiki');
        expectOut(p, ['Operation KESTREL ingress plan']);
        expect(p.copy).toContain('Fuel SOP');
    });
});

describe('rule 1: the editor of a classified wiki page', () => {
    const BODY = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Exfil through the Lorville maintenance tunnels at 0200.' }] }] };
    const page = (level: number): WikiPage => ({ id: '5a000000-0000-4000-8000-0000000000bb', parentPageId: null, title: 'Black Box SOP', classificationLevel: level, sortOrder: 0, limitingMarkers: [], updatedAt: '2026-10-01T00:00:00.000Z' } as unknown as WikiPage);
    const opened = (level: number) => ({ ...page(level), content: BODY, createdAt: '2026-01-01T00:00:00Z' } as unknown as WikiPageDetail);

    it('a page at level 3 is shapes while it is edited', async () => {
        render(<Shell><WikiPageEditor page={page(3)} opened={opened(3)} allPages={[]} onSave={vi.fn()} onSaved={vi.fn()} onCancel={vi.fn()} /></Shell>);
        await screen.findByText(/Lorville maintenance tunnels/);
        expectOut(await picture('wiki'), ['Lorville maintenance tunnels']);
    });

    it('control: an open page keeps its words while it is edited', async () => {
        render(<Shell><WikiPageEditor page={page(0)} opened={opened(0)} allPages={[]} onSave={vi.fn()} onSaved={vi.fn()} onCancel={vi.fn()} /></Shell>);
        await screen.findByText(/Lorville maintenance tunnels/);
        expect((await picture('wiki')).copy).toContain('Lorville maintenance tunnels');
    });
});

describe('rule 2: a name split over text nodes', () => {
    const net = buildNameNet([{ id: 12, names: ['Kestrel Ashford', 'KestrelA'] }, { id: 7, names: ['Ghostlight Vance'] }], new Set([7]));

    it('split by the Ledger search "Kes", the name still leaves the picture; the words around it stay', async () => {
        render(<Shell><span><Marked text="Approved by Kestrel Ashford" q="Kes" /></span></Shell>);
        expect(document.querySelector('mark')?.textContent).toBe('Kes');
        const p = await picture('finances', net);
        expectOut(p, ['Kestrel Ashford', 'trel Ashford']);
        expect(p.copy).toContain('Approved by');
    });

    it('a first and last name in two spans is one name; two cells are never joined', async () => {
        render(<Shell>
            <p><span>Kestrel</span> <span>Ashford</span> signed</p>
            <table><tbody><tr><td>Kestrel</td><td>Ashford</td></tr></tbody></table>
        </Shell>);
        const p = await picture('finances', net);
        expect(p.copy).not.toMatch(/Kestrel Ashford/);
        expect(p.copy).toContain('signed');
        expect(p.copy).toContain('KestrelAshford'); // the cells: "Kestrel" and "Ashford" each, no name
    });

    it('the reporter\'s own split name comes back with the one reveal', async () => {
        render(<Shell><span><Marked text="Lead Ghostlight Vance" q="Ghost" /></span></Shell>);
        expect((await picture('finances', net)).copy).not.toContain('eye Vance');
        const shown = prepareFrame(takeSnapshot({ view: 'finances', names: net }), { reveal: true, brush: [] });
        expect(words(shown)).toContain('Lead Ghostlight Vance');
    });

    it('the a split name the copy missed', () => {
        const root = document.createElement('div');
        root.innerHTML = '<p>Approved by <mark>Kes</mark>trel Ashford</p>';
        expect(sweepFrame(root, { net, reveal: false })).toBeGreaterThan(0);
        expect(words(root)).not.toMatch(/Kes|trel Ashford/);
        expect(words(root)).toContain('Approved by');
    });
});

describe('rule 2: another org\'s member by their guest label, outside MemberChip', () => {
    it('the loan held by a guest and a guest trader leave the handle out', async () => {
        const loan = { guest: { handle: 'SparrowNine', orgCode: 'CVX' }, borrowerLabel: null } as unknown as FleetLoanView;
        const face = { kind: 'guest', label: { handle: 'KestrelVane', orgCode: 'CVX' } } as unknown as TraderFace;
        render(<Shell><PartnerHeldBy loan={loan} /><TraderMark face={face} ownOrgName="Us" link="none" /></Shell>);
        expect(document.body.textContent).toContain('SparrowNine');
        expect(document.body.textContent).toContain('KestrelVane');
        expectOut(await picture('fleet'), ['SparrowNine', 'KestrelVane']);
    });
});

describe('rule 1: the wiki home', () => {
    const SECRET = 'Operation KESTREL ingress plan';
    const OPEN = 'How to fuel up';
    const page = (id: string, title: string, level: number, markers: Array<{ id: number; name: string; code: string }> = []): WikiPage =>
        ({ id, title, template: 'doctrine', parentPageId: null, classificationLevel: level, limitingMarkers: markers, sortOrder: 0, updatedAt: '2026-10-01T00:00:00.000Z' } as unknown as WikiPage);

    it("a classified page in Featured (its blurb too), What people use, Needs a person and a door's list is out; an open page keeps its words", async () => {
        const ref = (id: string, title: string, classified: boolean) => ({ id, title, template: 'doctrine', ...(classified ? { classified: true } : {}) });
        wikiHome.value = {
            status: 'ready', retry: () => undefined,
            data: {
                startHere: { state: 'ok', data: null },
                featured: { state: 'ok', data: [{ ...ref('p1', SECRET, true), blurb: 'Yela approach at 0300' }, { ...ref('p2', OPEN, false), blurb: 'Fill at Port Olisar' }] },
                used: { state: 'ok', data: [{ ...ref('p1', SECRET, true), helpedCount: 3 }] },
                needs: { state: 'ok', data: { flagged: [{ ...ref('p1', SECRET, true), staleCount: 2 }], flaggedMore: false, wanted: [], wantedMore: false, unchecked: [{ ...ref('p1', SECRET, true), checkedAt: null }], uncheckedMore: false } },
                writers: { state: 'ok', data: { writers: [], more: false } },
            },
        };
        const pages = [page('p1', SECRET, 3, [{ id: 1, name: 'Eyes only', code: 'EO' }]), page('p2', OPEN, 0)];
        const r = render(<Shell><WikiHomePage config={{} as never} visiblePages={pages} canEdit={false} editing={false} onEditing={() => undefined} onOpenPage={() => undefined} onOpenWanted={() => undefined} onSaveConfig={async () => undefined} /></Shell>);
        await settle();
        const door = r.container.querySelector('[aria-pressed]');
        if (door) fireEvent.click(door);
        await settle();
        expect(r.container.querySelector('[data-wiki-home-door-list]')?.textContent).toContain(SECRET);
        const p = await picture('wiki');
        expectOut(p, [SECRET, 'Yela approach at 0300']);
        expect(p.copy).toContain(OPEN);
        expect(p.copy).toContain('Fill at Port Olisar');
    });
});

describe('rule 1: an operation with a clearance or a caveat', () => {
    const start = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const op = (over: Partial<HydratedOperation>): HydratedOperation => ({
        id: 'aaaaaaaa-1111-4222-8333-444455556666', name: 'KESTREL strike on Yela outpost', status: 'Scheduled', type: 'Combat',
        startTime: start, scheduledStart: start, participants: [], clearanceLevel: 0, limitingMarkers: [], ...over,
    } as unknown as HydratedOperation);

    it("its centre row is a block; an open operation's row keeps its words", async () => {
        render(<Shell>
            <LaneRow op={op({ clearanceLevel: 3, limitingMarkers: [{ id: 1, name: 'Eyes only', code: 'EO' }] })} lane="later" now={Date.now()} onOpen={() => undefined} onCta={() => undefined} />
            <LaneRow op={op({ id: 'bbbbbbbb-1111-4222-8333-444455556666', name: 'Fuel run to Port Olisar' })} lane="later" now={Date.now()} onOpen={() => undefined} onCta={() => undefined} />
        </Shell>);
        await settle();
        expect(document.body.textContent).toContain('KESTREL strike on Yela outpost');
        const p = await picture('operations');
        expectOut(p, ['KESTREL strike on Yela outpost', 'CLR 3']);
        expect(p.copy).toContain('Fuel run to Port Olisar');
    });

    it('a caveat alone marks it, and its search row keeps the name, place and brief out', async () => {
        const hit = (over: Partial<SearchHit>): SearchHit => ({
            id: 'o1', kind: 'operation' as SearchHit['kind'], title: 'KESTREL strike on Yela outpost', sub: 'Combat · Scheduled · Yela', at: null,
            link: '?view=operation-detail', rung: 1 as SearchHit['rung'], why: 'matched', mine: false, status: 'Scheduled', snippet: 'Hit the outpost at 0300', ...over,
        });
        render(<Shell>
            <LaneRow op={op({ limitingMarkers: [{ id: 1, name: 'Eyes only', code: 'EO' }] })} lane="later" now={Date.now()} onOpen={() => undefined} onCta={() => undefined} />
            <OperationRow hit={hit({ marks: ['EO'] })} selected={false} onOpen={null} />
            <OperationRow hit={hit({ id: 'o2', title: 'Fuel run to Port Olisar', sub: 'Logistics · Scheduled · Crusader', snippet: 'Bring the Starfarer', marks: undefined })} selected={false} onOpen={null} />
        </Shell>);
        await settle();
        const p = await picture('search');
        expectOut(p, ['KESTREL strike on Yela outpost', 'Hit the outpost at 0300', 'Combat · Scheduled · Yela']);
        expect(p.copy).toContain('Fuel run to Port Olisar');
        expect(p.copy).toContain('Bring the Starfarer');
    });
});

describe('rule 2: a guest at the head of an operation log line', () => {
    it('the guest label leaves the picture, as words and as the author; the rest of the line stays', async () => {
        const line = (over: Partial<OperationLogEntry>): OperationLogEntry => ({ id: 1, entryType: 'JOIN', logEntry: 'Raven · LYRAR joined the operation', createdAt: '2026-11-14T08:00:00.000Z', author: { id: -3, name: 'Raven · LYRAR' }, ...over });
        const guest = line({});
        const order = line({ id: 2, entryType: 'ORDER', logEntry: 'Hold at the gate' });
        render(<Shell>
            <p><LineWords line={guest} /> · <LineAuthor author={{ id: -3, name: 'Raven · LYRAR' }} /></p>
            <p><LineWords line={order} /></p>
        </Shell>);
        expect(document.body.textContent).toContain('Raven · LYRAR joined the operation');
        const p = await picture('operations');
        expectOut(p, ['Raven']);
        expect(p.copy).toContain('joined the operation');
        expect(p.copy).toContain('Hold at the gate');
    });
});
