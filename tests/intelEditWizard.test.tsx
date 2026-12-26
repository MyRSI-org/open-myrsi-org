import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// Editing an intelligence report opens the form it is filed in (the owner, 24 Dec 2026): the same four steps, strip and copy,
// everything filled in from the record. Each test fails if its rule is undone:
//   - every field opens on the record, for its filer and for an officer (who also has its tags and evidence links);
//   - the org they belong to sits in the Who step: added, changed, cleared; on an org's file never offered, one held only taken off;
//   - the place it holds is never lost by looking for another; only Remove it takes it off, and the same one picked again is no change;
//   - an officer on someone else's report is asked how sure the filer was;
//   - only what changed is sent, a level only where it was offered and moved, the subject and the caveats never;
//   - the note says what saving does by where the record is in its review;
//   - Save only once something changed and the text stands; Ctrl+Enter saves; a refusal is said in the dialog with everything kept;
//   - the subject is never swapped here: Move is offered where the caller may, and asks first about what was changed.
// =============================================================================

const h = vi.hoisted(() => ({
    reader: { id: 7, level: 2, held: [] as number[], bypass: false, board: false },
    rpc: vi.fn(),
    confirm: vi.fn(async () => true),
}));
const LADDER = [{ level: 0, name: 'Unrestricted' }, { level: 1, name: 'Internal' }, { level: 2, name: 'Restricted' }, { level: 3, name: 'Confidential' }];

vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async () => ({ intelIndex: [{ id: 'o1', kind: 'org', handle: 'Nine-Tails', word: null, confidence: null, clearsAll: true, records: 1, lastAt: null, openAdvisory: false, nextStepAt: null }], intelIndexNext: null }),
    wordsOf: (e: unknown, f: string) => (e instanceof Error ? e.message : f),
    useIntelReader: () => ({ reader: h.reader, ladder: LADDER, markers: [], can: () => true, ownHandle: null }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="subject-chip">{subject.handle}</span> }));
vi.mock('../components/views/logistics/places/CatalogueSearch', () => ({
    default: ({ onPick, onQuery, onTypedName }: { onPick: (loc: { id: number; name: string; path?: string }) => void; onQuery: (t: string) => void; onTypedName: () => void }) => (
        <>
            <input aria-label="Where" onChange={(e) => onQuery(e.target.value)} />
            <button type="button" onClick={() => onPick({ id: 41, name: 'Grim HEX' })}>Pick Grim HEX</button>
            <button type="button" onClick={() => onPick({ id: 12, name: 'ARC-L1', path: 'ARC-L1 (renamed)' })}>Pick ARC-L1</button>
            <button type="button" onClick={onTypedName}>Name it yourself</button>
        </>
    ),
}));

import EditReportModal from '../components/views/intel/file/EditReportModal';
import FileReportModal from '../components/views/intel/file/FileReportModal';
import type { IntelRecordRow, IntelSubjectRef } from '../lib/intelReads';
import { toLocalDatetimeValue } from '../lib/time';

const PERSON: IntelSubjectRef = { id: '5ab1ec70-0000-4000-8000-000000000101', kind: 'person', handle: 'DeadeyeDrayton' };
const ORG: IntelSubjectRef = { id: '5ab1ec70-0000-4000-8000-000000000102', kind: 'org', handle: 'VANTAREACH' };
const AT = '2026-12-20T18:30:00.000Z';
const record = (over: Partial<IntelRecordRow> = {}): IntelRecordRow => ({
    id: 'r1', subjectId: PERSON.id, kind: 'report', origin: 'local', state: 'unverified', sureness: 'second_hand', level: 1, markers: [], summary: 'Two Cutlasses at the L1 marker.',
    tags: [], evidenceUrls: [], place: { key: 12, name: 'ARC-L1', path: 'Stanton › ARC-L1', text: null }, occurredAt: AT, createdAt: AT, filer: { id: 7, name: 'Rin', avatarUrl: null },
    sourceLabel: null, own: true, acceptedAt: null, acceptedBy: null, acceptedByFiler: false, rejectedAt: null, rejectedReason: null, withdrawnAt: null, weightless: false,
    carriedThreat: null, affiliatedOrg: null, taskId: null, requestId: null, bulletinId: null, endsAt: null, ...over,
});
const accepted = (over: Partial<IntelRecordRow> = {}) => record({ state: 'accepted', own: false, level: 2, markers: [{ id: 1, name: 'Security branch', code: 'SEC' }], tags: ['interdiction', 'l1'], evidenceUrls: ['https://example.com/a'], affiliatedOrg: 'Nine-Tails', ...over });

