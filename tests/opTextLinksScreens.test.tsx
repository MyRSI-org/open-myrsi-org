import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { OperationStatus, type HydratedOperation, type WikiPage, type WikiTextSegment } from '../types';
import { closed, lantern, NOW } from './fixtures/opShellFixtures';

// =============================================================================
// The screen half: `[[` in an operation's order and its debrief
// =============================================================================
// Every screen that shows an order text or the debrief draws the server's projection for this reader (the op reads'
// `textLinks`, lib/db/opTextLinks.ts): its words, each link the Wiki's chip, a link the reader may not read the one
// withheld node, never the stored token. A failed read of the links says so. `[[` opens it on the author's own tree,
// the keys pick, Create writes a red link; the commander's notes, a member without the Wiki and an org with it off get
// the plain box. A page's Linked from draws its Operations as the server sent them (those the reader reads in full),
// where each links, Unavailable in words. (The server half, each reader's projection and the writes, is
// tests/opTextLinks.test.ts.)

const h = vi.hoisted(() => ({
    me: { id: 1, name: 'Rhea Voss', organizationId: 'org-1' } as { id: number; name: string; organizationId: string },
    perms: new Set<string>(),
    features: {} as Record<string, unknown>,
    wikiPages: [] as unknown[],
    detail: null as unknown,
    rpc: vi.fn(),
    targets: vi.fn(),
    refreshWiki: vi.fn(async () => undefined),
    openWiki: vi.fn(),
    ops: {} as Record<string, ReturnType<typeof vi.fn>>,
    tab: null as string | null,
}));

vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(Date.parse('2026-09-15T17:50:00Z')) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => `T(${s ?? ''})`, { date: (s?: string | null) => `D(${(s ?? '').slice(0, 10)})`, time: (s?: string | null) => `t(${s ?? ''})`, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } });
    return { useAuth: () => ({ currentUser: h.me, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: h.rpc, orgMeta: { features: h.features }, wikiPages: h.wikiPages, wikiPagesMeta: { complete: true }, refreshWiki: h.refreshWiki,
        refreshOperations: vi.fn(async () => undefined), ensureFleetLoaded: vi.fn(async () => undefined),
    }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operations: [], operationTemplates: [], ...h.ops }),
    useOperationsConfig: () => ({ debriefLockDays: 14 }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        operationTab: h.tab, setOperationTab: (t: string | null) => { h.tab = t; }, replaceOperationTab: (t: string | null) => { h.tab = t; },
        viewOperationDetails: vi.fn(), viewMemberProfile: vi.fn(), setActiveView: vi.fn(), openWiki: h.openWiki,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [], securityClearances: [], limitingMarkers: [], units: [], dutyMode: 'off', shiftFor: () => null, myShift: null, memberById: new Map() }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(async () => true), addToast: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: null, radioConfig: null, starCommsConfig: null, aiConfig: { enabled: false } }) }));
vi.mock('../services/apiService', () => ({ default: {
    getWikiLinkTargets: (...a: unknown[]) => h.targets(...a), getOperation: vi.fn(),
    getStateSubset: async () => ({ alliancePartners: { for: 'joint_ops', partners: [] } }),
} }));
vi.mock('../components/ui/LocationInput', () => ({
    default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <input aria-label="Where" value={value} onChange={(e) => onChange(e.target.value)} />,
}));
vi.mock('../components/views/operations/seats/SeatBoard', () => ({ default: () => <div data-testid="seat-board" /> }));
vi.mock('../components/views/operations/debrief/DebriefPhase', () => ({ default: () => <div data-testid="debrief-phase" /> }));
vi.mock('../components/views/operations/debrief/LedgerPayout', () => ({ default: () => null }));
vi.mock('../components/views/operations/OpRadioPanel', () => ({ default: () => null }));
vi.mock('../components/views/operations/useOpNetDrop', () => ({ useOpNetDrop: () => undefined }));
vi.mock('../components/views/operations/board/TacticalBoard', () => ({ default: () => null }));
vi.mock('../components/eam/EamComposer', () => ({ default: () => null }));
vi.mock('../components/views/tools/StarCommsNetsPanel', () => ({ default: () => null }));

