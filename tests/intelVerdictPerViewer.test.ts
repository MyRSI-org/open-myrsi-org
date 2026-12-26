import { describe, it, expect } from 'vitest';

//   - the word (the override, else the path at now) goes to every reader of the subject; CLEAR and TRUSTED read UNKNOWN off
//     the request board (request:dispatch / triage);
//   - a LINE goes only to a reader who clears its level and EVERY one of its markers (a NULL marker holds nothing);
//   - the score, the confidence, the reporters and the next step only to a reader who clears the whole row (its union);
//   - the clock, the hold and the decay path only to a reader who clears the row AND, when the row rests on the positive
//     half, sits on the board; the recency line the same (it reveals the drop: the score);
//   - an override's reason, signer and time only to a reader who clears the override's level;
//   - a subject with no row (or a row that does not parse) reads not_checked, never UNKNOWN.
// Each rule has a case here that fails if the rule is undone.

import { projectAssessment, shownWordOf, cleanLine, type StoredStanding, type StoredOverride } from '../lib/intelAssessment';
import { intelReaderOf, clearsDraws, clearsOwned, type IntelReader } from '../lib/intelReader';

const NOW = '2026-10-14T12:00:00.000Z';

const reader = (over: { level?: number; markers?: number[]; perms?: string[]; id?: number } = {}): IntelReader => intelReaderOf({
    id: over.id ?? 7,
    permissions: over.perms ?? ['intel:view'],
    clearanceLevel: { level: over.level ?? 0 },
    limitingMarkers: (over.markers ?? []).map((id) => ({ id })),
});

const LINES = [
    { kind: 'corroboration', value: 2, members: 2, reports: 3, maxLevel: 0, markers: [] },
    { kind: 'pattern', value: 2, incidents: 3, days: 7, placeKey: 42, maxLevel: 3, markers: [] },
    { kind: 'advisory', value: 1, severity: 'high', foreign: false, maxLevel: 1, markers: [5] },
    { kind: 'carried', value: 4, from: 'medium', since: '2026-10-01T00:00:00.000Z', maxLevel: 2, markers: [5, 6] },
    { kind: 'recency', value: -2, since: '2026-10-01T00:00:00.000Z', steps: 1, held: false, nextAt: '2026-12-15T00:00:00.000Z', board: false, maxLevel: 3, markers: [5, 6] },
];

function row(over: Partial<StoredStanding> = {}): StoredStanding {
    return {
        score: 9,
        decayWords: ['hostile', 'caution', 'watch', 'unknown'],
        decayAt: ['2026-10-01T00:00:00.000Z', '2026-10-31T00:00:00.000Z', '2026-12-15T00:00:00.000Z', '2027-02-13T00:00:00.000Z'],
        overrideWord: null,
        confidence: 'corroborated',
        reporters: 2,
        lines: LINES,
        maxLevel: 3,
        markers: [5, 6],
        clockAt: '2026-10-01T00:00:00.000Z',
        held: false,
        computedAt: '2026-10-10T00:00:00.000Z',
        ...over,
    };
}

const checked = (a: ReturnType<typeof projectAssessment>) => {
    if (a.state !== 'checked') throw new Error('expected a checked assessment');
    return a;
};

describe('the word: every reader, one row, read at now', () => {
    it('reads the path at the server clock (HOSTILE until 31 Oct, then CAUTION)', () => {
        expect(checked(projectAssessment(row(), null, reader(), NOW)).word).toBe('hostile');
        expect(checked(projectAssessment(row(), null, reader(), '2026-11-01T00:00:00.000Z')).word).toBe('caution');
    });

    it('the word reaches a reader who clears nothing of it (the word is the org\'s)', () => {
        const a = checked(projectAssessment(row(), null, reader({ level: 0 }), NOW));
        expect(a.word).toBe('hostile');
        expect(a.clearsAll).toBe(false);
    });

    it('a subject with no row reads not_checked, never UNKNOWN', () => {
        expect(projectAssessment(null, null, reader(), NOW)).toEqual({ state: 'not_checked' });
        expect(shownWordOf(null, reader(), NOW)).toBeNull();
    });

    it('a row whose path does not parse reads not_checked (never a guessed word)', () => {
        expect(projectAssessment(row({ decayWords: ['hostile', 'bogus' as never], decayAt: ['2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z'] }), null, reader(), NOW).state).toBe('not_checked');
        expect(projectAssessment(row({ decayAt: ['2026-10-01T00:00:00.000Z'] }), null, reader(), NOW).state).toBe('not_checked');
    });
});

