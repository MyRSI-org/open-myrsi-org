import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

// =============================================================================
// Intelligence records are for in-game matters only, a file names a person by RSI handle and an organisation by name and
// holds nothing more, and a file is never used to target or harass anyone in real life, or in the game in breach of its
// publishers' terms (Terms of Service 4.7; the line on screen says no more than that). "Add a short line on new intel
// files": every form where a member can open a NEW file says it, once, under its who.
//   - the picker's typed entry (File a report, Log an encounter as a sheet and as Collection's docked card, Raise a bulletin,
//     Issue an advisory), while a handle may be typed, whatever is on file (the screen never says what exists);
//   - the encounter sheet's suggestion that names no file (the MDT's "nothing on file", or a member who does not read the
//     Index), on the same test the filing uses to file by handle;
// and never where no new file can open: a file picked or suggested from the record, a picker that takes only a file on
// record (a task), an amend, or a screen that only reads.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(['intel:view', 'intel:create', 'intel:verify']),
    reads: {} as Record<string, unknown>,
    act: vi.fn(),
}));

const LADDER = [{ level: 0, name: 'Unrestricted' }, { level: 1, name: 'Internal' }];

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
    useIntelReader: () => ({ reader: { id: 5, level: 1, held: [], bypass: false, board: false }, ladder: LADDER, markers: [], can: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { alliances: { enabled: false } } } }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: () => new Promise(() => {}) } }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="subject-chip">{subject.handle}</span> }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ person }: { person: { name: string } }) => <span>{person.name}</span> }));
vi.mock('../components/views/logistics/places/CatalogueSearch', () => ({ default: () => <div data-testid="catalogue-search" /> }));

import { NEW_FILE_RULE } from '../components/views/intel/flowsModel';
import FileReportModal from '../components/views/intel/file/FileReportModal';
import LogSightingModal from '../components/views/intel/collection/LogSightingModal';
import CollectionPage from '../components/views/intel/collection/CollectionPage';
import RaiseBulletinModal from '../components/views/intel/bulletins/RaiseBulletinModal';
import AdvisoryModal from '../components/views/intel/advisories/AdvisoryModal';
import PostTaskModal from '../components/views/intel/collection/PostTaskModal';
import type { IntelAdvisoryRow } from '../lib/intelReads';

const SUBJECT = { id: '5ab1ec70-0000-4000-8000-000000000101', kind: 'person' as const, handle: 'DeadeyeDrayton' };
const WORDS = 'For in-game matters only. Identify people by RSI handle and organisations by name, nothing more. Never use a file to harass anyone, or to target anyone in real life.';

/** Every place the rule is drawn on the screen, by its words. */
const ruleLines = () => screen.queryAllByText(WORDS);

beforeEach(() => {
    h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
    h.reads = {};
    h.act.mockReset();
});
afterEach(cleanup);

describe('the words', () => {
    it('are the owner\'s line, with no em dash', () => {
        expect(NEW_FILE_RULE).toBe(WORDS);
        expect(NEW_FILE_RULE).not.toMatch(/—/);
    });
});

