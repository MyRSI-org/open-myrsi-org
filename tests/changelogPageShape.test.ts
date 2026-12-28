import { describe, expect, it, vi } from 'vitest';
import { PREVIOUS_FROM, RELEASES, releaseAnchor, releaseIsoDate, type Release, type ReleaseLine } from '../lib/changelog/releases';
import {
    KIND_FIRST_LINES, KIND_FOLDS_PAST, MARK_MIN, SEARCH_MAX, branchRelease, changesWords, isPrevious, kindFold, kindsOf, lineMatches, markRuns,
    oneSentence, releaseTreatment, searchWords, timelineNodes, whatChangedHome, type RailRelease, type RailRow, type TimelineInput,
} from '../lib/changelog/pageShape';

// =============================================================================
// The changelog redesign: how the page reads its releases, as pure rules (lib/changelog/pageShape.ts). The screen only draws
// what these decide: each release's treatment, the kind fold, the search, What changed for you's home and the timeline's rows.
// Every count is read from RELEASES, never written here by hand (16.0.0 and the v15 history are frozen).
// =============================================================================

vi.mock('../lib/changelog/releases', async (importOriginal) => ({ ...(await importOriginal<object>()), ...(await import('./fixtures/releaseHistory')) }));

const byVersion = (v: string) => RELEASES.find((r) => r.version === v) as Release;
const PATCHES = RELEASES.filter((r) => !isPrevious(r.version) && r.version.split('.')[2] !== '0');
const PRE_V16 = ['15.6.0', '15.5.0', '15.4.1', '15.3.0', '15.2.0', '15.1.0', '15.0.0', '14.8.0'];

const railOf = (rs: readonly Release[]): RailRelease[] => rs.map((r) => ({
    id: releaseAnchor(r.version), version: r.version, title: r.title, date: releaseIsoDate(r.date), yanked: r.yanked === true,
    total: r.lines.length, kept: r.lines.length,
}));
const input = (over: Partial<TimelineInput> = {}): TimelineInput => ({
    releases: railOf(RELEASES), dividerAbove: null, lastRead: null, branch: null, forYou: null, ...over,
});
const nodes = (rows: readonly RailRow[]) => rows.flatMap((r) => (r.kind === 'node' ? [r] : r.kind === 'fold' ? r.nodes : []));
const shape = (rows: readonly RailRow[]) => rows.map((r) => (r.kind === 'node' ? r.version : r.kind === 'marker' ? `marker ${r.version}` : r.kind === 'era' ? 'era' : `fold ${r.nodes.map((n) => n.version).join(',')}`));

const L = (over: Partial<ReleaseLine> = {}): ReleaseLine =>
    ({ key: null, type: 'fixed', lead: 'A lead.', body: 'One sentence.', module: null, permission: null, link: null, ...over });

describe('the numbers, from the data', () => {
    it('Everything is every line of every release; 16.0.0 holds 210 in four kinds; the history 28', () => {
        const total = RELEASES.reduce((n, r) => n + r.lines.length, 0);
        // 277 on the day of the redesign, less the 15 platform lines cut; each patch since adds its own.
        expect(total).toBeGreaterThanOrEqual(262);
        expect(byVersion('16.0.0').lines).toHaveLength(210);
        expect(kindsOf(byVersion('16.0.0').lines).map((k) => [k.type, k.lines.length])).toEqual([['added', 50], ['changed', 75], ['fixed', 63], ['security', 22]]);
        expect(PRE_V16.reduce((n, v) => n + byVersion(v).lines.length, 0)).toBe(28);
        expect(changesWords(225)).toBe('225 changes');
        expect(changesWords(1)).toBe('1 change');
    });
});

describe('how a release reads', () => {
    it('one sentence is the split the Keep a Changelog test holds a patch to', () => {
        expect(oneSentence('It works.')).toBe(true);
        expect(oneSentence('Version 1.2 works now.')).toBe(true);
        expect(oneSentence('It works. It is quick.')).toBe(false);
        expect(oneSentence('Really? Yes.')).toBe(false);
        for (const r of PATCHES) for (const l of r.lines) expect(oneSentence(l.body), l.lead).toBe(l.body.trim().split(/(?<=[.!?])\s+/).length === 1);
    });

    it('every v16 patch reads whole, 16.0.0 as headlines, everything before v16 compact; a version that cannot be read by its lines', () => {
        expect(PREVIOUS_FROM).toBe('15.6.0');
        expect(PATCHES.length).toBeGreaterThanOrEqual(3);
        for (const r of PATCHES) expect(releaseTreatment(r), r.version).toBe('whole');
        expect(releaseTreatment(byVersion('16.0.0'))).toBe('headline');
        for (const v of PRE_V16) expect(releaseTreatment(byVersion(v)), v).toBe('compact');
        expect(RELEASES.filter((r) => isPrevious(r.version)).map((r) => r.version)).toEqual(PRE_V16);
        expect(releaseTreatment({ version: 'nonsense', lines: [L()] })).toBe('whole');
        expect(releaseTreatment({ version: 'nonsense', lines: [L({ body: 'One. Two.' })] })).toBe('headline');
        expect(isPrevious('nonsense')).toBe(false);
    });

    it('in Short a kind past eight lines shows its first six; In full, a search or a compact release never folds', () => {
        expect(KIND_FOLDS_PAST).toBe(8);
        expect(KIND_FIRST_LINES).toBe(6);
        const short = { mode: 'short', searching: false, treatment: 'headline' } as const;
        expect(kindFold(8, short)).toEqual({ first: 8, folded: 0 });
        expect(kindFold(9, short)).toEqual({ first: 6, folded: 3 });
        expect(kindFold(80, short)).toEqual({ first: 6, folded: 74 });
        expect(kindFold(14, { ...short, treatment: 'whole' })).toEqual({ first: 6, folded: 8 });
        expect(kindFold(80, { ...short, mode: 'full' })).toEqual({ first: 80, folded: 0 });
        expect(kindFold(80, { ...short, searching: true })).toEqual({ first: 80, folded: 0 });
        expect(kindFold(80, { ...short, treatment: 'compact' })).toEqual({ first: 80, folded: 0 });
        // 16.0.0's four folds, read from its kinds.
        const folds = kindsOf(byVersion('16.0.0').lines).map((k) => kindFold(k.lines.length, short).folded);
        expect(folds).toEqual([44, 69, 57, 16]);
    });
});

