// The record's history pages; the cursor boundary and the client's landing guard.
//
// lib/recordHistory.ts is the ONE shape check a `personnel_history_page` cursor meets before it reaches a PostgREST
// filter (the handler answers 400 on it, the reader throws on it), and the one rebuild a page goes through when it
// lands on the client. Both are pure; this file holds every refusal shape the brief names, and the rebuild's
// failures, which must read as a failure (null), never as "the list is complete".

import { describe, it, expect } from 'vitest';
import {
    RECORD_HISTORY_SECTIONS, isRecordHistorySection, normaliseCursorId, pickHistoryPage, recordCursorProblem, sameCursor,
} from '../lib/recordHistory';
import { CURSOR_TIMESTAMP_RE } from '../lib/requestStates';

const T = '2026-09-28T10:00:00.123456+00:00';
const OP = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
const REQ = 'SR-ABC123';

describe('the sections', () => {
    it('are operations and requests, and nothing else is one', () => {
        expect([...RECORD_HISTORY_SECTIONS]).toEqual(['operations', 'requests']);
        for (const s of RECORD_HISTORY_SECTIONS) expect(isRecordHistorySection(s)).toBe(true);
        for (const s of ['events', 'changes', 'Operations', 'operations ', '', null, undefined, 1, {}]) expect(isRecordHistorySection(s), String(s)).toBe(false);
    });
});

describe('recordCursorProblem: the boundary before a PostgREST filter', () => {
    it('admits a cursor of each section, the timestamp exactly as PostgREST states it', () => {
        expect(recordCursorProblem('operations', T, OP)).toBeNull();
        expect(recordCursorProblem('operations', T, OP.toUpperCase())).toBeNull();
        expect(recordCursorProblem('requests', '2026-09-28T10:00:00+00:00', REQ)).toBeNull();
        expect(recordCursorProblem('requests', '2026-09-28T10:00:00Z', 'sr-abc123')).toBeNull();
        expect(recordCursorProblem('operations', '2026-09-28T10:00:00.123456789+00:00', OP)).toBeNull();
    });

    // Every character that could close the value and open a new filter arm, and what an unencoded `+` becomes.
    const BAD_BEFORE: ReadonlyArray<readonly [string, unknown]> = [
        ['a comma', `${T},id.gt.0`],
        ['an open paren', `${T}(`],
        ['a close paren', `${T})`],
        ['a double quote', `"${T}"`],
        ['a leading space', ` ${T}`],
        ['a trailing space', `${T} `],
        ['an unencoded + offset (it arrives as a space)', '2026-09-28T10:00:00 00:00'],
        ['an unparseable date', '2026-13-45T10:00:00+00:00'],
        ['an hour past 23', '2026-09-28T25:00:00+00:00'],
        ['a word', 'yesterday'],
        // Date.parse reads these; the one cursor shape does not (and the first carries a comma into the or-list).
        ['an RFC 2822 date', 'Mon, 28 Sep 2026 10:00:00 GMT'],
        ['a slash date', '2026/09/28 10:00:00'],
        ['a month name', 'September 28, 2026'],
        ['an empty string', ''],
        ['a number', 1790589600000],
        ['null', null],
        ['undefined', undefined],
        ['an array', [T]],
    ];
    it.each(BAD_BEFORE)('refuses a `before` with %s', (_what, before) => {
        expect(recordCursorProblem('operations', before, OP)).toBe('before');
        expect(recordCursorProblem('requests', before, REQ)).toBe('before');
    });

    it('does not add a second, stricter timestamp shape: the one regex admits a date-time space, as requests_page does', () => {
        // Postgres parses it and the server only ever emits `T`; the rule in api/query.ts is ONE shape.
        expect(CURSOR_TIMESTAMP_RE.test('2026-09-28 10:00:00+00:00')).toBe(true);
    });

    const BAD_OP_ID: ReadonlyArray<readonly [string, unknown]> = [
        ['a request id', REQ],
        ['not a uuid', 'not-a-uuid'],
        ['a uuid with a filter after it', `${OP},id.gt.0`],
        ['a uuid with a paren', `${OP})`],
        ['a uuid one character short', OP.slice(0, -1)],
        ['a padded uuid', ` ${OP}`],
        ['a number', 7],
        ['null', null],
    ];
    it.each(BAD_OP_ID)('refuses an operations `beforeId` that is %s', (_what, id) => {
        expect(recordCursorProblem('operations', T, id)).toBe('beforeId');
    });

    const BAD_REQ_ID: ReadonlyArray<readonly [string, unknown]> = [
        ['a uuid', OP],
        ['five characters', 'SR-ABC12'],
        ['seven characters', 'SR-ABC1234'],
        ['another prefix', 'RQ-ABC123'],
        ['a filter after it', `${REQ},id.gt.0`],
        ['a quote', `${REQ}"`],
        ['empty', ''],
        ['undefined', undefined],
    ];
    it.each(BAD_REQ_ID)('refuses a requests `beforeId` that is %s', (_what, id) => {
        expect(recordCursorProblem('requests', T, id)).toBe('beforeId');
    });

    it('refuses an unknown section before reading the rest', () => {
        expect(recordCursorProblem('events' as never, T, OP)).toBe('section');
    });
});

describe('normaliseCursorId: the id as the filter compares it', () => {
    it('lower-cases a uuid and upper-cases a request id (each is stored that way)', () => {
        expect(normaliseCursorId('operations', OP.toUpperCase())).toBe(OP);
        expect(normaliseCursorId('requests', 'sr-abc123')).toBe(REQ);
    });
});