const { default: OperationDetailView } = await import('../components/views/operations/OperationDetailView');
const { default: OpsList } = await import('../components/views/operations/centre/OpsList');
const { HudJob } = await import('../components/views/operations/run/MemberHud');
const { default: LiveStrip } = await import('../components/views/operations/run/LiveStrip');
const { default: WhatHappened } = await import('../components/views/operations/debrief/WhatHappened');
const { default: CreateOperationView } = await import('../components/views/operations/create/CreateOperationView');
const { mergeOperationDetail } = await import('../components/views/operations/mergeOperationDetail');
const { abilitiesOf } = await import('../components/views/operations/shell/shellModel');
const { LinkedFrom } = await import('../components/views/wiki/reader/WikiFoot');
const drawn = await import('../lib/support/drawnRelation');

const PAGE = '7d0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
const SEALED = '0aa1b2c3-d4e5-4f60-9a1b-2c3d4e5f6a7b';

/** A text as the reader's editor holds it (the field) and as the server drew it for them (the segments). */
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

/**
 * The reader's projection drawn: the live page in the accent (a real link where the screen gives chips a way to open
 * it: the record and the list do, a part mounted alone does not), the withheld node uniform, no token.
 */
function expectProjection(el: HTMLElement, words: string, opens = false) {
    expect(el).toHaveTextContent(words);
    const live = el.querySelector('[data-wiki-chip="live"]');
    expect(live).toHaveTextContent('Boarding doctrine');
    if (opens) expect(within(el).getAllByRole('link', { name: 'Boarding doctrine' })[0].getAttribute('href')).toContain(PAGE);
    expect(within(el).getAllByRole('button', { name: 'Wiki page · not available to you' })[0]).toHaveAttribute('data-wiki-chip', 'withheld');
    expect(el.textContent).not.toContain('[[');
    expect(el.textContent).not.toContain('nidseal01');
}

/** An order card by its anchor. */
const card = (id: string): HTMLElement => { const el = document.getElementById(id); if (!el) throw new Error(`no #${id}`); return el; };

const page = (id: string, title: string) => ({ id, title, slug: title.toLowerCase().replace(/\s+/g, '-'), parentPageId: null, updatedAt: '2026-09-01T00:00:00Z', tags: [] }) as unknown as WikiPage;

beforeEach(() => {
    h.me = { id: 1, name: 'Rhea Voss', organizationId: 'org-1' };
    h.perms = new Set(['operations:view', 'operations:manage', 'operations:create', 'wiki:view']);
    h.features = {};
    h.wikiPages = [page(PAGE, 'Boarding doctrine'), page('b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e', 'Belt hazards')];
    h.tab = null;
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string) => (action === 'operation:get_details' ? h.detail : null));
    h.targets.mockReset();
    h.targets.mockImplementation(async () => ({ targets: {}, narrow: [] }));
    h.openWiki.mockReset();
    const ok = () => vi.fn(async () => undefined);
    h.ops = { updateOperationDetails: ok(), saveDebrief: ok(), issueOrder: ok(), updateOperationStatus: ok(), createOperation: ok() };
});
afterEach(() => cleanup());

/** The shell on a tab: the list row carries its own texts' segments, the detail its own. */
async function shell(tab: string, listOp: HydratedOperation, detail: HydratedOperation = listOp) {
    h.tab = tab;
    h.detail = detail;
    render(<OperationDetailView operation={listOp} onBack={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId('op-loading')).toBeNull());
    return screen.getByTestId(`op-tab-body-${tab}`);
}