describe('the search', () => {
    it('every word, case and accents aside, in the lead, the body, the module name or the permission words', () => {
        expect(searchWords('  Café   VOICE ')).toEqual(['cafe', 'voice']);
        expect(searchWords('')).toEqual([]);
        expect(searchWords('x'.repeat(200))[0]).toHaveLength(SEARCH_MAX);
        const line = L({ lead: 'The Wiki’s pages.', body: 'A résumé is kept.' });
        expect(lineMatches(line, [], null, null)).toBe(true);
        expect(lineMatches(line, searchWords('wiki'), null, null)).toBe(true);
        expect(lineMatches(line, searchWords('RESUME'), null, null)).toBe(true);
        expect(lineMatches(line, searchWords('wiki resume'), null, null)).toBe(true);
        expect(lineMatches(line, searchWords('wiki voice'), null, null)).toBe(false);
        expect(lineMatches(line, searchWords('intelligence'), 'Intelligence', null)).toBe(true);
        expect(lineMatches(line, searchWords('hub'), null, 'View Intelligence Hub')).toBe(true);
    });

    it('marks the words as written, accents and case kept', () => {
        const runs = markRuns('A Résumé, a resume.', searchWords('resume'));
        expect(runs.filter((r) => r.hit).map((r) => r.text)).toEqual(['Résumé', 'resume']);
        expect(runs.map((r) => r.text).join('')).toBe('A Résumé, a resume.');
        expect(runs.map((r) => r.start)).toEqual([0, 2, 8, 12, 18]);
        expect(markRuns('Nothing here.', [])).toEqual([{ text: 'Nothing here.', hit: false, start: 0 }]);
    });

    it('a word of one character filters but is never marked: one letter would mark most of the page', () => {
        expect(MARK_MIN).toBe(2);
        expect(lineMatches({ lead: 'A lead.', body: 'Its body.' }, searchWords('a'), null, null)).toBe(true);
        expect(markRuns('A lead, a body.', searchWords('a'))).toEqual([{ text: 'A lead, a body.', hit: false, start: 0 }]);
        // Beside a longer word, only the longer one is marked.
        expect(markRuns('A lead, a body.', searchWords('a body')).filter((r) => r.hit).map((r) => r.text)).toEqual(['body']);
    });
});

describe('What changed for you lives in the release that opened its line', () => {
    it('16.0 gives 16.0.0; a line with no .0 release gives Current; no releases, none', () => {
        expect(whatChangedHome(RELEASES, '16.0')).toBe('16.0.0');
        expect(whatChangedHome(RELEASES, '16.9')).toBe(RELEASES[0].version);
        expect(whatChangedHome([], '16.0')).toBeNull();
    });

    it('the newest headline release carries the timeline\'s branch: 16.1.0 today', () => {
        expect(branchRelease(RELEASES)).toBe('16.1.0');
        expect(branchRelease(RELEASES.filter((r) => r.version !== '16.1.0'))).toBe('16.0.0');
        expect(branchRelease(RELEASES.filter((r) => !['16.1.0', '16.0.0'].includes(r.version)))).toBeNull();
    });
});

