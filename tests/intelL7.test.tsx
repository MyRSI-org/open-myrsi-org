import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// filing, the review queue, advisories, bulletins, collection and sources. Each rule here is the screen's half of a server
// rule: nothing is offered that the server would refuse, and nothing is drawn that the reader may not see.
//   - the review queue never offers a level above the officer (hidden, not greyed) and never counts who could read it;
//   - a filer suggests a level at most their own;
//   - an existing subject says what is on its file only over the records the filer can read;
//   - every classification reads "LEVEL (CAV/CAV)" with the org's names, a level number where a name is blank;
//   - the advisory composer offers a level and caveats as the bulletin's does; an amend sends them only when changed;
//   - bulletin, advisory and source acts on the server's own rules.
// =============================================================================

const h = vi.hoisted(() => ({
    reader: { id: 5, level: 2, held: [1] as number[], bypass: false, board: false },
    perms: new Set<string>(['intel:view', 'intel:create', 'intel:verify']),
    reads: {} as Record<string, unknown>,
    act: vi.fn(),
}));

const LADDER = [
    { level: 0, name: 'Unrestricted' }, { level: 1, name: 'Internal' }, { level: 2, name: 'Restricted' },
    { level: 3, name: 'Confidential' }, { level: 4, name: 'Secret' }, { level: 5, name: '' },
];
const MARKERS = [{ id: 1, name: 'Security branch', code: 'SEC' }, { id: 2, name: 'Not releasable', code: 'NOFORN', blocksShare: true }];

vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => {
        const key = Object.keys(h.reads).find((k) => q.startsWith(k));
        if (!key) throw new Error(`no read for ${q}`);
        return h.reads[key];
    },
    intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
    statusOf: () => null,
    wordsOf: (_e: unknown, f: string) => f,
    useIntelRefresh: () => undefined,
    useIntelReader: () => ({ reader: h.reader, ladder: LADDER, markers: MARKERS, can: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="subject-chip">{subject.handle}</span> }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ person }: { person: { name: string } }) => <span>{person.name}</span> }));
vi.mock('../components/views/logistics/places/CatalogueSearch', () => ({ default: () => <div data-testid="catalogue-search" /> }));

import ReviewQueuePage from '../components/views/intel/queue/ReviewQueuePage';
import FileReportModal from '../components/views/intel/file/FileReportModal';
import AdvisoryModal from '../components/views/intel/advisories/AdvisoryModal';
import CollectionPage from '../components/views/intel/collection/CollectionPage';
import {
    BULLETIN_WINDOWS, advisoryActs, advisoryHeading, bulletinActs, classificationOf, classificationOfRefs, clampLevel, collectionHeading,
    existingFileLine, levelChoices, shareConsequence, sourceLines, sourceMeta, suggestedLine, taskAnswersLine,
} from '../components/views/intel/flowsModel';
import { permissionSatisfied } from '../lib/permissionImplications';
import type { IntelAdvisoryRow, IntelRecordRow, IntelTaskRow } from '../lib/intelReads';

const SUBJECT = '5ab1ec70-0000-4000-8000-000000000101';
const row = (over: Partial<IntelRecordRow> = {}): IntelRecordRow => ({
    id: '4ec04d00-0000-4000-8000-000000000201', subjectId: SUBJECT, kind: 'report', origin: 'local', state: 'unverified', sureness: 'first_hand',
    level: 1, markers: [], summary: 'Interdicted our run at the L1 marker.', tags: [], evidenceUrls: [], place: null, occurredAt: null,
    createdAt: '2026-10-15T10:00:00.000Z', filer: { id: 9, name: 'Maeve Okonkwo', avatarUrl: null }, sourceLabel: null, own: false,
    acceptedAt: null, acceptedBy: null, acceptedByFiler: false, rejectedAt: null, rejectedReason: null, withdrawnAt: null, weightless: false,
    carriedThreat: null, taskId: null, requestId: null, bulletinId: null, endsAt: null, ...over,
});
const PREVIEW = {
    before: { word: 'watch', confidence: 'single_source', pattern: false },
    after: { word: 'caution', confidence: 'corroborated', pattern: true },
    patternTripped: true, acceptedByFiler: false,
};