describe('every form that can open a new file says the rule once, under its who', () => {
    it('File a report: under the handle, and on a handle a door hands in (the debrief, a completed request)', () => {
        render(<FileReportModal open onClose={vi.fn()} />);
        expect(screen.getByTestId('intel-file-rule')).toHaveTextContent(WORDS);
        expect(ruleLines()).toHaveLength(1);
        cleanup();
        render(<FileReportModal open onClose={vi.fn()} handle="Pirate_Pete" />);
        expect(screen.getByTestId('intel-file-rule')).toHaveTextContent(WORDS);
        expect(ruleLines()).toHaveLength(1);
    });

    it('Log an encounter, opened empty (the header, ⌘K, the live op, the debrief)', () => {
        render(<LogSightingModal open onClose={vi.fn()} />);
        expect(screen.getByTestId('intel-sighting-subject-rule')).toHaveTextContent(WORDS);
        expect(ruleLines()).toHaveLength(1);
    });

    it('Log an encounter on a suggestion that names no file (the MDT\'s nothing on file, a member who does not read the Index); not on a file suggested from the record', () => {
        render(<LogSightingModal open onClose={vi.fn()} context={{ suggest: { id: null, handle: 'Pirate_Pete', kind: 'person' } }} />);
        expect(screen.getByTestId('intel-sighting-suggested-rule')).toHaveTextContent(WORDS);
        expect(ruleLines()).toHaveLength(1);
        cleanup();

        // The line follows the filing's own test: an empty id files by handle (which can open a file), so it says the rule.
        render(<LogSightingModal open onClose={vi.fn()} context={{ suggest: { id: '', handle: 'Pirate_Pete', kind: 'person' } }} />);
        expect(screen.getByTestId('intel-sighting-suggested-rule')).toHaveTextContent(WORDS);
        expect(ruleLines()).toHaveLength(1);
        cleanup();

        render(<LogSightingModal open onClose={vi.fn()} context={{ suggest: { id: SUBJECT.id, handle: SUBJECT.handle, kind: 'person', standing: 'watch' } }} />);
        expect(screen.getByTestId('intel-sighting-suggested')).toBeInTheDocument();
        expect(ruleLines()).toHaveLength(0);
        // "Someone else" opens the picker, where a handle can be typed: the rule is said there.
        fireEvent.click(screen.getByRole('button', { name: 'Someone else' }));
        expect(screen.getByTestId('intel-sighting-subject-rule')).toHaveTextContent(WORDS);
        expect(ruleLines()).toHaveLength(1);
    });

    it('Collection\'s docked sighting card, for a member who may log one; a reader\'s Collection (no card) says nothing', async () => {
        h.reads = { intel_tasks: { intelTasksCount: 0, intelTasksNext: null, intelTasks: [] } };
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        expect(screen.getByTestId('intel-sighting-card-subject-rule')).toHaveTextContent(WORDS);
        expect(ruleLines()).toHaveLength(1);
        cleanup();

        h.perms = new Set(['intel:view']);
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        expect(screen.getByTestId('intel-collection')).toBeInTheDocument();
        expect(screen.queryByTestId('intel-sighting-card')).toBeNull();
        expect(ruleLines()).toHaveLength(0);
    });

    it('Raise a bulletin, under its subject; not when it opens on a file from the record (Accept and raise)', () => {
        render(<RaiseBulletinModal open onClose={vi.fn()} />);
        expect(screen.getByTestId('intel-raise-subject-rule')).toHaveTextContent(WORDS);
        expect(ruleLines()).toHaveLength(1);
        cleanup();
        render(<RaiseBulletinModal open onClose={vi.fn()} subject={SUBJECT} />);
        expect(screen.getByTestId('intel-raise-subject-picked')).toBeInTheDocument();
        expect(ruleLines()).toHaveLength(0);
        // Change returns to the typed entry, where a new file can open again.
        fireEvent.click(screen.getByRole('button', { name: 'Change' }));
        expect(screen.getByTestId('intel-raise-subject-rule')).toHaveTextContent(WORDS);
    });

    it('Issue an advisory, under its subject; not when issued from a subject\'s file, and never on an amend', () => {
        render(<AdvisoryModal open onClose={vi.fn()} />);
        expect(screen.getByTestId('intel-advisory-subject-rule')).toHaveTextContent(WORDS);
        expect(ruleLines()).toHaveLength(1);
        cleanup();
        render(<AdvisoryModal open onClose={vi.fn()} subject={SUBJECT} />);
        expect(screen.getByTestId('intel-advisory-subject-picked')).toBeInTheDocument();
        expect(ruleLines()).toHaveLength(0);
        cleanup();
        const amend = {
            id: 'adv-1', subject: SUBJECT, handle: SUBJECT.handle, severity: 'caution', instruction: 'Keep clear.', reason: 'Interdictions.',
            level: 0, markers: [], open: true, foreign: false, reviewDueAt: null,
        } as unknown as IntelAdvisoryRow;
        render(<AdvisoryModal open onClose={vi.fn()} amend={amend} />);
        expect(screen.getByTestId('intel-advisory-modal')).toBeInTheDocument();
        expect(ruleLines()).toHaveLength(0);
    });
});

describe('where no new file can open, no rule', () => {
    it('Post a task: its subject is one on record only', () => {
        render(<PostTaskModal open onClose={vi.fn()} />);
        expect(screen.getByTestId('intel-task-modal')).toBeInTheDocument();
        expect(screen.queryByTestId('intel-task-subject-rule')).toBeNull();
        expect(ruleLines()).toHaveLength(0);
    });
});
