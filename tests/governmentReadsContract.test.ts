import { describe, it, expect } from 'vitest';
import {
    endReasonOf, END_REASON_WORDS, turnoutOf, mayProjectElection, secretTallyWithheld,
    parseGovPageSize, parseIdCursor, parseOrderCursor, parseStatusList, parseGovSearch, isGovOrderScope,
    BILL_LIST_STATUSES, STATUTE_LIST_STATUSES, GOV_GONE_WORDS,
} from '../lib/governmentReads';

// The Government reads' pure contract (lib/governmentReads.ts), the rules the readers and the client share.

describe('the office history\'s words', () => {
    it('reads the five stored reasons as themselves, and anything else as Ended (a stored text never leaves)', () => {
        expect(['term_ended', 'resigned', 'removed', 'org_left', 'restructured'].map(endReasonOf)).toEqual(['term_ended', 'resigned', 'removed', 'org_left', 'restructured']);
        for (const legacy of ['banned for griefing', 'Removed by X', '', null, undefined, 42]) expect(endReasonOf(legacy)).toBe('ended');
        expect(Object.values(END_REASON_WORDS)).toEqual(['Term ended', 'Resigned', 'Removed', 'Left the org', 'Restructured', 'Ended']);
    });
});

describe('turnout', () => {
    it('a percentage only when both counts are known and the electorate is above zero', () => {
        expect(turnoutOf(2, 4, 'snapshot', 50)).toEqual({ voters: 2, electorate: 4, electorateSource: 'snapshot', percent: 50, quorumPct: 50, reached: true });
        expect(turnoutOf(1, 3, 'live', 40)).toMatchObject({ percent: 33.3, reached: false });
        expect(turnoutOf(2, null, null, 50)).toMatchObject({ percent: null, reached: null });
        expect(turnoutOf(null, 4, 'snapshot', 50)).toMatchObject({ percent: null, reached: null });
        expect(turnoutOf(0, 0, 'live', null)).toMatchObject({ percent: null, quorumPct: null, reached: null });
        expect(turnoutOf(3, 4, 'snapshot', 0)).toMatchObject({ percent: 75, quorumPct: null, reached: null });
    });
});

describe('the projection\'s gate', () => {
    const base = { status: 'Voting', isOfficer: true, isCandidate: false, inElectorate: false, hasVoted: false };
    it('an officer, not a candidate, outside the electorate or voted, while the polls are open', () => {
        expect(mayProjectElection(base)).toBe(true);
        expect(mayProjectElection({ ...base, inElectorate: true, hasVoted: true })).toBe(true);
        expect(mayProjectElection({ ...base, inElectorate: true })).toBe(false);
        expect(mayProjectElection({ ...base, isCandidate: true, hasVoted: true })).toBe(false);
        expect(mayProjectElection({ ...base, isOfficer: false })).toBe(false);
        for (const status of ['Draft', 'Candidacy', 'Counting', 'Counted', 'Concluded', 'Void']) expect(mayProjectElection({ ...base, status })).toBe(false);
    });
});

describe('the secret tally', () => {
    it('withheld on a secret motion until it concluded', () => {
        for (const status of ['Open', 'Voting', 'Cancelled']) expect(secretTallyWithheld({ isSecretBallot: true, status })).toBe(true);
        for (const status of ['Passed', 'Failed']) expect(secretTallyWithheld({ isSecretBallot: true, status })).toBe(false);
        for (const status of ['Open', 'Voting', 'Cancelled', 'Passed']) expect(secretTallyWithheld({ isSecretBallot: false, status })).toBe(false);
    });
});

describe('the query values', () => {
    it('page sizes are the kit\'s', () => {
        expect([undefined, '', '25', '50', '100'].map(parseGovPageSize)).toEqual([25, 25, 25, 50, 100]);
        for (const bad of ['30', '0', '-25', '25.0', '1000', 'x', ['25']]) expect(parseGovPageSize(bad)).toBeNull();
    });

    it('cursors admit no comma, parenthesis or quote', () => {
        expect(parseIdCursor('42')).toBe(42);
        expect(parseIdCursor(undefined)).toBeNull();
        for (const bad of ['0', '01', '4.2', '1,2', '9'.repeat(17), 'x']) expect(parseIdCursor(bad)).toBe('bad');
        const id = 'aaaaaaaa-0000-4000-8000-000000000001';
        expect(parseOrderCursor('2026-10-07T01:02:03.123456+00:00', id.toUpperCase())).toEqual({ before: '2026-10-07T01:02:03.123456+00:00', beforeId: id });
        expect(parseOrderCursor(undefined, undefined)).toBeNull();
        for (const [b, i] of [['2026-10-07', id], ['2026-10-07T01:02:03Z', 'x'], ['2026-10-07T01:02:03Z),or(x', id], [undefined, id], ['2026-10-07T01:02:03Z', undefined]]) {
            expect(parseOrderCursor(b, i)).toBe('bad');
        }
    });

    it('a status list is the page\'s own, each once', () => {
        expect(parseStatusList('Draft,Voting', BILL_LIST_STATUSES)).toEqual(['Draft', 'Voting']);
        expect(parseStatusList(undefined, BILL_LIST_STATUSES)).toBeNull();
        expect(parseStatusList('Passed', BILL_LIST_STATUSES)).toBe('bad');
        expect(parseStatusList('Voting', STATUTE_LIST_STATUSES)).toBe('bad');
        expect(parseStatusList('Draft,Draft', BILL_LIST_STATUSES)).toBe('bad');
    });

    it('a search is plain text, refused past 80 characters, never cut', () => {
        expect(parseGovSearch('  fuel  ')).toEqual({ q: 'fuel' });
        expect(parseGovSearch('   ')).toEqual({ q: null });
        expect(parseGovSearch('x'.repeat(80))).toEqual({ q: 'x'.repeat(80) });
        expect(parseGovSearch('x'.repeat(81))).toEqual({ problem: 'The search can be 80 characters at most.' });
        expect(parseGovSearch('a\u2028b')).toEqual({ problem: 'Search accepts plain text only.' });
        expect(parseGovSearch(['a'])).toEqual({ problem: 'Search accepts plain text only.' });
    });

    it('an order scope is one of three', () => {
        expect(['in_force', 'all', 'mine'].every(isGovOrderScope)).toBe(true);
        expect(['drafts', '', 'ALL', undefined].some(isGovOrderScope)).toBe(false);
    });

    it('the gone words are one sentence each, no em dash', () => {
        for (const w of Object.values(GOV_GONE_WORDS)) expect(w).toMatch(/^That \w+ is no longer available\.$/);
    });
});