beforeEach(() => {
    h.reader = { id: 5, level: 2, held: [1], bypass: false, board: false };
    h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
    h.reads = {};
    h.act.mockReset();
    h.act.mockImplementation(async (action: string) => (action === 'intel:preview_accept' ? PREVIEW : { subjectId: SUBJECT, acceptedByFiler: false }));
});
afterEach(cleanup);

describe('levels and the classification string', () => {
    it('a reader is offered only the levels at or below their own; intel:manage any; level 0 always', () => {
        expect(levelChoices(LADDER, { level: 2, bypass: false }).map((l) => l.level)).toEqual([0, 1, 2]);
        expect(levelChoices(LADDER, { level: 0, bypass: false }).map((l) => l.level)).toEqual([0]);
        expect(levelChoices(LADDER, { level: 0, bypass: true }).map((l) => l.level)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(levelChoices([], { level: 3, bypass: false })).toEqual([{ level: 0, name: 'Level 0' }]);
        // A suggestion above the reader is brought down to their ceiling, never sent as it was.
        expect(clampLevel(4, levelChoices(LADDER, { level: 2, bypass: false }))).toBe(2);
    });
    it('"LEVEL (CAV/CAV)": the org\'s names, caveats once each in code-point order; a blank name reads as its number', () => {
        expect(classificationOf(3, [2, 1, 2], LADDER, MARKERS)).toBe('CONFIDENTIAL (NOFORN/SEC)');
        expect(classificationOf(5, [], LADDER, MARKERS)).toBe('LEVEL 5');
        expect(classificationOfRefs(1, [{ code: null, name: 'Command staff' }], LADDER)).toBe('INTERNAL (COMMAND STAFF)');
    });
});

describe('the review queue (12c)', () => {
    const mount = async (rows: IntelRecordRow[], count: number | null = rows.length) => {
        h.reads = {
            'intel_queue_count': { intelQueueCount: count },
            'intel_queue': { intelQueue: rows, intelQueueNext: null, intelQueueSubjects: [{ id: SUBJECT, kind: 'person', handle: 'DeadeyeDrayton' }] },
        };
        render(<ReviewQueuePage onRaiseBulletin={vi.fn()} />);
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    };

    it('offers no level above the officer (not greyed: absent) and never counts who could read it', async () => {
        await mount([row()]);
        const levels = within(screen.getByTestId('intel-queue-levels')).getAllByRole('radio');
        expect(levels.map((r) => (r.closest('label') ?? r.parentElement)?.textContent)).toEqual([
            expect.stringContaining('Unrestricted'), expect.stringContaining('Internal'), expect.stringContaining('Restricted'),
        ]);
        expect(screen.queryByText(/Confidential|Secret/)).toBeNull();
        expect(document.body.textContent).not.toMatch(/\d+ of \d+ members|Visible to/);
        expect(screen.getByTestId('intel-queue-position')).toHaveTextContent('1 of 1');
    });

    it('accepts at the level and caveats chosen; "Will read as" is the string the record will carry', async () => {
        await mount([row({ level: 1 })]);
        expect(screen.getByTestId('intel-queue-reads-as')).toHaveTextContent('INTERNAL');
        // The officer holds SEC (id 1), not NOFORN: only SEC is offered as a caveat.
        expect(screen.queryByText('NOFORN')).toBeNull();
        fireEvent.click(screen.getByRole('checkbox', { name: /SEC/ }));
        expect(screen.getByTestId('intel-queue-reads-as')).toHaveTextContent('INTERNAL (SEC)');
        await act(async () => { fireEvent.click(screen.getByTestId('intel-queue-accept')); });
        expect(h.act).toHaveBeenCalledWith('intel:accept_report', expect.objectContaining({ reportId: row().id, level: 1, markerIds: [1] }));
    });

    it('Accept and raise opens the bulletin at the level and caveats the record was accepted at', async () => {
        h.reads = {
            'intel_queue_count': { intelQueueCount: 1 },
            'intel_queue': { intelQueue: [row({ level: 1 })], intelQueueNext: null, intelQueueSubjects: [{ id: SUBJECT, kind: 'person', handle: 'DeadeyeDrayton' }] },
        };
        const onRaise = vi.fn();
        render(<ReviewQueuePage onRaiseBulletin={onRaise} />);
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
        fireEvent.click(screen.getByRole('checkbox', { name: /SEC/ }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Accept and raise a bulletin' })); });
        expect(onRaise).toHaveBeenCalledWith({ id: SUBJECT, kind: 'person', handle: 'DeadeyeDrayton' }, { level: 1, markerIds: [1] });
    });

    it('shows what accepting will do (the server\'s preview), and the other reports waiting on the same subject to compare', async () => {
        await mount([row(), row({ id: '4ec04d00-0000-4000-8000-000000000202', summary: 'Same pair, same lane.' })]);
        expect(await within(screen.getByTestId('intel-queue-will')).findByText(/Trips a pattern/, {}, { timeout: 2000 })).toBeInTheDocument();
        // Beside the report, listed outright (the workbench's second column), each one a tap from focus.
        expect(screen.getByTestId('intel-queue-duplicates')).toHaveTextContent('Also waiting on this subject · 1');
        expect(screen.getByTestId('intel-queue-compare')).toHaveTextContent('Same pair, same lane.');
        fireEvent.click(screen.getByRole('button', { name: 'Review this one' }));
        expect(screen.getByTestId('intel-queue-summary')).toHaveTextContent('Same pair, same lane.');
        expect(screen.getByTestId('intel-queue-position')).toHaveTextContent('2 of 2');
    });

    it('says the level suggested and never by whom (an edit may have set it), says "threat assessment" (never "standing"), and what a share-blocking caveat gives up', async () => {
        h.reader = { id: 5, level: 2, held: [1, 2], bypass: false, board: false };
        await mount([row({ level: 1 })]);
        expect(screen.getByTestId('intel-queue-suggested')).toHaveTextContent(/^Suggested: Internal\.$/);
        expect(screen.queryByTestId('intel-queue-share')).toBeNull();
        fireEvent.click(screen.getByRole('checkbox', { name: /SEC/ }));
        expect(screen.queryByTestId('intel-queue-share')).toBeNull();
        fireEvent.click(screen.getByRole('checkbox', { name: /NOFORN/ }));
        expect(screen.getByTestId('intel-queue-share')).toHaveTextContent('NOFORN blocks the alliance share outright');
        const will = screen.getByTestId('intel-queue-will');
        expect(await within(will).findByText('Threat assessment', {}, { timeout: 2000 })).toBeInTheDocument();
        expect(will.textContent).not.toMatch(/standing/i);
    });

    it('one column below lg: the classification comes before the acts that commit it (document order)', async () => {
        await mount([row()]);
        const classify = screen.getByRole('region', { name: 'Classification' });
        const acts = screen.getByTestId('intel-queue-acts');
        expect(classify.compareDocumentPosition(acts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('a failed read says so with Try again, never "nothing waiting"', async () => {
        h.reads = { 'intel_queue_count': { intelQueueCount: null } };
        render(<ReviewQueuePage onRaiseBulletin={vi.fn()} />);
        await act(async () => undefined);
        expect(screen.getByTestId('intel-queue-unavailable')).toHaveTextContent("Couldn't read the review queue.");
        expect(screen.queryByTestId('intel-queue-empty')).toBeNull();
    });
});

describe('filing a report (12c / 1f)', () => {
    it('suggests a level at most the filer\'s own, and files at it', async () => {
        h.reader = { id: 5, level: 1, held: [], bypass: false, board: false };
        render(<FileReportModal open onClose={vi.fn()} />);
        // The levels are chips at or below the filer's own: one above them is not drawn at all (hidden, never greyed).
        const levels = within(screen.getByTestId('intel-file-level')).getAllByRole('radio');
        expect(levels.map((r) => r.closest('label')?.textContent)).toEqual(['Unrestricted', 'Internal']);
        fireEvent.change(screen.getByTestId('intel-file-handle'), { target: { value: 'Pirate_Pete' } });
        fireEvent.change(screen.getByTestId('intel-file-what'), { target: { value: 'Shot at us.' } });
        fireEvent.click(screen.getByRole('radio', { name: /I was there/ }));
        fireEvent.click(within(screen.getByTestId('intel-file-level')).getByRole('radio', { name: 'Internal' }));
        await act(async () => { fireEvent.click(screen.getByTestId('intel-file-submit')); });
        expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({
            handle: 'Pirate_Pete', subjectKind: 'person', what: 'Shot at us.', sureness: 'first_hand', suggestedLevel: 1,
        }));
    });

    it('an existing subject says what is already on its file, counted only over the records the filer can read', async () => {
        h.reads = { intel_index: { intelIndex: [{ id: SUBJECT, kind: 'person', handle: 'DeadeyeDrayton', word: 'hostile', confidence: null, clearsAll: false, records: 11, lastAt: null, openAdvisory: false, nextStepAt: null }] } };
        render(<FileReportModal open onClose={vi.fn()} />);
        fireEvent.change(screen.getByTestId('intel-file-handle'), { target: { value: 'Dead' } });
        await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
        fireEvent.click(within(screen.getByTestId('intel-file-matches')).getByRole('button', { name: /DeadeyeDrayton/ }));
        expect(screen.getByTestId('intel-file-existing')).toHaveTextContent('Already 11 records. Yours joins that file rather than starting a new one.');
        // The words are the reader's count, never a count of what they cannot read: none readable, no line at all.
        expect(existingFileLine({ records: 0 })).toBeNull();
        expect(existingFileLine(null)).toBeNull();
        expect(existingFileLine({ records: 1 })).toBe('Already 1 record. Yours joins that file rather than starting a new one.');
    });
});

// 16.0.7: the org a person belongs to is filed with the report, by name, picked from the orgs on file or typed.
describe('filing the org a person belongs to', () => {
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    const say = () => {
        fireEvent.change(screen.getByTestId('intel-file-what'), { target: { value: 'Flying with them.' } });
        fireEvent.click(screen.getByRole('radio', { name: /I was there/ }));
    };

    it('opened from a person\'s file it is on that person, finds the org on file and files its name', async () => {
        h.reads = { 'intel_index&q=nine&kind=org': { intelIndex: [{ id: 'o1', kind: 'org', handle: 'Nine-Tails', records: 3 }], intelIndexNext: null } };
        render(<FileReportModal open onClose={vi.fn()} about={{ subject: { id: SUBJECT, kind: 'person', handle: 'DeadeyeDrayton' }, onAffiliation: true }} />);
        fireEvent.change(screen.getByTestId('intel-file-org-input'), { target: { value: 'nine' } });
        await settle();
        fireEvent.click(within(screen.getByTestId('intel-file-org-matches')).getByRole('button', { name: 'Nine-Tails' }));
        expect(screen.getByTestId('intel-file-org-input')).toHaveValue('Nine-Tails');
        say();
        fireEvent.click(screen.getByTestId('intel-file-submit'));
        await settle();
        expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({ subjectId: SUBJECT, affiliatedOrg: 'Nine-Tails' }));
    });

    it('opened from an org\'s file it holds that org; about an org there is no such field and none is sent', async () => {
        h.reads = { intel_index: { intelIndex: [], intelIndexNext: null } };
        render(<FileReportModal open onClose={vi.fn()} about={{ affiliatedOrg: 'Nine-Tails' }} />);
        expect(screen.getByTestId('intel-file-org-input')).toHaveValue('Nine-Tails');
        fireEvent.change(screen.getByTestId('intel-file-handle'), { target: { value: 'Some Org' } });
        fireEvent.click(screen.getByRole('radio', { name: /^Org$/ }));
        expect(screen.queryByTestId('intel-file-org-input')).toBeNull();
        say();
        fireEvent.click(screen.getByTestId('intel-file-submit'));
        await settle();
        expect(h.act.mock.calls.find(([a]) => a === 'intel:file_report')?.[1]).not.toHaveProperty('affiliatedOrg');
    });

    it('a name on no file they can read is said and still filed; a failed search never claims it', async () => {
        h.reads = { intel_index: { intelIndex: [], intelIndexNext: null } };
        render(<FileReportModal open onClose={vi.fn()} about={{ subject: { id: SUBJECT, kind: 'person', handle: 'DeadeyeDrayton' } }} />);
        fireEvent.change(screen.getByTestId('intel-file-org-input'), { target: { value: 'NEWORG' } });
        await settle();
        expect(screen.getByTestId('intel-file-org-none')).toHaveTextContent('The name is still kept on the record.');
        h.reads = {};
        fireEvent.change(screen.getByTestId('intel-file-org-input'), { target: { value: 'NEWORG2' } });
        await settle();
        expect(screen.queryByTestId('intel-file-org-none')).toBeNull();
        say();
        fireEvent.click(screen.getByTestId('intel-file-submit'));
        await settle();
        expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({ affiliatedOrg: 'NEWORG2' }));
    });
});

describe('filing: the density of 1f', () => {
    it('no step repeats its title as a field label; when is "Just now" until the filer sets a time; the note says threat assessment', async () => {
        render(<FileReportModal open onClose={vi.fn()} />);
        expect(screen.getAllByText('What happened')).toHaveLength(1);
        expect(screen.getByRole('textbox', { name: 'What happened' })).toBe(screen.getByTestId('intel-file-what'));
        expect(screen.queryByTestId('intel-file-when')).toBeNull();
        fireEvent.click(screen.getByTestId('intel-file-when-now'));
        expect(screen.getByTestId('intel-file-when')).toBeInTheDocument();
        expect(screen.getByTestId('intel-file-modal').textContent).not.toMatch(/standing/i);
        expect(screen.getByTestId('intel-file-modal')).toHaveTextContent('moves no threat assessment');
    });
});

describe('Collection (1l)', () => {
    const task = (over: Partial<IntelTaskRow>): IntelTaskRow => ({
        id: '7a5c0000-0000-4000-8000-000000009001', question: 'Is the L1 pair still on station?', detail: null,
        subject: { id: SUBJECT, kind: 'person', handle: 'DeadeyeDrayton' }, place: null, priority: 'priority',
        windowStartsAt: '2026-10-15T00:00:00.000Z', windowEndsAt: '2099-01-01T00:00:00.000Z', level: 0, postedBy: null,
        postedAt: '2026-10-15T00:00:00.000Z', closedAt: null, closedReason: null, takers: 0, takenByMe: false, takenBy: [],
        answers: { in: 0, rejected: 0 }, ...over,
    });
    it('the header carries the exact count; a priority task is answered with one tap, a standing question filed against, with its answers', async () => {
        h.reads = {
            intel_tasks: {
                intelTasksCount: 2, intelTasksNext: null,
                intelTasks: [
                    task({}),
                    task({ id: '7a5c0000-0000-4000-8000-000000009002', priority: 'standing', windowEndsAt: null, question: 'Who is behind Red-Wake?', answers: { in: 1, rejected: 1 } }),
                ],
            },
        };
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        expect(screen.getByTestId('intel-collection-head')).toHaveTextContent('Collection · 2 open tasks');
        const [priority, standing] = screen.getAllByTestId('intel-task');
        expect(within(priority).getByRole('button', { name: /They're still there/ })).toBeInTheDocument();
        expect(within(priority).queryByRole('button', { name: /File against this task/ })).toBeNull();
        expect(within(standing).getByRole('button', { name: /File against this task/ })).toBeInTheDocument();
        expect(within(standing).queryByRole('button', { name: /They're still there/ })).toBeNull();
        expect(within(standing).getByTestId('intel-task-answers')).toHaveTextContent('1 report in · 1 rejected');
    });
    it('a count that could not be read draws no number (never 0)', async () => {
        h.reads = { intel_tasks: { intelTasksCount: null, intelTasksNext: null, intelTasks: [task({ answers: null })] } };
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        expect(screen.getByTestId('intel-collection-head')).toHaveTextContent(/^Collection · open tasks$/);
        expect(screen.queryByTestId('intel-task-answers')).toBeNull();
    });
});

describe('the words the lists and the queue draw', () => {
    it('headers: the exact count in the scope shown, or no number at all', () => {
        expect(advisoryHeading(5, 'open', false)).toBe('Standing advisories · 5 open');
        expect(advisoryHeading(2, 'closed', false)).toBe('Standing advisories · 2 rescinded');
        expect(advisoryHeading(1, 'open', true)).toBe('Standing advisories · 1 matches');
        expect(advisoryHeading(null, 'open', false)).toBe('Standing advisories');
        expect(collectionHeading('open', 1)).toBe('Collection · 1 open task');
        expect(collectionHeading('open', null)).toBe('Collection · open tasks');
        expect(collectionHeading('closed', 4)).toBe('Collection · closed tasks');
        expect(taskAnswersLine(null)).toBeNull();
        expect(taskAnswersLine({ in: 0, rejected: 0 })).toBeNull();
        expect(taskAnswersLine({ in: 2, rejected: 0 })).toBe('2 reports in');
    });
    it('the share line names only caveats the org marked as never leaving; the suggestion names nobody', () => {
        expect(shareConsequence([1], MARKERS)).toBeNull();
        expect(shareConsequence([1, 2], MARKERS)).toBe('NOFORN blocks the alliance share outright: no ally receives it, whatever they clear.');
        expect(suggestedLine(row({ level: 2 }), LADDER)).toBe('Suggested: Restricted.');
        expect(suggestedLine(row({ level: 2, filer: null }), LADDER)).toBeNull();
    });
    it('a source says when and why it was blocked or drifted; otherwise its kind and the subjects we share', () => {
        const day = (iso: string) => iso.slice(0, 10);
        const base = { id: 't1', tier: 'trusted' as const, partnerOrganizationId: 'p', partnerName: 'Vex', feed: null, setBy: null, setAt: '2026-08-22T00:00:00.000Z', driftReason: null, driftedAt: null, agreementRate: 0.92, agreementOverlap: 61, agreementAt: null };
        expect(sourceMeta({ kind: 'partner', tier: 'trusted', tiered: true, row: base }, day)).toBe('Partner org · 61 shared subjects');
        expect(sourceMeta({ kind: 'partner', tier: 'blocked', tiered: true, row: { ...base, tier: 'blocked', driftReason: 'Fed us a false hostile' } }, day)).toBe('Blocked 2026-08-22 · Fed us a false hostile');
        expect(sourceMeta({ kind: 'partner', tier: 'review', tiered: true, row: { ...base, tier: 'review', driftedAt: '2026-09-01T00:00:00.000Z', driftReason: 'Wrong twice' } }, day)).toBe('Drifted 2026-09-01 · Wrong twice');
        expect(sourceMeta({ kind: 'feed', tier: 'review', tiered: false, row: null }, day)).toBe('Feed · no tier set');
    });
});

describe('the advisory composer classifies (the hold is lifted)', () => {
    const fill = () => {
        fireEvent.change(screen.getByTestId('intel-advisory-instruction'), { target: { value: 'Refuse recovery contracts.' } });
        fireEvent.change(screen.getByTestId('intel-advisory-reason'), { target: { value: 'Bait pattern, three orgs.' } });
    };
    const sent = async () => {
        await act(async () => { fireEvent.click(screen.getByTestId('intel-advisory-submit')); });
        return h.act.mock.calls[0] as [string, Record<string, unknown>];
    };
    const advisoryRow = (over: Partial<IntelAdvisoryRow> = {}): IntelAdvisoryRow => ({
        id: 'ad000000-0000-4000-8000-000000000401', subject: { id: SUBJECT, kind: 'org', handle: 'Red-Wake Haulage' }, handle: 'Red-Wake Haulage',
        severity: 'high', instruction: 'Refuse recovery contracts.', reason: 'Bait pattern.', note: null, open: true, level: 1,
        markers: [{ id: 1, name: 'Security branch', code: 'SEC' }], foreign: false, issuedBy: { id: 5, name: 'Cdr Vale', avatarUrl: null },
        sourceLabel: null, createdAt: '2026-10-15T10:00:00.000Z', reviewDueAt: '2026-11-15T10:00:00.000Z', closedAt: null, closedReason: null,
        closedBy: null, own: true, ...over,
    });

    it('issuing offers the levels up to the issuer\'s own and the caveats they hold, and sends the choice', async () => {
        h.perms = new Set(['intel:view', 'warrant:create']);
        render(<AdvisoryModal open onClose={vi.fn()} />);
        const level = screen.getByTestId('intel-advisory-level') as HTMLSelectElement;
        expect([...level.options].map((o) => o.textContent)).toEqual(['Unrestricted', 'Internal', 'Restricted']);
        const dialog = screen.getByTestId('intel-advisory-modal');
        expect(within(dialog).getByText('SEC')).toBeTruthy();
        expect(within(dialog).queryByText('NOFORN')).toBeNull();
        fireEvent.change(screen.getByTestId('intel-advisory-subject-handle'), { target: { value: 'Red-Wake Haulage' } });
        fill();
        fireEvent.change(level, { target: { value: '2' } });
        fireEvent.click(within(dialog).getByText('SEC'));
        expect(screen.getByTestId('intel-advisory-reads-as').textContent).toBe(classificationOf(2, [1], LADDER, MARKERS));
        const [action, payload] = await sent();
        expect(action).toBe('intel:issue_advisory');
        expect(payload).toMatchObject({ level: 2, markerIds: [1] });
    });

    it('an untouched amend sends no level or caveats; a raised level is sent alone', async () => {
        h.perms = new Set(['intel:view', 'warrant:manage']);
        const { unmount } = render(<AdvisoryModal open onClose={vi.fn()} amend={advisoryRow()} />);
        const [, untouched] = await sent();
        expect(untouched).not.toHaveProperty('level');
        expect(untouched).not.toHaveProperty('markerIds');
        unmount();
        h.act.mockReset();
        render(<AdvisoryModal open onClose={vi.fn()} amend={advisoryRow()} />);
        fireEvent.change(screen.getByTestId('intel-advisory-level'), { target: { value: '2' } });
        const [, raised] = await sent();
        expect(raised).toMatchObject({ level: 2 });
        expect(raised).not.toHaveProperty('markerIds');
    });

    it('an issuer who reads it only as its author sees its marking, is offered no level or caveat and sends none', async () => {
        h.perms = new Set(['intel:view', 'warrant:manage']);
        render(<AdvisoryModal open onClose={vi.fn()} amend={advisoryRow({ level: 4, markers: [{ id: 2, name: 'Not releasable', code: 'NOFORN' }] })} />);
        expect(screen.queryByTestId('intel-advisory-level')).toBeNull();
        expect(screen.getByTestId('intel-advisory-reads-as').textContent).toBe(classificationOfRefs(4, [{ code: 'NOFORN', name: 'Not releasable' }], LADDER));
        const [, payload] = await sent();
        expect(payload).not.toHaveProperty('level');
        expect(payload).not.toHaveProperty('markerIds');
    });
});

describe('acts on the server\'s rules', () => {
    const can = (...p: string[]) => (x: string) => p.includes(x);
    it('bulletins: ten windows, seven days the ceiling; an ally\'s copy is renewed and ended at its source; a filed one is never deleted', () => {
        expect(BULLETIN_WINDOWS).toHaveLength(10);
        expect(Math.max(...BULLETIN_WINDOWS.map((w) => w.minutes))).toBe(10080);
        expect(BULLETIN_WINDOWS.some((w) => w.minutes === 0)).toBe(false);
        const live = { live: true, own: true, fromAlly: null, renewalsUnsighted: 0 };
        expect(bulletinActs(live, can('intel:create'))).toEqual({ renew: true, end: true, seen: true, remove: false });
        expect(bulletinActs({ ...live, own: false }, can('intel:create'))).toEqual({ renew: false, end: false, seen: true, remove: false });
        expect(bulletinActs({ ...live, fromAlly: { orgName: 'Hawks' } }, can('intel:create', 'intel:verify', 'intel:manage'))).toEqual({ renew: false, end: false, seen: true, remove: false });
        expect(bulletinActs({ ...live, live: false }, can('intel:create', 'intel:manage'))).toEqual({ renew: false, end: false, seen: false, remove: false });
    });
    it('bulletins: Renew and End only where the dispatcher (intel:create) and the handler both let them through', () => {
        const live = { live: true, own: false, fromAlly: null, renewalsUnsighted: 0 };
        // The client's can() resolves the implication ladder, as the dispatcher does: intel:verify implies intel:view, not intel:create.
        const held = (...p: string[]) => (x: string) => permissionSatisfied(p, x);
        expect(bulletinActs(live, held('intel:verify'))).toEqual({ renew: false, end: false, seen: false, remove: false });
        expect(bulletinActs(live, held('intel:manage'))).toMatchObject({ renew: false, end: false, remove: true });
        expect(bulletinActs(live, held('intel:create', 'intel:verify'))).toMatchObject({ renew: true, end: true });
        expect(bulletinActs(live, held('intel:create', 'intel:manage'))).toMatchObject({ renew: true, end: true });
        // Two renewals with no sighting: only intel:verify renews; anyone who may run it may still end it.
        const tired = { ...live, renewalsUnsighted: 2 };
        expect(bulletinActs({ ...tired, own: true }, held('intel:create'))).toMatchObject({ renew: false, end: true });
        expect(bulletinActs({ ...tired, own: true }, held('intel:create', 'intel:view:clearance'))).toMatchObject({ renew: false, end: true });
        expect(bulletinActs(tired, held('intel:create', 'intel:manage'))).toMatchObject({ renew: true, end: true });
        expect(bulletinActs(tired, held('intel:create', 'intel:verify'))).toMatchObject({ renew: true, end: true });
        expect(bulletinActs({ ...tired, renewalsUnsighted: 1, own: true }, held('intel:create'))).toMatchObject({ renew: true });
    });
    it('advisories: a partner\'s is never amended or kept here; Keep answers a review that is due; all need warrant:manage and intel:view', () => {
        const now = Date.parse('2026-10-15T00:00:00.000Z');
        const ours = { open: true, foreign: false, reviewDueAt: '2026-10-17T00:00:00.000Z' };
        const officer = can('warrant:manage', 'intel:view');
        expect(advisoryActs(ours, officer, now)).toEqual({ amend: true, rescind: true, keep: true });
        expect(advisoryActs({ ...ours, reviewDueAt: '2026-12-30T00:00:00.000Z' }, officer, now).keep).toBe(false);
        expect(advisoryActs({ ...ours, foreign: true }, officer, now)).toEqual({ amend: false, rescind: true, keep: false });
        expect(advisoryActs({ ...ours, open: false }, officer, now)).toEqual({ amend: false, rescind: false, keep: false });
        expect(advisoryActs(ours, can('warrant:manage'), now)).toEqual({ amend: false, rescind: false, keep: false });
    });
    it('sources: a feed with no tier reads Review (weighing nothing); a feed that names a tiered partner is that partner', () => {
        const partner = '0a9a0000-0000-4000-8000-000000000301';
        const lines = sourceLines(
            [{ id: 't1', tier: 'trusted', partnerOrganizationId: partner, partnerName: 'Crimson Vanguard', feed: null, setBy: null, setAt: '', driftReason: null, driftedAt: null, agreementRate: null, agreementOverlap: null, agreementAt: null }],
            [
                { id: 'f1', label: 'Vanguard feed', url: '', syncReports: true, syncWarrants: true, syncBulletins: true, inboundMaxClearance: 0, lastSyncedAt: null, partnerOrganizationId: partner, createdAt: '' },
                { id: 'f2', label: 'Drake Collective', url: '', syncReports: true, syncWarrants: false, syncBulletins: false, inboundMaxClearance: 0, lastSyncedAt: null, partnerOrganizationId: null, createdAt: '' },
            ],
        );
        expect(lines.map((l) => [l.name, l.tier, l.tiered, l.feedId])).toEqual([['Crimson Vanguard', 'trusted', true, null], ['Drake Collective', 'review', false, 'f2']]);
    });
});