describe('the board mapping', () => {
    const positive = row({ decayWords: ['trusted', 'clear', 'unknown'], decayAt: ['2026-10-01T00:00:00.000Z', '2026-12-30T00:00:00.000Z', '2027-03-30T00:00:00.000Z'], score: 0,
        lines: [{ kind: 'ledger', value: 0, jobs: 6, board: true, maxLevel: 0, markers: [] },
            { kind: 'recency', value: 0, since: '2026-10-01T00:00:00.000Z', steps: 0, held: false, nextAt: '2026-12-30T00:00:00.000Z', board: true, maxLevel: 0, markers: [] }],
        maxLevel: 0, markers: [] });

    it('CLEAR and TRUSTED read UNKNOWN off the board, themselves on it', () => {
        expect(checked(projectAssessment(positive, null, reader(), NOW)).word).toBe('unknown');
        expect(checked(projectAssessment(positive, null, reader({ perms: ['intel:view', 'request:dispatch'] }), NOW)).word).toBe('trusted');
        expect(checked(projectAssessment(positive, null, reader({ perms: ['intel:view', 'request:triage'] }), NOW)).word).toBe('trusted');
        expect(shownWordOf(positive, reader(), NOW)).toBe('unknown');
    });

    it('the ledger line, the clock, the path and a board recency line are the board\'s alone', () => {
        const off = checked(projectAssessment(positive, null, reader(), NOW));
        expect(off.lines.map((l) => l.kind)).toEqual([]);
        expect(off.clockAt).toBeNull();
        expect(off.path).toBeNull();
        expect(off.held).toBeNull();
        const on = checked(projectAssessment(positive, null, reader({ perms: ['intel:view', 'request:dispatch'] }), NOW));
        expect(on.lines.map((l) => l.kind)).toEqual(['ledger', 'recency']);
        expect(on.clockAt).toBe('2026-10-01T00:00:00.000Z');
        expect(on.path?.map((p) => p.word)).toEqual(['trusted', 'clear', 'unknown']);
    });

    it('off the board, no step of the positive half is ever the next step', () => {
        expect(checked(projectAssessment(positive, null, reader(), NOW)).nextStepAt).toBeNull();
        expect(checked(projectAssessment(positive, null, reader({ perms: ['intel:view', 'request:dispatch'] }), NOW)).nextStepAt).toBe('2026-12-30T00:00:00.000Z');
    });

    it('admin:access is not the board (only request:dispatch / triage)', () => {
        expect(checked(projectAssessment(positive, null, reader({ perms: ['intel:view', 'admin:access'] }), NOW)).word).toBe('unknown');
    });
});

describe('a line goes only to a reader who clears its level and every marker', () => {
    it('a level-0 reader with no markers sees only the public line', () => {
        expect(checked(projectAssessment(row(), null, reader(), NOW)).lines.map((l) => l.kind)).toEqual(['corroboration']);
    });

    it('the pattern line (level 3) needs level 3', () => {
        expect(checked(projectAssessment(row(), null, reader({ level: 2 }), NOW)).lines.map((l) => l.kind)).not.toContain('pattern');
        expect(checked(projectAssessment(row(), null, reader({ level: 3 }), NOW)).lines.map((l) => l.kind)).toContain('pattern');
    });

    it('the advisory line (level 1, caveat 5) needs the caveat as well as the level', () => {
        expect(checked(projectAssessment(row(), null, reader({ level: 5 }), NOW)).lines.map((l) => l.kind)).not.toContain('advisory');
        expect(checked(projectAssessment(row(), null, reader({ level: 5, markers: [5] }), NOW)).lines.map((l) => l.kind)).toContain('advisory');
    });

    it('the carried line (caveats 5 AND 6) needs EVERY caveat: holding one of two is not enough', () => {
        expect(checked(projectAssessment(row(), null, reader({ level: 5, markers: [5] }), NOW)).lines.map((l) => l.kind)).not.toContain('carried');
        expect(checked(projectAssessment(row(), null, reader({ level: 5, markers: [5, 6] }), NOW)).lines.map((l) => l.kind)).toContain('carried');
    });

    it('a NULL (or non-integer) in a stored line\'s markers is a marker nobody holds', () => {
        const damaged = row({ lines: [{ kind: 'pattern', value: 2, incidents: 3, days: 7, placeKey: 1, maxLevel: 0, markers: [null] }] });
        expect(checked(projectAssessment(damaged, null, reader({ level: 9, markers: [1, 2, 3] }), NOW)).lines).toEqual([]);
        expect(clearsDraws(reader({ markers: [1] }), { level: 0, markers: [null] })).toBe(false);
        expect(clearsDraws(reader({ markers: [1] }), { level: 0, markers: ['1'] })).toBe(false);
    });

    it('intel:manage clears every line; admin:access and intel:verify do not', () => {
        expect(checked(projectAssessment(row(), null, reader({ perms: ['intel:manage'] }), NOW)).lines.map((l) => l.kind))
            .toEqual(['corroboration', 'pattern', 'advisory', 'carried', 'recency']);
        expect(checked(projectAssessment(row(), null, reader({ perms: ['intel:view', 'admin:access'] }), NOW)).lines.map((l) => l.kind)).toEqual(['corroboration']);
        expect(checked(projectAssessment(row(), null, reader({ perms: ['intel:view', 'intel:verify'] }), NOW)).lines.map((l) => l.kind)).toEqual(['corroboration']);
    });

    it('a line is rebuilt from its kind\'s own fields (a key the engine never wrote never leaves)', () => {
        const odd = row({ lines: [{ kind: 'corroboration', value: 1, members: 1, reports: 1, maxLevel: 0, markers: [], recordIds: ['x'], handle: 'leak' }] });
        const line = checked(projectAssessment(odd, null, reader(), NOW)).lines[0] as unknown as Record<string, unknown>;
        expect(Object.keys(line).sort()).toEqual(['kind', 'level', 'markers', 'members', 'reports', 'value']);
        expect(cleanLine({ kind: 'mystery', value: 1, maxLevel: 0, markers: [] })).toBeNull();
    });
});