describe('each screen draws the reader\'s projection, never the stored token', () => {
    it('Mission: the mission line and the rules of engagement', async () => {
        const mission = projected('Board the hauler,');
        const roe = projected('Weapons tight;');
        const op = lantern({ description: mission.text, roe: roe.text, textLinks: { description: mission.segments, roe: roe.segments } });
        const body = await shell('mission', op);
        expectProjection(card('mission-card'), 'Board the hauler,', true);
        expectProjection(within(body).getByTestId('plan-roe'), 'Weapons tight;', true);
    });

    it('Situation: the situation text', async () => {
        const situation = projected('Two caution flags;');
        await shell('situation', lantern({ situation: situation.text, textLinks: { situation: situation.segments } }));
        expectProjection(card('situation-card'), 'Two caution flags;', true);
    });

    it('a chip opens its page in the Wiki', async () => {
        const mission = projected('Board the hauler,');
        await shell('mission', lantern({ description: mission.text, textLinks: { description: mission.segments } }));
        fireEvent.click(within(card('mission-card')).getAllByRole('link', { name: 'Boarding doctrine' })[0]);
        expect(h.openWiki).toHaveBeenCalledWith('home', { page: PAGE });
    });

    it('the Operations list: the briefing under an opened row', () => {
        const mission = projected('Board the hauler,');
        const op = lantern({ name: 'OP LANTERN', description: mission.text, textLinks: { description: mission.segments } });
        render(<OpsList rows={[{ lane: 'week', op }]} clock={{ now: NOW }} overlaps={new Map()} onOpen={vi.fn()} onCta={vi.fn()} given={new Map()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Expand row' }));
        expectProjection(screen.getByTestId('ops-list-briefing'), 'Board the hauler,');
    });

    // Direction B: the ROE line moved from the HUD's job to Live's strip, for everyone.
    it('Live: the member HUD\'s job (the mission line) and the strip\'s ROE line', () => {
        const mission = projected('Board the hauler,');
        const roe = projected('Weapons tight;');
        const op = lantern({
            status: OperationStatus.Active, activeStartTime: new Date(NOW - 600_000).toISOString(), phases: [], tasks: [],
            description: mission.text, roe: roe.text, textLinks: { description: mission.segments, roe: roe.segments },
            viewer: { staff: false, deputy: false, onRoster: true },
        });
        render(<HudJob operation={op} abilities={abilitiesOf(op, h.me as never)} nowMs={NOW} />);
        expectProjection(screen.getByTestId('hud-job-text'), 'Board the hauler,');
        render(<LiveStrip operation={op} abilities={abilitiesOf(op, h.me as never)} show="desk" onShow={vi.fn()} />);
        expectProjection(screen.getByTestId('live-roe'), 'Weapons tight;');
    });

    it('Debrief: what happened, as the staff wrote it', () => {
        const summary = projected('We boarded at 21:10,');
        const op = closed({ aarSummary: summary.text, textLinks: { aarSummary: summary.segments } });
        render(<WhatHappened operation={op} abilities={{ editDebrief: false } as never} />);
        expectProjection(screen.getByTestId('debrief-what-happened-text'), 'We boarded at 21:10,');
    });

    it('a failed read of the links says so beside its withheld chips', async () => {
        const text = `Board the hauler, [[page#nidaaaa01]].`;
        const op = lantern({ description: text, textLinks: { description: [{ text: 'Board the hauler, ' }, { link: { kind: 'page', nid: 'nidaaaa01' } }, { text: '.' }] }, textLinksUnavailable: true });
        await shell('mission', op);
        const mission = card('mission-card');
        expect(within(mission).getByRole('status')).toHaveTextContent('Links unavailable');
        expect(mission.textContent).not.toContain('[[');
    });
});

describe('the detail merge keeps each text with its own segments', () => {
    it('the mission line and the situation from the list row, the ROE and the debrief from the detail', () => {
        const seg = (w: string): WikiTextSegment[] => [{ text: w }];
        const listOp = lantern({ textLinks: { description: seg('list mission'), situation: seg('list situation'), roe: seg('stale roe') } });
        const detail = lantern({ textLinks: { description: seg('stale mission'), roe: seg('detail roe'), aarSummary: seg('detail debrief') }, textLinksUnavailable: true });
        const merged = mergeOperationDetail(listOp, detail);
        expect(merged.textLinks).toEqual({ description: seg('list mission'), situation: seg('list situation'), roe: seg('detail roe'), aarSummary: seg('detail debrief') });
        expect(merged.textLinksUnavailable).toBe(true);
    });
});

describe('the picker in the order\'s and the debrief\'s text boxes', () => {
    async function missionBox() {
        await shell('mission', lantern());
        fireEvent.click(screen.getByRole('button', { name: 'Edit the mission line' }));
        return screen.getByRole('textbox', { name: /Mission line/ }) as HTMLTextAreaElement;
    }
    const typeIn = (box: HTMLTextAreaElement | HTMLInputElement, value: string) => fireEvent.change(box, { target: { value } });

    it('[[ opens it on the author\'s own pages; Enter writes the page\'s token in place of the trigger', async () => {
        const box = await missionBox();
        typeIn(box, 'Read [[boa');
        const picker = screen.getByTestId('wiki-link-picker');
        expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual([
            expect.stringContaining('Boarding doctrine'), expect.stringContaining('Create "boa" as a new page'),
        ]);
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(box.value).toBe(`Read [[page:${PAGE}|Boarding doctrine]] `);
        expect(screen.queryByTestId('wiki-link-picker')).toBeNull();
    });

    it('the other kinds are asked of the server, never a page (a page comes from the author\'s tree alone)', async () => {
        const box = await missionBox();
        typeIn(box, 'Read [[boa');
        await waitFor(() => expect(h.targets).toHaveBeenCalled());
        const [q, kinds] = h.targets.mock.calls[0] as [string, readonly string[]];
        expect(q).toBe('boa');
        expect(kinds.length).toBeGreaterThan(0);
        expect(kinds).not.toContain('page');
    });

    it('Create writes a red link, as in the Wiki', async () => {
        const box = await missionBox();
        typeIn(box, 'Read [[Night ops');
        fireEvent.keyDown(box, { key: 'ArrowDown' });
        const create = within(screen.getByTestId('wiki-link-picker')).getByRole('option', { selected: true });
        expect(create).toHaveTextContent('Create "Night ops" as a new page');
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(box.value).toBe('Read [[page|Night ops]] ');
    });

    it('Escape closes it and leaves the words as typed', async () => {
        const box = await missionBox();
        typeIn(box, 'Read [[boa');
        fireEvent.keyDown(box, { key: 'Escape' });
        expect(screen.queryByTestId('wiki-link-picker')).toBeNull();
        expect(box.value).toBe('Read [[boa');
        expect(screen.getByRole('textbox', { name: /Mission line/ })).toBe(box);
    });

    it('inside a link already written it stays shut', async () => {
        const box = await missionBox();
        typeIn(box, `Read [[page:${PAGE}|Boarding doctrine]]`);
        box.setSelectionRange(12, 12);
        fireEvent.select(box);
        expect(screen.queryByTestId('wiki-link-picker')).toBeNull();
    });

    it('the debrief\'s editor has it too', () => {
        const op = closed({ aarSummary: 'We boarded at 21:10.' });
        render(<WhatHappened operation={op} abilities={{ editDebrief: true } as never} />);
        fireEvent.click(screen.getByRole('button', { name: 'Edit what happened' }));
        const box = screen.getByRole('textbox', { name: /What happened/ }) as HTMLTextAreaElement;
        typeIn(box, 'We boarded at 21:10, per [[boa');
        expect(screen.getByTestId('wiki-link-picker')).toBeInTheDocument();
    });

    it('the create view\'s three order texts have it', () => {
        render(<CreateOperationView />);
        for (const label of [/Mission line/, /Situation/, /Rules of engagement/]) {
            typeIn(screen.getByLabelText(label) as HTMLTextAreaElement, 'See [[boa');
            expect(screen.getByTestId('wiki-link-picker')).toBeInTheDocument();
            typeIn(screen.getByLabelText(label) as HTMLTextAreaElement, '');
        }
    });

    it('the commander\'s notes carry no links: the plain box', async () => {
        await shell('mission', lantern());
        fireEvent.click(screen.getByRole('button', { name: "Edit the commander's notes" }));
        typeIn(screen.getByRole('textbox', { name: /Notes/ }) as HTMLTextAreaElement, 'Pair [[boa');
        expect(screen.queryByTestId('wiki-link-picker')).toBeNull();
    });

    it('a member who may not read the Wiki, or an org with it off, gets the plain box', async () => {
        h.perms.delete('wiki:view');
        let box = await missionBox();
        typeIn(box, 'Read [[boa');
        expect(screen.queryByTestId('wiki-link-picker')).toBeNull();
        cleanup();
        h.perms.add('wiki:view');
        h.features = { wiki: { enabled: false } };
        box = await missionBox();
        typeIn(box, 'Read [[boa');
        expect(screen.queryByTestId('wiki-link-picker')).toBeNull();
    });
});

describe("An open link box leaves the operation's links unjudged for a picture's filing (lib/support/drawnRelation.ts)", () => {
    it("the order's text open in its section: while open, links with no targets named; closed, the page's own value again", async () => {
        const { drawnRelationOf } = drawn;
        const op = lantern();
        await shell('mission', op);
        const before = drawnRelationOf('operation', op.id);
        expect(before).toMatchObject({ tie: 'staff' });
        fireEvent.click(screen.getByRole('button', { name: 'Edit the mission line' }));
        const box = screen.getByRole('textbox', { name: /Mission line/ });
        fireEvent.change(box, { target: { value: `Read [[hull:7|Lantern]]` } });
        expect(drawnRelationOf('operation', op.id)).toEqual({ ...before, links: true, reads: undefined });
        expect(drawnRelationOf('operation', op.id)).not.toHaveProperty('reads');
        fireEvent.click(within(screen.getByTestId('order-text-editor')).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(screen.queryByTestId('order-text-editor')).toBeNull());
        expect(drawnRelationOf('operation', op.id)).toEqual(before);
    });

    it("the debrief's editor: while editing, links with no targets named (no page held: the weakest tie); closed, nothing", async () => {
        const { drawnRelationOf } = drawn;
        const op = closed({ aarSummary: 'We boarded at 21:10.' });
        render(<WhatHappened operation={op} abilities={{ editDebrief: true } as never} />);
        expect(drawnRelationOf('operation', op.id)).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Edit what happened' }));
        expect(drawnRelationOf('operation', op.id)).toEqual({ tie: 'none', links: true });
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(drawnRelationOf('operation', op.id)).toBeNull());
    });
});

describe("Linked from's Operations on the page", () => {
    const EMPTY = { items: [], withheld: 0, next: null };
    const group = () => document.querySelector('[data-wiki-linked-operations]') as HTMLElement | null;
    const OPS = {
        state: 'ok',
        items: [
            { operationId: 'op-a', name: 'OP LANTERN', status: 'Scheduled', order: true, debrief: false },
            { operationId: 'op-b', name: 'OP THRESHER', status: 'Concluded', order: true, debrief: true },
        ],
        more: 2,
    };

    it("each operation opens, says where it links, and N more; the pages' \"No page links here\" gives way", () => {
        const openOperation = vi.fn();
        render(<LinkedFrom view={EMPTY} pages={[]} operations={OPS} openOperation={openOperation} />);
        const g = group() as HTMLElement;
        expect(within(g).getByText('Operations')).toBeInTheDocument();
        expect(within(g).getAllByRole('listitem').map((r) => r.textContent)).toEqual(['OP LANTERN in the order', 'OP THRESHER in the order and the debrief']);
        const lanternLink = within(g).getByRole('link', { name: 'OP LANTERN' });
        expect(lanternLink.getAttribute('href')).toContain('op-a');
        fireEvent.click(lanternLink);
        expect(openOperation).toHaveBeenCalledWith('op-a');
        expect(within(g).getByText('and 2 more')).toBeInTheDocument();
        expect(screen.queryByText('No page links here')).toBeNull();
    });

    it('none links here: no group; a failed read is Unavailable in words, never an empty group', () => {
        const r = render(<LinkedFrom view={EMPTY} pages={[]} operations={{ state: 'ok', items: [], more: 0 }} />);
        expect(group()).toBeNull();
        expect(screen.getByText('No page links here')).toBeInTheDocument();
        r.unmount();
        render(<LinkedFrom view={EMPTY} pages={[]} operations={{ state: 'unavailable' }} />);
        expect(group()?.getAttribute('data-wiki-linked-operations')).toBe('unavailable');
        expect(within(group() as HTMLElement).getByText('Unavailable')).toBeInTheDocument();
    });
});

// A read cut at its ceiling says so in words, never a confident list or a confident nothing.
describe("Linked from's Operations cut at the ceiling", () => {
    const EMPTY = { items: [], withheld: 0, next: null };
    const group = () => document.querySelector('[data-wiki-linked-operations]') as HTMLElement;
    const OP_ROW = { operationId: '44444444-4444-4444-8444-444444444444', name: 'OP LANTERN', status: 'Scheduled', order: true, debrief: false };

    it('the operations read stay drawn, and the group says it could not read every operation; with none read it still says so', () => {
        const r = render(<LinkedFrom view={EMPTY} pages={[]} operations={{ state: 'ok', items: [OP_ROW], more: 4, cut: true }} />);
        expect(within(group()).getByText('OP LANTERN')).toBeInTheDocument();
        expect(within(group()).getByText('and 4 more')).toBeInTheDocument();
        expect(within(group()).getByText("Couldn't read every operation linking here.")).toBeInTheDocument();
        r.unmount();
        render(<LinkedFrom view={EMPTY} pages={[]} operations={{ state: 'ok', items: [], more: 0, cut: true }} />);
        expect(within(group()).getByText("Couldn't read every operation linking here.")).toBeInTheDocument();
    });

    it('a read not cut says nothing of the kind', () => {
        render(<LinkedFrom view={EMPTY} pages={[]} operations={{ state: 'ok', items: [OP_ROW], more: 0, cut: false }} />);
        expect(screen.queryByText("Couldn't read every operation linking here.")).toBeNull();
    });
});