describe('the timeline\'s rows', () => {
    it('every release a node in order; two lines for the newest three and every v16 x.y.0, one for the rest; the era before 15.6.0', () => {
        const rows = timelineNodes(input());
        expect(nodes(rows).map((n) => n.version)).toEqual(RELEASES.map((r) => r.version));
        expect(rows.findIndex((r) => r.kind === 'era')).toBe(rows.findIndex((r) => r.kind === 'node' && r.version === '15.6.0') - 1);
        for (const [i, n] of nodes(rows).entries()) {
            const two = i < 3 || (!isPrevious(n.version as string) && (n.version as string).endsWith('.0'));
            expect(n.form, n.version as string).toBe(two ? 'two' : 'one');
        }
        expect(nodes(rows)[0].current).toBe(true);
        expect(nodes(rows).filter((n) => n.current)).toHaveLength(1);
        expect(nodes(rows).every((n) => !n.isNew)).toBe(true);
        expect(rows.some((r) => r.kind === 'marker')).toBe(false);
        // Beside 16.1.1 (Current) 16.0 holds ten patches: the oldest seven fold into one row.
        expect(rows.filter((r) => r.kind === 'fold').map((r) => (r.kind === 'fold' ? r.nodes.map((n) => n.version) : []))).toEqual([['16.0.7', '16.0.6', '16.0.5', '16.0.4', '16.0.3', '16.0.2', '16.0.1']]);
        expect(nodes(rows).map((n) => n.total)).toEqual(RELEASES.map((r) => r.lines.length));
    });

    it('the marker sits directly above the release the divider is above, and every node above it is new', () => {
        const rows = timelineNodes(input({ dividerAbove: '16.0.0', lastRead: '16.0.0' }));
        const at = shape(rows).indexOf('marker 16.0.0');
        expect(shape(rows)[at + 1]).toBe('16.0.0');
        const ns = nodes(rows);
        const newOnes = ns.filter((n) => n.isNew).map((n) => n.version);
        expect(newOnes).toEqual(RELEASES.slice(0, RELEASES.findIndex((r) => r.version === '16.0.0')).map((r) => r.version));
        // A pre-v16 last read: the marker inside the past, after the era row.
        const past = shape(timelineNodes(input({ dividerAbove: '15.5.0', lastRead: '15.5.0' })));
        expect(past.indexOf('marker 15.5.0')).toBeGreaterThan(past.indexOf('era'));
        expect(past[past.indexOf('marker 15.5.0') + 1]).toBe('15.5.0');
        // The first release before v16: the era row, then the marker, then its node, as the page draws "Previous releases" and
        // then the divider inside its panel.
        const first = shape(timelineNodes(input({ dividerAbove: '15.6.0', lastRead: '15.6.0' })));
        const era = first.indexOf('era');
        expect(first.slice(era, era + 3)).toEqual(['era', 'marker 15.6.0', '15.6.0']);
    });

    it('the branch on the newest headline release only, its kinds the filter keeps; For you under the release that holds it', () => {
        const rows = timelineNodes(input({
            branch: { version: '16.0.0', kinds: [{ type: 'added', kept: 3 }, { type: 'changed', kept: 0 }, { type: 'fixed', kept: 2 }] },
            forYou: { version: '16.0.0', count: 12 },
        }));
        const branched = nodes(rows).filter((n) => n.branch !== null);
        expect(branched.map((n) => n.version)).toEqual(['16.0.0']);
        expect(branched[0].branch).toEqual({ forYou: 12, kinds: [{ type: 'added', kept: 3 }, { type: 'fixed', kept: 2 }] });
        const failed = nodes(timelineNodes(input({ forYou: { version: RELEASES[0].version, count: 'failed' } })));
        expect(failed[0].branch).toEqual({ forYou: 'failed', kinds: [] });
    });

    it('the patch fold takes the oldest patches past three besides Current, never the marked release or newer, never one alone', () => {
        const rel = (v: string): Release => ({ version: v, title: `Patch ${v}`, date: '2027-01-01', lines: [L()] });
        const MANY = ['16.0.8', '16.0.7', '16.0.6', '16.0.5', '16.0.4', '16.0.3', '16.0.2', '16.0.1', '16.0.0'].map(rel);
        expect(shape(timelineNodes(input({ releases: railOf(MANY) })))).toEqual(
            ['16.0.8', '16.0.7', '16.0.6', '16.0.5', 'fold 16.0.4,16.0.3,16.0.2,16.0.1', '16.0.0'],
        );
        expect(shape(timelineNodes(input({ releases: railOf(MANY), dividerAbove: '16.0.3', lastRead: '16.0.3' })))).toEqual(
            ['16.0.8', '16.0.7', '16.0.6', '16.0.5', '16.0.4', 'marker 16.0.3', '16.0.3', 'fold 16.0.2,16.0.1', '16.0.0'],
        );
        expect(shape(timelineNodes(input({ releases: railOf(MANY), dividerAbove: '16.0.2', lastRead: '16.0.2' }))).some((s) => s.startsWith('fold'))).toBe(false);
        // Today (16.1.1 Current) 16.0.7 to 16.0.1 fold, and nothing folds while the reader last read 16.0.2.
        expect(shape(timelineNodes(input())).slice(0, 7)).toEqual(['16.1.1', '16.1.0', '16.0.10', '16.0.9', '16.0.8', 'fold 16.0.7,16.0.6,16.0.5,16.0.4,16.0.3,16.0.2,16.0.1', '16.0.0']);
        expect(timelineNodes(input({ dividerAbove: '16.0.2', lastRead: '16.0.2' })).some((r) => r.kind === 'fold')).toBe(false);
    });
});
