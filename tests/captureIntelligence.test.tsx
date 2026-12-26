import React from 'react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';

// =============================================================================
// The worst case, a subject file (26e draws a dossier for that reason). The real SubjectFile, rendered with fixture data
// inside the shell's content area and Intelligence's own mark, then copied by the frame: not one fixture string, the
// subject's handle, a record's words, the filer, the ids, survives in the copy the renderer is handed or in the SVG the
// serialiser is handed, attributes included. The layout survives as shapes.
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    reader: { id: 7, level: 3, held: [] as number[], bypass: false, board: false },
}));

vi.mock('../services/apiService', () => ({ default: { getStateSubset: async (q: string) => h.answers[q.split('&')[0]] } }));
vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => {
        const a = h.answers[q.split('&')[0]];
        if (a === undefined) throw new Error(`no read for ${q}`);
        return a;
    },
    intelAct: vi.fn(),
    statusOf: () => null,
    wordsOf: (_e: unknown, f: string) => f,
    useIntelRefresh: () => undefined,
    useIntelReader: () => ({ reader: h.reader, ladder: [{ level: 0, name: 'Unrestricted' }], markers: [], can: () => true }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Unrestricted' }] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => `D:${String(iso ?? '').slice(0, 10)}`, time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: () => true }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
// The chips drawn bare, with no name mark: the subject file's shapes have to hold without them.
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-member-chip="" title={person?.name}>{person?.name}</span>,
    MemberAvatar: () => null,
}));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span aria-label={subject.handle}>{subject.handle}</span> }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

import SubjectFile from '../components/views/intel/SubjectFile';
import type { IntelRecordRow, IntelSubjectFile } from '../lib/intelReads';
import { takeSnapshot, prepareFrame } from '../lib/capture/frameClone';
import { buildNameNet, EMPTY_NAME_NET } from '../lib/capture/frameNets';
import { frameSvg } from '../lib/capture/drawFrame';

const SUBJ = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const REC = '9b1e2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const meta = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };

/** Every string the fixture puts on the page that the picture must not carry. */
const FIXTURE = ['DeadeyeDrayton', 'Interdicted us at the L1 marker', 'Rin Calloway', 'pirate-ring', 'Grim HEX pad', SUBJ, REC];

const record = (): IntelRecordRow => ({
    id: REC, subjectId: SUBJ, kind: 'report', origin: 'local', state: 'unverified', sureness: 'first_hand', level: 0, markers: [],
    summary: 'Interdicted us at the L1 marker.', tags: ['pirate-ring'], evidenceUrls: [], place: null, occurredAt: iso(3_600_000),
    createdAt: iso(3_600_000), filer: { id: 7, name: 'Rin Calloway', avatarUrl: null }, sourceLabel: 'Grim HEX pad', own: true,
    acceptedAt: null, acceptedBy: null, acceptedByFiler: false, rejectedAt: null, rejectedReason: null, withdrawnAt: null,
    weightless: false, carriedThreat: null, taskId: null, requestId: null, bulletinId: null, endsAt: null,
});
const file = (): IntelSubjectFile => ({
    subject: { id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', createdAt: iso(70 * 86_400_000) },
    assessment: { state: 'not_checked' } as unknown as IntelSubjectFile['assessment'], overrideBy: null, records: 1, above: 0,
    withheld: [], withheldMeta: meta, advisories: [], advisoriesMeta: meta, bulletins: [], bulletinsMeta: meta, tasks: [], tasksMeta: meta,
    watching: false, changes: [], aiRead: null, citedBy: null,
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const serialise = (n: Node) => new XMLSerializer().serializeToString(n);

/** The shell as DashboardApp draws it round a view: the header outside, the content area, Intelligence's own mark. */
function Shell({ marked }: { marked: boolean }) {
    return (
        <div>
            <header><span data-capture-chrome="">Org header</span></header>
            <main data-capture-content="">
                <div {...(marked ? { 'data-capture-view': 'classified' } : {})}>
                    <SubjectFile id={SUBJ} tab="record" onTab={() => undefined} onIndex={() => undefined} onTag={() => undefined} canWatch={false} canManage={false} />
                </div>
            </main>
        </div>
    );
}

const realToDataUrl = HTMLCanvasElement.prototype.toDataURL;
beforeAll(() => { HTMLCanvasElement.prototype.toDataURL = () => 'data:,'; });
afterAll(() => { HTMLCanvasElement.prototype.toDataURL = realToDataUrl; });
beforeEach(() => {
    h.answers = {
        intel_subject: { intelSubject: file() },
        intel_subject_records: { intelSubjectRecords: [record()], intelSubjectRecordsNext: null },
    };
});
afterEach(cleanup);

async function renderFile(marked: boolean) {
    render(<Shell marked={marked} />);
    await settle();
    await settle();
}

describe('a subject file in the picture', () => {
    it('the fixture is on the page (the case is real)', async () => {
        await renderFile(true);
        const page = document.body.innerHTML;
        for (const s of ['DeadeyeDrayton', 'Interdicted us at the L1 marker', 'Rin Calloway']) expect(page).toContain(s);
    });

    it('on an Intelligence view: no fixture string in the copy or the SVG, attributes included; the boxes stay', async () => {
        await renderFile(true);
        const boxes = document.querySelectorAll('main *').length;
        const snap = takeSnapshot({ view: 'intel', names: EMPTY_NAME_NET });
        const copy = prepareFrame(snap, { reveal: true, brush: [] });
        const text = serialise(copy);
        for (const s of FIXTURE) expect(text).not.toContain(s);
        expect(text).toContain('Org header');
        expect(copy.querySelectorAll('main *').length).toBeGreaterThan(boxes / 3);
        const svg = serialise(await frameSvg({ snapshot: snap, reveal: true, brush: [] }, { font: false }));
        for (const s of FIXTURE) expect(svg).not.toContain(s);
    });

    it('the record\'s own mark is enough wherever it is opened (a view key that is not Intelligence)', async () => {
        await renderFile(true);
        const snap = takeSnapshot({ view: 'home', names: EMPTY_NAME_NET });
        const text = serialise(prepareFrame(snap, { reveal: true, brush: [] }));
        for (const s of FIXTURE) expect(text).not.toContain(s);
    });

    it('with neither the mark nor the view key, the roster net still takes the filer, and nothing else holds', async () => {
        await renderFile(false);
        const snap = takeSnapshot({ view: 'home', names: buildNameNet([{ id: 7, names: ['Rin Calloway'] }]) });
        const text = serialise(prepareFrame(snap, { reveal: false, brush: [] }));
        expect(text).not.toContain('Rin Calloway');
        expect(text).toContain('DeadeyeDrayton');
    });
});