const opRow = (over: Record<string, unknown> = {}) => ({ id: OP, name: 'Op Nightfall', status: 'Concluded', at: T, role: 'Medic', ...over });
const reqRow = (over: Record<string, unknown> = {}) => ({ id: REQ, serviceType: 'Rescue', status: 'Success', at: '2026-09-27T09:00:00+00:00', ...over });
const ok = (data: unknown) => ({ state: 'ok', data });

describe('pickHistoryPage: the client lands a page field by field', () => {
    it('accepts a well-formed operations page, rebuilt with the contract\'s keys only', () => {
        const body = ok({ rows: [opRow({ secret: 'x' }), opRow({ id: OP.replace('0f', '1f'), role: null })], next: { before: T, beforeId: OP, extra: 1 }, count: 147 });
        expect(pickHistoryPage(body, 'operations')).toEqual({
            rows: [
                { id: OP, name: 'Op Nightfall', status: 'Concluded', at: T, role: 'Medic' },
                { id: OP.replace('0f', '1f'), name: 'Op Nightfall', status: 'Concluded', at: T, role: null },
            ],
            next: { before: T, beforeId: OP },
        });
    });

    it('accepts a requests page, and a last page (`next: null`, the list is complete)', () => {
        expect(pickHistoryPage(ok({ rows: [reqRow()], next: null }), 'requests')).toEqual({ rows: [reqRow()], next: null });
        expect(pickHistoryPage(ok({ rows: [], next: null }), 'operations')).toEqual({ rows: [], next: null });
    });

    const FAILURES: ReadonlyArray<readonly [string, unknown]> = [
        ['an unavailable section', { state: 'unavailable' }],
        ['no body', null],
        ['a bare page, not a RecordRead', { rows: [opRow()], next: null }],
        ['a page with no `next` key', ok({ rows: [opRow()] })],
        ['a page whose `next` is undefined', ok({ rows: [opRow()], next: undefined })],
        ['rows that are not a list', ok({ rows: { 0: opRow() }, next: null })],
        ['a row whose id is not a uuid', ok({ rows: [opRow({ id: REQ })], next: null })],
        ['a row with an unknown status', ok({ rows: [opRow({ status: 'Flown' })], next: null })],
        ['a row with no name', ok({ rows: [opRow({ name: undefined })], next: null })],
        ['a row whose role is a number', ok({ rows: [opRow({ role: 3 })], next: null })],
        ['a row with no role key', ok({ rows: [opRow({ role: undefined })], next: null })],
        ['a row whose `at` is not a cursor time', ok({ rows: [opRow({ at: 'yesterday' })], next: null })],
        ['a row whose `at` carries a comma', ok({ rows: [opRow({ at: `${T},x` })], next: null })],
        ['a row whose `at` is empty', ok({ rows: [opRow({ at: '' })], next: null })],
        ['a `next` with a bad before', ok({ rows: [opRow()], next: { before: '2026-09-28T10:00:00 00:00', beforeId: OP } })],
        ['a `next` with a request id', ok({ rows: [opRow()], next: { before: T, beforeId: REQ } })],
        ['a `next` that is a string', ok({ rows: [opRow()], next: 'more' })],
        ['a `next` that is false', ok({ rows: [opRow()], next: false })],
    ];
    it.each(FAILURES)('is a failure (null), never complete, for %s', (_what, body) => {
        expect(pickHistoryPage(body, 'operations')).toBeNull();
    });

    it('holds each section to its own row shape', () => {
        expect(pickHistoryPage(ok({ rows: [opRow()], next: null }), 'requests')).toBeNull();
        expect(pickHistoryPage(ok({ rows: [reqRow()], next: null }), 'operations')).toBeNull();
        expect(pickHistoryPage(ok({ rows: [reqRow({ id: 'SR-12' })], next: null }), 'requests')).toBeNull();
        expect(pickHistoryPage(ok({ rows: [reqRow({ status: 'Done' })], next: null }), 'requests')).toBeNull();
        expect(pickHistoryPage(ok({ rows: [reqRow({ serviceType: null })], next: null }), 'requests')).toBeNull();
        expect(pickHistoryPage(ok({ rows: [reqRow({ at: null })], next: null }), 'requests')).toBeNull();
    });
});

describe('sameCursor: a page that cannot advance', () => {
    const A = { before: T, beforeId: OP };
    it('is the same place: the stamp byte-equal, the id equal whatever its case', () => {
        expect(sameCursor(A, { ...A })).toBe(true);
        expect(sameCursor(A, { before: T, beforeId: OP.toUpperCase() })).toBe(true);
        expect(sameCursor(null, null)).toBe(true);
        expect(sameCursor(undefined, null)).toBe(true);
    });
    it('is a different place otherwise; the stamp is compared verbatim, never re-parsed', () => {
        expect(sameCursor(A, null)).toBe(false);
        expect(sameCursor(null, A)).toBe(false);
        expect(sameCursor(A, { before: T, beforeId: OP.replace('0f', '1f') })).toBe(false);
        expect(sameCursor(A, { before: '2026-09-28T10:00:00.123457+00:00', beforeId: OP })).toBe(false);
        expect(sameCursor({ before: '2026-09-28T10:00:00+00:00', beforeId: OP }, { before: '2026-09-28T10:00:00Z', beforeId: OP })).toBe(false);
    });
});
