// @vitest-environment jsdom
// "The award leaves the record, and the history gains 'Rescue Star withdrawn by Tess Aldren' with the date. The
// citation and the name of who gave it are gone." The line is a member_record_events row of kind `commendation`
// (the award's name as from_label, no to_label); this file holds its words and where it files in the stream. The
// "by <officer>" half is the line's `by` chip, drawn by the stream (tests/memberRecordUi.test.tsx, Lane C).

import { describe, it, expect } from 'vitest';
import { buildHistory, eventWords, historyCounts } from '../components/views/personnel/record/recordFormat';
import type { PersonnelRecord, RecordEvent } from '../types';

const LINE: RecordEvent = {
    id: '6f1c2a3b-0000-4000-8000-000000000001',
    kind: 'commendation',
    fromLabel: 'Rescue Star',
    toLabel: null,
    by: { id: 40, name: 'Cdr Vale' },
    at: '2026-09-28T10:00:00+00:00',
};

function recordWith(events: RecordEvent[]): PersonnelRecord {
    return {
        subject: {
            id: 10, name: 'Kestrel', rsiHandle: 'Kestrel', positions: [], memberSince: '2021-07-14T10:00:00.000Z',
            probationEnd: null, isSelf: true,
        },
        profile: null,
        counts: { requests: { state: 'ok', data: 0 }, certifications: 0, commendations: 0 },
        events: { state: 'ok', data: events },
        eventsMeta: null,
        historySince: null,
        positions: { state: 'ok', data: [] },
        requests: { state: 'ok', data: [] },
        certifications: [],
        commendations: [],
        specialisations: [],
    };
}

describe('a withdrawn commendation reads as its name, withdrawn', () => {
    it('names the award: "Rescue Star withdrawn", with no detail line (no citation, no awarder)', () => {
        expect(eventWords(LINE)).toEqual({ title: 'Rescue Star withdrawn', detail: null });
    });

    it('a line whose name could not be read says "Commendation withdrawn"', () => {
        expect(eventWords({ ...LINE, fromLabel: null })).toEqual({ title: 'Commendation withdrawn', detail: null });
        expect(eventWords({ ...LINE, fromLabel: '' })).toEqual({ title: 'Commendation withdrawn', detail: null });
    });

    it('never reads as the generic fallback, and never names a to_label (a withdrawal has none)', () => {
        expect(eventWords(LINE).title).not.toBe('Record changed');
        expect(eventWords({ ...LINE, toLabel: 'Something' }).title).toBe('Rescue Star withdrawn');
    });

    // A departure line (both labels null; who recorded it is the line's `by`, never the reason).
    it('a departure reads as leaving the organisation, never the generic fallback', () => {
        expect(eventWords({ ...LINE, kind: 'departure', fromLabel: null, toLabel: null })).toEqual({ title: 'Left the organisation', detail: null });
    });

    it('files under Changes, dated by the line, and counts there', () => {
        const rows = buildHistory(recordWith([LINE]));
        expect(rows).toEqual([{ key: `evt-${LINE.id}`, kind: 'changes', at: LINE.at, event: LINE }]);
        expect(historyCounts(rows)).toEqual({ all: 1, operations: 0, requests: 0, awards: 0, postings: 0, changes: 1 });
    });

    it('sits in date order with the other changes', () => {
        const rank: RecordEvent = { id: '6f1c2a3b-0000-4000-8000-000000000002', kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant', by: null, at: '2026-09-29T10:00:00+00:00' };
        const rows = buildHistory(recordWith([LINE, rank]));
        expect(rows.map((r) => (r.kind === 'changes' ? eventWords(r.event).title : r.kind))).toEqual(['Rank changed to Lieutenant', 'Rescue Star withdrawn']);
    });

    it('a withdrawn conduct entry is the Conduct card\'s line, never a History row or count', () => {
        const withdrawn: RecordEvent = { id: '6f1c2a3b-0000-4000-8000-000000000003', kind: 'conduct_withdrawn', fromLabel: 'Insubordination', toLabel: null, by: { id: 40, name: 'Cdr Vale' }, at: '2026-09-30T10:00:00+00:00' };
        const rows = buildHistory(recordWith([LINE, withdrawn]));
        expect(rows.map((r) => r.key)).toEqual([`evt-${LINE.id}`]);
        expect(historyCounts(rows).changes).toBe(1);
    });
});