describe("the reader rule (lib/intelReader.ts): one's own is theirs; nobody is nobody's", () => {
    it("a reader's own filing is theirs at any level; a reader with no id owns nothing, a NULL owner is nobody's", () => {
        expect(clearsOwned(reader({ id: 7 }), { level: 9, markers: [3], ownerId: 7 })).toBe(true);
        expect(clearsOwned(reader({ id: 7 }), { level: 9, markers: [], ownerId: 8 })).toBe(false);
        const anonymous = intelReaderOf({ permissions: ['intel:view'] });
        expect(anonymous.id).toBeNull();
        expect(clearsOwned(anonymous, { level: 9, markers: [], ownerId: null })).toBe(false);
        expect(clearsOwned(anonymous, { level: 0, markers: [], ownerId: null })).toBe(true);
    });
});

describe('the score, the confidence and the next step need the whole row', () => {
    it('withheld (null, never 0) from a reader who does not clear the union', () => {
        const a = checked(projectAssessment(row(), null, reader({ level: 3, markers: [5] }), NOW));
        expect([a.score, a.confidence, a.reporters, a.nextStepAt]).toEqual([null, null, null, null]);
    });

    it('given to a reader who clears every level and caveat of the row', () => {
        const a = checked(projectAssessment(row(), null, reader({ level: 3, markers: [5, 6] }), NOW));
        expect(a.clearsAll).toBe(true);
        expect([a.score, a.confidence, a.reporters, a.nextStepAt]).toEqual([9, 'corroborated', 2, '2026-10-31T00:00:00.000Z']);
    });
});

describe('the clock, the hold and the recency line (board AND the row\'s union)', () => {
    it('the clock and the hold are withheld from a reader who does not clear the union', () => {
        const held = row({ held: true });
        const below = checked(projectAssessment(held, null, reader({ level: 3, markers: [5] }), NOW));
        expect(below.clockAt).toBeNull();
        expect(below.held).toBeNull();
        expect(below.path).toBeNull();
        const cleared = checked(projectAssessment(held, null, reader({ level: 3, markers: [5, 6] }), NOW));
        expect(cleared.clockAt).toBe('2026-10-01T00:00:00.000Z');
        expect(cleared.held).toBe(true);
        expect(cleared.path?.map((p) => p.word)).toEqual(['hostile', 'caution', 'watch', 'unknown']);
    });

    it('the recency line goes only with the whole row, even to a reader who clears its own draws', () => {
        const r = row({ lines: [{ ...LINES[4], maxLevel: 0, markers: [] }] });
        expect(checked(projectAssessment(r, null, reader({ level: 0 }), NOW)).lines.map((l) => l.kind)).toEqual([]);
        expect(checked(projectAssessment(r, null, reader({ level: 3, markers: [5, 6] }), NOW)).lines.map((l) => l.kind)).toEqual(['recency']);
    });
});

describe('the override', () => {
    const over: StoredOverride = { word: 'hostile', reason: 'Fired on our escort', level: 4, at: '2026-10-12T00:00:00.000Z', byId: 9 };
    const overridden = row({ overrideWord: 'hostile', decayWords: ['watch', 'unknown'], decayAt: ['2026-10-01T00:00:00.000Z', '2026-11-30T00:00:00.000Z'],
        lines: [...LINES.slice(0, 1), { kind: 'override', value: 0, word: 'hostile', maxLevel: 4, markers: [] }], maxLevel: 4, markers: [] });

    it('the word is the override\'s for everyone', () => {
        expect(checked(projectAssessment(overridden, over, reader(), NOW)).word).toBe('hostile');
        expect(shownWordOf(overridden, reader(), NOW)).toBe('hostile');
    });

    it('its reason, signer and time only to a reader at or above its level; never the override line below it', () => {
        const below = checked(projectAssessment(overridden, over, reader({ level: 3 }), NOW));
        expect(below.override).toBeNull();
        expect(below.lines.map((l) => l.kind)).not.toContain('override');
        const at = checked(projectAssessment(overridden, over, reader({ level: 4 }), NOW));
        expect(at.override).toEqual({ word: 'hostile', reason: 'Fired on our escort', at: '2026-10-12T00:00:00.000Z', byId: 9 });
        expect(at.lines.map((l) => l.kind)).toContain('override');
    });

    it('no next step and no path under an override', () => {
        const a = checked(projectAssessment(overridden, over, reader({ level: 4 }), NOW));
        expect(a.nextStepAt).toBeNull();
        expect(a.path).toBeNull();
    });
});