const open = (r: IntelRecordRow, over: Partial<React.ComponentProps<typeof EditReportModal>> = {}) => {
    const onClose = vi.fn();
    const onSaved = vi.fn();
    const view = render(<EditReportModal record={r} subject={PERSON} manage={false} onClose={onClose} onSaved={onSaved} {...over} />);
    return { onClose, onSaved, ...view };
};
const officer = (r: IntelRecordRow, over: Partial<React.ComponentProps<typeof EditReportModal>> = {}) => { h.reader = { ...h.reader, bypass: true }; return open(r, { manage: true, ...over }); };
const save = async () => { await act(async () => { fireEvent.click(screen.getByTestId('intel-edit-submit')); }); };
const org = () => screen.getByTestId('intel-edit-org-input');
const stepOf = (el: HTMLElement) => el.closest('[data-step]')?.getAttribute('data-step');
const levels = () => within(screen.getByTestId('intel-edit-level'));

beforeEach(() => {
    h.reader = { id: 7, level: 2, held: [], bypass: false, board: false };
    h.rpc.mockReset();
    h.rpc.mockResolvedValue({ id: 'r1' });
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
});
afterEach(cleanup);

describe('the form opens on the record', () => {
    it("a filer's waiting report: every step filled in and done, no officer's fields", () => {
        open(record({ affiliatedOrg: 'Nine-Tails' }));
        expect(screen.getByRole('dialog', { name: 'Edit this report' })).toBeInTheDocument();
        expect(within(screen.getByTestId('intel-edit-who')).getByTestId('subject-chip')).toHaveTextContent('DeadeyeDrayton');
        expect(org()).toHaveValue('Nine-Tails');
        expect(screen.getByTestId('intel-edit-what')).toHaveValue('Two Cutlasses at the L1 marker.');
        expect(screen.getByTestId('intel-file-place')).toHaveTextContent('Stanton › ARC-L1');
        expect(screen.getByTestId('intel-edit-when')).toHaveValue(toLocalDatetimeValue(AT));
        expect(screen.getByRole('radio', { name: /Someone in the org told me/ })).toBeChecked();
        expect(levels().getByRole('radio', { name: 'Internal' })).toBeChecked();
        expect(screen.getByTestId('intel-edit-steps').querySelectorAll('[data-done]')).toHaveLength(4);
        expect(screen.getByTestId('intel-edit-steps').querySelector('[aria-current]')).toBeNull();
        expect(screen.queryByTestId('intel-edit-tags')).toBeNull();
        expect(screen.queryByTestId('intel-edit-evidence')).toBeNull();
        const copy = screen.getByTestId('intel-edit-preview');
        expect(copy).toHaveTextContent('As the officer will read it');
        expect(copy).toHaveTextContent('Two Cutlasses at the L1 marker.');
        expect(copy).toHaveTextContent('With Nine-Tails');
        expect(copy).toHaveTextContent('Unverified');
    });

    it("an officer's: its tags and evidence links too, and the copy carries its state, level and caveats", () => {
        officer(accepted({ kind: 'encounter' }));
        expect(screen.getByRole('dialog', { name: 'Edit this encounter' })).toBeInTheDocument();
        expect(screen.getByTestId('intel-edit-tags')).toHaveValue('interdiction, l1');
        expect(screen.getByTestId('intel-edit-evidence')).toHaveValue('https://example.com/a');
        expect(screen.getByTestId('intel-edit-preview-marking')).toHaveTextContent('RESTRICTED (SEC)');
        expect(screen.getByTestId('intel-edit-preview')).toHaveTextContent('Accepted');
        expect(screen.getByTestId('intel-edit-modal').querySelector('[data-capture="classified"]')).not.toBeNull();
    });

    it('no time on the record is said as none, never as now; a record that never said how sure is not held to it', async () => {
        officer(accepted({ occurredAt: null, sureness: null }));
        expect(screen.getByTestId('intel-edit-when-now')).toHaveTextContent('No time given');
        expect(screen.getByTestId('intel-edit-preview')).not.toHaveTextContent('Just now');
        expect(screen.getByTestId('intel-edit-steps').querySelector('[aria-current]')).toBeNull();
        fireEvent.change(org(), { target: { value: 'Vanguard' } });
        await save();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', affiliatedOrg: 'Vanguard' });
    });
});

describe('the org they belong to', () => {
    it('is in the Who step with the keyboard in it, and one is added alone', async () => {
        const { onClose, onSaved } = open(record());
        expect(stepOf(org())).toBe('1');
        expect(screen.getByRole('textbox', { name: 'Affiliation (the org they belong to)' })).toBe(org());
        expect(document.activeElement).toBe(org());
        fireEvent.change(org(), { target: { value: ' Nine-Tails ' } });
        await save();
        expect(h.rpc.mock.calls).toEqual([['intel:update_report', { reportId: 'r1', affiliatedOrg: 'Nine-Tails' }]]);
        expect(onSaved).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('is changed, and emptied it is cleared', async () => {
        const { unmount } = officer(accepted());
        fireEvent.change(org(), { target: { value: 'Vanguard' } });
        await save();
        unmount();
        officer(accepted());
        fireEvent.change(org(), { target: { value: '' } });
        await save();
        expect(h.rpc.mock.calls.map((c) => c[1])).toEqual([{ reportId: 'r1', affiliatedOrg: 'Vanguard' }, { reportId: 'r1', affiliatedOrg: null }]);
    });

    it("on an org's file it is not offered; one an older record holds is taken off, never changed", async () => {
        const { unmount } = officer(accepted({ affiliatedOrg: null }), { subject: ORG });
        expect(screen.queryByTestId('intel-edit-org-input')).toBeNull();
        expect(screen.queryByTestId('intel-edit-org-held')).toBeNull();
        unmount();
        officer(accepted(), { subject: ORG });
        expect(screen.queryByTestId('intel-edit-org-input')).toBeNull();
        const held = within(screen.getByTestId('intel-edit-org-held'));
        expect(held.getByText('Affiliation (the org they belong to)')).toBeInTheDocument();
        fireEvent.click(held.getByRole('button', { name: 'Take it off' }));
        fireEvent.click(held.getByRole('button', { name: 'Keep it' }));
        expect(screen.getByTestId('intel-edit-submit')).toBeDisabled();
        fireEvent.click(held.getByRole('button', { name: 'Take it off' }));
        await save();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', affiliatedOrg: null });
    });
});

describe('the place it holds', () => {
    const chip = () => screen.getByTestId('intel-file-place');
    const change = () => fireEvent.click(within(chip()).getByRole('button', { name: 'Change' }));
    const type = (v: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Where' }), { target: { value: v } });
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

    it('Change and then another edit sends no place; it says it stays, and Keep it goes back to it', async () => {
        open(record());
        change();
        expect(screen.getByTestId('intel-place-kept')).toHaveTextContent('Stanton › ARC-L1 stays unless you pick or type another.');
        expect(screen.getByTestId('intel-edit-preview')).toHaveTextContent('Stanton › ARC-L1');
        expect(screen.getByTestId('intel-edit-submit')).toBeDisabled();
        press('Keep it');
        expect(document.activeElement).toBe(within(chip()).getByRole('button', { name: 'Change' }));
        change();
        fireEvent.change(org(), { target: { value: 'Nine-Tails' } });
        await save();
        expect(h.rpc.mock.calls).toEqual([['intel:update_report', { reportId: 'r1', affiliatedOrg: 'Nine-Tails' }]]);
    });

    it('Remove it takes it off, said until it is saved and undone by Keep it', async () => {
        open(record());
        change();
        press('Remove it');
        expect(screen.getByTestId('intel-place-removed')).toHaveTextContent('Stanton › ARC-L1 is taken off when you save.');
        press('Keep it');
        expect(chip()).toHaveTextContent('Stanton › ARC-L1');
        expect(screen.getByTestId('intel-edit-submit')).toBeDisabled();
        change();
        press('Remove it');
        await save();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', placeKey: null, placeText: null });
    });

    it('typed words replace it; the box emptied again, or Keep the old one, brings it back', async () => {
        open(record());
        change();
        type('Behind the moon');
        expect(screen.getByTestId('intel-place-kept')).toHaveTextContent('Kept as typed unless you pick a place. It replaces Stanton › ARC-L1.');
        type('');
        expect(screen.getByTestId('intel-edit-submit')).toBeDisabled();
        type('Behind the moon');
        press('Keep the old one');
        expect(chip()).toHaveTextContent('Stanton › ARC-L1');
        change();
        type('Behind the moon');
        press('Name it yourself');
        expect(chip()).toHaveTextContent('Behind the moon');
        await save();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', placeKey: null, placeText: 'Behind the moon' });
    });

    it('Enter in the search never saves on half-typed words; Ctrl+Enter still saves', async () => {
        open(record());
        change();
        type('gri');
        const box = screen.getByRole('textbox', { name: 'Where' });
        // false: the form's own submit on Enter was stopped.
        expect(fireEvent.keyDown(box, { key: 'Enter' })).toBe(false);
        expect(fireEvent.keyDown(box, { key: 'g' })).toBe(true);
        expect(h.rpc).not.toHaveBeenCalled();
        await act(async () => { fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true }); });
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', placeKey: null, placeText: 'gri' });
    });

    it('the same place picked again is no change: nothing to save, nothing asked on leaving', async () => {
        const { onClose } = open(record());
        change();
        press('Pick ARC-L1');
        expect(chip()).toHaveTextContent('ARC-L1 (renamed)');
        expect(screen.getByTestId('intel-edit-submit')).toBeDisabled();
        await act(async () => { fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true })); });
        expect(h.confirm).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('how sure', () => {
    const FILER = [/They were there: it happened to them.*First hand/, /Someone else told them.*Second hand/, /They heard it around: worth checking.*Rumour/];

    it("on someone else's report it is asked about its filer", () => {
        officer(accepted());
        const asked = within(screen.getByRole('group', { name: 'How sure the filer was' }));
        expect(screen.queryByText('How sure are you')).toBeNull();
        for (const name of FILER) expect(asked.getByRole('radio', { name })).toBeInTheDocument();
        expect(asked.getAllByRole('radio')).toHaveLength(3);
        expect(asked.getByRole('radio', { name: /Second hand/ })).toBeChecked();
    });

    it("on the member's own, an officer's too, it is asked of them, as a filing does", () => {
        const { unmount } = officer(record({ own: true }));
        expect(within(screen.getByRole('group', { name: 'How sure are you' })).getByRole('radio', { name: /I was there: this happened to me/ })).toBeInTheDocument();
        unmount();
        render(<FileReportModal open onClose={vi.fn()} />);
        expect(within(screen.getByRole('group', { name: 'How sure are you' })).getByRole('radio', { name: /I was there: this happened to me/ })).toBeInTheDocument();
        expect(screen.getByRole('textbox', { name: 'Affiliation (the org they belong to)' })).toBeInTheDocument();
    });
});

describe('what is sent', () => {
    it('each field that moved and nothing else: never the subject, the caveats or an unmoved level', async () => {
        officer(accepted());
        fireEvent.change(screen.getByTestId('intel-edit-what'), { target: { value: 'Three of them.' } });
        fireEvent.click(within(screen.getByTestId('intel-file-place')).getByRole('button', { name: 'Change' }));
        fireEvent.click(screen.getByRole('button', { name: 'Pick Grim HEX' }));
        fireEvent.click(screen.getByRole('radio', { name: /First hand/ }));
        fireEvent.change(screen.getByTestId('intel-edit-tags'), { target: { value: 'l1' } });
        await save();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', what: 'Three of them.', placeKey: 41, sureness: 'first_hand', tags: ['l1'] });
    });

    it('a record as it opened offers no Save, however it spells itself; nor does an emptied text', () => {
        officer(accepted({ summary: ' Two Cutlasses. ', tags: ['two, words'], evidenceUrls: ['https://example.com/a b'] }));
        expect(screen.getByTestId('intel-edit-submit')).toBeDisabled();
        fireEvent.change(screen.getByTestId('intel-edit-what'), { target: { value: '   ' } });
        expect(screen.getByTestId('intel-edit-submit')).toBeDisabled();
    });

    it('a read that lands while it is open is never sent back as a change', async () => {
        const { rerender } = open(record());
        rerender(<EditReportModal record={record({ summary: 'An officer reworded it.', level: 0 })} subject={PERSON} manage={false} onClose={vi.fn()} onSaved={vi.fn()} />);
        fireEvent.change(org(), { target: { value: 'Nine-Tails' } });
        await save();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', affiliatedOrg: 'Nine-Tails' });
    });
});

describe('the classification', () => {
    it("a filer changes their suggestion, at most their own level; it says it is one", async () => {
        open(record());
        expect(levels().getAllByRole('radio')).toHaveLength(3);
        expect(screen.getByTestId('intel-edit-level')).toHaveTextContent('Suggest a classification');
        expect(screen.getByTestId('intel-edit-level-hint')).toHaveTextContent('The officer who accepts it sets the real level.');
        fireEvent.click(levels().getByRole('radio', { name: 'Restricted' }));
        expect(screen.getByTestId('intel-edit-preview-marking')).toHaveTextContent('RESTRICTED');
        await save();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', suggestedLevel: 2 });
    });

    // True whichever it is, and never says which.
    const notCleared = "You don't hold all the clearance it needs (its level and any caveats), so only an officer can change its classification.";
    it('is not offered to a filer who does not clear what the record is now (the server refuses it), its level or a caveat', async () => {
        const { unmount } = open(record({ level: 3 }));
        expect(levels().queryAllByRole('radio')).toHaveLength(0);
        expect(screen.getByTestId('intel-edit-level-hint')).toHaveTextContent(notCleared);
        fireEvent.change(org(), { target: { value: 'Nine-Tails' } });
        await save();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', affiliatedOrg: 'Nine-Tails' });
        unmount();
        open(record({ level: 0, markers: [{ id: 1, name: 'Security branch', code: 'SEC' }] }));
        expect(levels().queryAllByRole('radio')).toHaveLength(0);
        expect(screen.getByTestId('intel-edit-level-hint')).toHaveTextContent(notCleared);
        expect(screen.getByTestId('intel-edit-level-hint')).not.toHaveTextContent(/SEC/i);
    });

    it("an officer's on a reviewed record is its real level, and says so; the caveats stay", async () => {
        officer(accepted());
        expect(screen.getByTestId('intel-edit-level')).not.toHaveTextContent('Suggest');
        expect(screen.getByTestId('intel-edit-level-hint')).toHaveTextContent('This is its real level, not a suggestion');
        expect(screen.getByTestId('intel-edit-level-hint')).toHaveTextContent('Its caveats stay as they are.');
        fireEvent.click(levels().getByRole('radio', { name: 'Confidential' }));
        expect(screen.getByTestId('intel-edit-preview-marking')).toHaveTextContent('CONFIDENTIAL (SEC)');
        await save();
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', suggestedLevel: 3 });
    });
});

describe('what saving does, said', () => {
    it.each([
        ['a filer', record(), false, 'It keeps waiting for review', 'You can change it until an officer reviews it.'],
        ['an officer, waiting', record(), true, 'It keeps waiting for review', 'It moves no threat assessment until an officer accepts it.'],
        ['an officer, accepted', accepted(), true, 'It stays accepted', "DeadeyeDrayton's threat assessment is worked out again as soon as you save."],
        ['an officer, rejected', accepted({ state: 'rejected' }), true, 'It stays rejected', 'moves no threat assessment'],
    ] as const)('%s', (_who, r, manage, first, second) => {
        if (manage) officer(r); else open(r);
        const note = screen.getByTestId('intel-edit-note');
        expect(note).toHaveTextContent(first);
        expect(note).toHaveTextContent(second);
        expect(note.textContent?.includes('worked out again')).toBe(r.state === 'accepted');
    });
});

describe('saving and leaving', () => {
    it('Ctrl+Enter saves from the text, and only once something changed', async () => {
        open(record());
        const what = screen.getByTestId('intel-edit-what');
        await act(async () => { fireEvent.keyDown(what, { key: 'Enter', ctrlKey: true }); });
        expect(h.rpc).not.toHaveBeenCalled();
        fireEvent.change(what, { target: { value: 'Three of them.' } });
        await act(async () => { fireEvent.keyDown(what, { key: 'Enter', ctrlKey: true }); });
        expect(h.rpc).toHaveBeenCalledWith('intel:update_report', { reportId: 'r1', what: 'Three of them.' });
    });

    it("reviewed meanwhile: the server's words in the dialog, which stays open with everything typed", async () => {
        h.rpc.mockRejectedValueOnce(new Error('This report was already reviewed: it can no longer be edited.'));
        const { onClose, onSaved } = open(record());
        fireEvent.change(org(), { target: { value: 'Nine-Tails' } });
        await save();
        expect(within(screen.getByTestId('intel-edit-modal')).getByRole('alert')).toHaveTextContent('This report was already reviewed: it can no longer be edited.');
        expect(org()).toHaveValue('Nine-Tails');
        expect(onClose).not.toHaveBeenCalled();
        expect(onSaved).not.toHaveBeenCalled();
        expect(screen.getByTestId('intel-edit-submit')).not.toBeDisabled();
    });

    it('Move is offered only where the caller may, and asks first about what was changed', async () => {
        const { unmount } = open(record());
        expect(screen.queryByTestId('intel-edit-move')).toBeNull();
        unmount();
        const onMove = vi.fn();
        officer(accepted(), { onMove });
        expect(stepOf(screen.getByTestId('intel-edit-move'))).toBe('1');
        fireEvent.change(screen.getByTestId('intel-edit-tags'), { target: { value: 'l1' } });
        h.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(screen.getByTestId('intel-edit-move')); });
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onMove).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(screen.getByTestId('intel-edit-move')); });
        expect(onMove).toHaveBeenCalledTimes(1);
    });
});
