import { describe, it, expect, vi } from 'vitest';

// A subject's Associates, against the evaluating PostgREST fake (tests/fixtures/intelReadsFake.ts). An org's file lists
// the people our ACCEPTED records the reader clears put in it (`affiliated_org` matched to its handle,
// case-insensitively); a person's file lists the org subjects their records name (matched to handle_key). Only subjects
// the reader may open are rows; one they may not open is counted, never named. Decision records never count. The read
// pages; the moved Alliances reader (clearedAffiliationsOf) pages past PostgREST's 1,000 rows instead of refusing.

const h = vi.hoisted(() => ({ fake: null as null | { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown } }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => (h.fake as NonNullable<typeof h.fake>).from(t),
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).rpc(fn, a),
        },
    };
});

import { clearedAffiliationsOf, readSubjectAssociates } from '../lib/db/intel/reads/associates';
import * as sight from '../lib/db/alliances/reads/intelSight';
import { readBlockedSources } from '../lib/db/intel/reads/common';
import { intelReaderOf } from '../lib/intelReader';
import { decodeAssociatesCursor, encodeAssociatesCursor } from '../lib/intelReads';
import { makeIntelReadsFake, subject, record, standing, user, ORG, OTHER_ORG, NOW, type Row } from './fixtures/intelReadsFake';

const EMPTY: Record<string, Row[]> = {
    intel_subjects: [], intel_reports: [], intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [],
    intel_source_tiers: [], trusted_intel_feeds: [], users: [user(5)], intel_standings: [], organizations: [],
    security_limiting_markers: [],
};
const install = (tables: Record<string, Row[]>) => { h.fake = makeIntelReadsFake({ ...EMPTY, ...tables }).client; };
const reader = (level = 1) => intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level } });
const page = (id: unknown, r = reader(), after: string | null = null, limit = 25) =>
    readSubjectAssociates(ORG, r, id as string, { after, limit, now: NOW });

describe("an org's Associates: the people our accepted records put in it", () => {
    const nine = subject({ kind: 'org', handle: 'Nine-Tails', handle_key: 'nine-tails' });
    const marrow = subject({ handle: 'Marrow_Vex', handle_key: 'marrow_vex' });
    const ghost = subject({ handle: 'GhostlineRuiz', handle_key: 'ghostlineruiz' });
    const quiet = subject({ handle: 'Quiet', handle_key: 'quiet' });
    const sub = subject({ kind: 'org', handle: 'Tail Wing', handle_key: 'tail wing' });
    const world = () => ({
        intel_subjects: [nine, marrow, ghost, quiet, sub],
        intel_standings: [standing(marrow.id as string)],
        intel_reports: [
            record(nine.id as string),
            // Two accepted records put Marrow in Nine-Tails (one spelled in another case), one puts Ghostline there.
            record(marrow.id as string, { affiliated_org: 'Nine-Tails' }),
            record(marrow.id as string, { affiliated_org: 'nine-tails' }),
            record(ghost.id as string, { affiliated_org: 'NINE-TAILS' }),
            // Never: a record still waiting, a decision record, one above the reader, and an org's own affiliation.
            record(quiet.id as string, { affiliated_org: 'Nine-Tails', review_state: 'unverified' }),
            record(quiet.id as string, { affiliated_org: 'Nine-Tails', record_kind: 'decision' }),
            record(quiet.id as string, { affiliated_org: 'Nine-Tails', classification_level: 4 }),
            record(sub.id as string, { affiliated_org: 'Nine-Tails' }),
        ],
    });

    it('lists the person subjects, most records first, each with its one word and how many records link them', async () => {
        install(world());
        const out = await page(nine.id);
        expect(out?.rows.map((r) => [r.subject.handle, r.subject.kind, r.records, r.word])).toEqual([
            ['Marrow_Vex', 'person', 2, 'hostile'],
            ['GhostlineRuiz', 'person', 1, null],
        ]);
        expect([out?.total, out?.withheld, out?.next]).toEqual([2, 0, null]);
        // Nothing of the waiting, decision or classified records, nor the org filed under it, reaches the answer.
        expect(JSON.stringify(out)).not.toMatch(/Quiet|Tail Wing/);
    });

    it('pages by its keyset: every associate once, in order', async () => {
        install(world());
        const first = await page(nine.id, reader(), null, 1);
        expect(first?.rows.map((r) => r.subject.handle)).toEqual(['Marrow_Vex']);
        expect(first?.next).not.toBeNull();
        const second = await page(nine.id, reader(), first?.next ?? null, 1);
        expect(second?.rows.map((r) => r.subject.handle)).toEqual(['GhostlineRuiz']);
        expect(second?.next).toBeNull();
    });

    it('a cleared reader one level up sees the classified record too (the legs, never a second rule)', async () => {
        install(world());
        const out = await page(nine.id, reader(4));
        expect(out?.rows.map((r) => r.subject.handle)).toEqual(['Marrow_Vex', 'GhostlineRuiz', 'Quiet']);
    });
});

describe("a person's Associates: the org subjects their records name", () => {
    const vex = subject({ handle: 'Marrow_Vex', handle_key: 'marrow_vex' });
    const nine = subject({ kind: 'org', handle: 'Nine-Tails', handle_key: 'nine-tails' });
    const hidden = subject({ kind: 'org', handle: 'Black Lantern', handle_key: 'black lantern' });
    const world = () => ({
        intel_subjects: [vex, nine, hidden],
        intel_reports: [
            record(nine.id as string),
            record(vex.id as string, { affiliated_org: ' nine-tails ' }),
            record(vex.id as string, { affiliated_org: 'Nine-Tails' }),
            // An org on file the reader may not open (its only record is above them): named as the record says it, no more.
            record(vex.id as string, { affiliated_org: 'Black Lantern' }),
            record(hidden.id as string, { classification_level: 4 }),
            // A name with no org subject on file stays on its record.
            record(vex.id as string, { affiliated_org: 'Nobody On File' }),
        ],
    });

    it('lists the org subjects the reader may open; every other name reads as the record says it, with no count of those on file', async () => {
        install(world());
        const out = await page(vex.id);
        expect(out?.rows.map((r) => [r.subject.handle, r.subject.kind, r.records])).toEqual([['Nine-Tails', 'org', 2]]);
        expect([out?.total, out?.withheld]).toEqual([1, 0]);
        // Every other name on the records they clear is listed as the record says it, the withheld org's among them: leaving it
        // out would tell the reader which of the names holds a file they may not open. No id and no file is named for either.
        expect(out?.named).toEqual([{ handle: 'Black Lantern', records: 1 }, { handle: 'Nobody On File', records: 1 }]);
        expect(out?.namedMore).toBe(0);
        expect(JSON.stringify(out)).not.toContain(hidden.id as string);
    });

    it('a name reads the same whether its file is withheld or was never made; one only on a record above the reader is not named', async () => {
        install(world());
        const withFile = await page(vex.id);
        install({ ...world(), intel_subjects: [vex, nine] });
        const without = await page(vex.id);
        // The whole answer, not the names alone: a count beside them would say how many hold a file.
        expect(without).toEqual(withFile);
        install({ ...world(), intel_reports: [record(vex.id as string), record(vex.id as string, { affiliated_org: 'Secret Cell', classification_level: 4 }), record(vex.id as string, { affiliated_org: 'Waiting Org', review_state: 'unverified' })] });
        expect((await page(vex.id))?.named).toEqual([]);
    });

    it('one leading "@" on either side is no part of the name', async () => {
        const at = subject({ kind: 'org', handle: '@Black Lantern', handle_key: '@black lantern' });
        install({
            intel_subjects: [vex, nine, at],
            intel_reports: [record(nine.id as string), record(at.id as string), record(vex.id as string, { affiliated_org: '@Nine-Tails' }), record(vex.id as string, { affiliated_org: 'Black Lantern' })],
        });
        const out = await page(vex.id);
        expect(out?.rows.map((r) => [r.subject.handle, r.records]).sort()).toEqual([['@Black Lantern', 1], ['Nine-Tails', 1]]);
        expect(out?.named).toEqual([]);
        expect((await page(nine.id))?.rows.map((r) => r.subject.handle)).toEqual(['Marrow_Vex']);
    });

    it('names past the cap are counted, never dropped in silence', async () => {
        install({ intel_subjects: [vex], intel_reports: Array.from({ length: 27 }, (_, i) => record(vex.id as string, { affiliated_org: `Org ${String(i).padStart(2, '0')}` })) });
        const out = await page(vex.id);
        expect([out?.named.length, out?.namedMore]).toEqual([25, 2]);
    });

    it("an org of another org's register is never matched", async () => {
        const foreign = subject({ kind: 'org', handle: 'Nine-Tails', handle_key: 'nine-tails', organization_id: OTHER_ORG });
        install({ ...world(), intel_subjects: [vex, foreign] });
        const out = await page(vex.id);
        expect([out?.rows.length, out?.withheld]).toEqual([0, 0]);
    });
});

// Both sides match the same normalised name (trimmed, any case), and a row the database matched that JavaScript's case
// folding cannot place is attributed as the database matched it, never a refusal.
describe('both sides of Associates match the same name', () => {
    it("an org's Associates count a record whose affiliation kept its padding, as the person's side does", async () => {
        const nine = subject({ kind: 'org', handle: 'Nine-Tails', handle_key: 'nine-tails' });
        const marrow = subject({ handle: 'Marrow_Vex', handle_key: 'marrow_vex' });
        install({
            intel_subjects: [nine, marrow],
            intel_reports: [record(nine.id as string), record(marrow.id as string, { affiliated_org: '  Nine-Tails ' }), record(marrow.id as string, { affiliated_org: 'Nine-Tails.' })],
        });
        const out = await page(nine.id);
        expect(out?.rows.map((r) => [r.subject.handle, r.records])).toEqual([['Marrow_Vex', 1]]);
    });

    it("a person's Associates place an org whose key the database folds otherwise (a dotted capital I), never a refusal", async () => {
        const vex = subject({ handle: 'Marrow_Vex', handle_key: 'marrow_vex' });
        const izmir = subject({ kind: 'org', handle: 'İzmir', handle_key: 'izmir' });
        install({
            intel_subjects: [vex, izmir],
            intel_reports: [record(izmir.id as string), record(vex.id as string, { affiliated_org: 'izmir' })],
        });
        const out = await page(vex.id);
        expect(out?.rows.map((r) => [r.subject.handle, r.records])).toEqual([['İzmir', 1]]);
    });

    it('a "*" in an affiliation is itself: "A*e" names the org "A*e", never one keyed "a%e"', async () => {
        const vex = subject({ handle: 'Marrow_Vex', handle_key: 'marrow_vex' });
        const percent = subject({ kind: 'org', handle: 'a%e', handle_key: 'a%e' });
        const star = subject({ kind: 'org', handle: 'A*e', handle_key: 'a*e' });
        install({
            intel_subjects: [vex, percent, star],
            intel_reports: [record(percent.id as string), record(star.id as string), record(vex.id as string, { affiliated_org: 'A*e' })],
        });
        const out = await page(vex.id);
        expect(out?.rows.map((r) => [r.subject.handle, r.records])).toEqual([['A*e', 1]]);
    });
});

describe('the cursor is its own keyset (review fix: no subject is read to place it)', () => {
    const HIDDEN_ID = '5ab1ec70-0000-4000-8000-00000000abcd';
    const nine = subject({ kind: 'org', handle: 'Nine-Tails', handle_key: 'nine-tails' });
    const alpha = subject({ handle: 'Alpha', handle_key: 'alpha' });
    const mike = subject({ handle: 'Mike', handle_key: 'mike' });
    const zulu = subject({ handle: 'Zulu', handle_key: 'zulu' });
    /** The same visible world; only a subject the reader may not open (one record above them) differs. */
    const world = (hiddenHandle: string | null) => ({
        intel_subjects: [nine, alpha, mike, zulu, ...(hiddenHandle === null ? [] : [subject({ id: HIDDEN_ID, handle: hiddenHandle, handle_key: hiddenHandle.toLowerCase() })])],
        intel_reports: [
            record(nine.id as string),
            record(alpha.id as string, { affiliated_org: 'Nine-Tails' }),
            record(mike.id as string, { affiliated_org: 'Nine-Tails' }),
            record(zulu.id as string, { affiliated_org: 'Nine-Tails' }),
            ...(hiddenHandle === null ? [] : [record(HIDDEN_ID, { classification_level: 4 })]),
        ],
    });

    it('a cursor naming a subject the reader may not open answers the same whatever that subject is', async () => {
        const crafted = encodeAssociatesCursor({ records: 1, key: 'b', id: HIDDEN_ID });
        const answers: unknown[] = [];
        for (const hidden of [null, 'Bravo', 'Yankee']) {
            install(world(hidden));
            const out = await page(nine.id, reader(), crafted);
            answers.push(out?.rows.map((r) => r.subject.handle));
        }
        // Placed by its own key ('b'): after Alpha, whatever exists under that id.
        expect(answers).toEqual([['Mike', 'Zulu'], ['Mike', 'Zulu'], ['Mike', 'Zulu']]);
    });

    it("carries the last row's records, handle key and id, and refuses a cursor without its key", async () => {
        install(world(null));
        const first = await page(nine.id, reader(), null, 2);
        expect(first?.rows.map((r) => r.subject.handle)).toEqual(['Alpha', 'Mike']);
        expect(decodeAssociatesCursor(first?.next)).toEqual({ records: 1, key: 'mike', id: (mike.id as string).toLowerCase() });
        const second = await page(nine.id, reader(), first?.next ?? null, 2);
        expect(second?.rows.map((r) => r.subject.handle)).toEqual(['Zulu']);
        const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
        expect(decodeAssociatesCursor(b64([1, HIDDEN_ID]))).toBe('bad');
        expect(decodeAssociatesCursor(b64([1, '', HIDDEN_ID]))).toBe('bad');
        expect(decodeAssociatesCursor(b64([1, 'x'.repeat(401), HIDDEN_ID]))).toBe('bad');
        expect(decodeAssociatesCursor(b64([1, 'x'.repeat(400), HIDDEN_ID]))).toEqual({ records: 1, key: 'x'.repeat(400), id: HIDDEN_ID });
    });
});

describe("a person's names are told apart by nothing (review fix)", () => {
    const vex = subject({ handle: 'Marrow_Vex', handle_key: 'marrow_vex' });
    // An org subject left with nothing on file (its last filing deleted, or accepted as a person): nobody can open it.
    const ghostOrg = subject({ kind: 'org', handle: 'Ghost Org', handle_key: 'ghost org' });
    // An org subject whose only record is a decision record: on no one's Index, so no one's to withhold.
    const decided = subject({ kind: 'org', handle: 'Decided Org', handle_key: 'decided org' });
    const hidden = subject({ kind: 'org', handle: 'Black Lantern', handle_key: 'black lantern' });
    const world = () => ({
        intel_subjects: [vex, ghostOrg, decided, hidden],
        intel_reports: [
            record(vex.id as string, { affiliated_org: 'Ghost Org' }),
            record(vex.id as string, { affiliated_org: 'Decided Org' }),
            record(vex.id as string, { affiliated_org: 'Black Lantern' }),
            record(decided.id as string, { record_kind: 'decision' }),
            record(hidden.id as string, { classification_level: 4 }),
        ],
    });

    it('an org with nothing on file, one decided and one above the reader read alike, with no count; intel:manage opens the one it clears', async () => {
        install(world());
        const manage = intelReaderOf({ id: 5, permissions: ['intel:manage'], clearanceLevel: { level: 1 } });
        const all = await page(vex.id, manage);
        expect([all?.rows.map((r) => r.subject.handle), all?.withheld]).toEqual([['Black Lantern'], 0]);
        const out = await page(vex.id);
        expect([out?.rows.length, out?.withheld]).toEqual([0, 0]);
        // The three names stay the record's words, told apart by nothing.
        expect(out?.named).toEqual(['Black Lantern', 'Decided Org', 'Ghost Org'].map((handle) => ({ handle, records: 1 })));
    });
});

describe('a blocked source and a record above the reader move nothing', () => {
    const PARTNER = '00000000-0000-4000-8000-00000000cccc';
    const blockedTier = { id: '0000bbbb-0000-4000-8000-000000000001', organization_id: ORG, partner_organization_id: PARTNER, feed_id: null, tier: 'blocked' };
    const theirs = (subjectId: unknown, over: Row = {}) => record(subjectId as string, { origin: 'ext', created_by_id: null, source_organization_id: PARTNER, ...over });
    const redHand = subject({ kind: 'org', handle: 'Red Hand', handle_key: 'red hand' });
    const vex = subject({ handle: 'Vex', handle_key: 'vex' });
    const ghostWing = subject({ kind: 'org', handle: 'Ghost Wing', handle_key: 'ghost wing' });
    const counts = (out: Awaited<ReturnType<typeof page>>) => [out?.rows.map((r) => r.subject.handle), out?.total, out?.withheld];

    it("an org's file: a person named only by a blocked partner's record is no row", async () => {
        install({
            intel_subjects: [redHand, vex],
            intel_reports: [record(redHand.id as string), record(vex.id as string), theirs(vex.id, { affiliated_org: 'Red Hand' })],
            intel_source_tiers: [blockedTier],
        });
        expect(counts(await page(redHand.id))).toEqual([[], 0, 0]);
        // The same record from a partner not blocked is a row: the block, and nothing else, hides it.
        install({
            intel_subjects: [redHand, vex],
            intel_reports: [record(redHand.id as string), record(vex.id as string), theirs(vex.id, { affiliated_org: 'Red Hand' })],
        });
        expect(counts(await page(redHand.id))).toEqual([['Vex'], 1, 0]);
    });

    it("a person's file: an org named only by a blocked partner's record is no row", async () => {
        install({
            intel_subjects: [redHand, vex],
            intel_reports: [record(redHand.id as string), record(vex.id as string), theirs(vex.id, { affiliated_org: 'Red Hand' })],
            intel_source_tiers: [blockedTier],
        });
        expect(counts(await page(vex.id))).toEqual([[], 0, 0]);
        install({
            intel_subjects: [redHand, vex],
            intel_reports: [record(redHand.id as string), record(vex.id as string), theirs(vex.id, { affiliated_org: 'Red Hand' })],
        });
        expect(counts(await page(vex.id))).toEqual([['Red Hand'], 1, 0]);
    });

    it("withheld never counts an org whose only records are a blocked source's (hidden to everyone)", async () => {
        install({
            intel_subjects: [vex, ghostWing],
            intel_reports: [record(vex.id as string, { affiliated_org: 'Ghost Wing' }), theirs(ghostWing.id)],
            intel_source_tiers: [blockedTier],
        });
        expect(counts(await page(vex.id))).toEqual([[], 0, 0]);
    });

    it("a person's file: an org named only on a record above the reader is no row and not withheld (the reader's legs)", async () => {
        install({
            intel_subjects: [redHand, vex],
            intel_reports: [record(redHand.id as string), record(vex.id as string), record(vex.id as string, { affiliated_org: 'Red Hand', classification_level: 4 })],
        });
        expect(counts(await page(vex.id))).toEqual([[], 0, 0]);
        expect(JSON.stringify(await page(vex.id))).not.toMatch(/Red Hand/);
        // A reader cleared for that record sees it.
        expect(counts(await page(vex.id, reader(4)))).toEqual([['Red Hand'], 1, 0]);
    });
});

// Records the reader does not clear (a level above them, a caveat they do not hold) move nothing on either file: every
// page, its cursor, the total and the withheld count are the same with and without them.
describe('records above the reader or under a caveat they do not hold: every page the same as without them', () => {
    const nine = subject({ kind: 'org', handle: 'Nine-Tails', handle_key: 'nine-tails' });
    const red = subject({ kind: 'org', handle: 'Red Hand', handle_key: 'red hand' });
    const marrow = subject({ handle: 'Marrow_Vex', handle_key: 'marrow_vex' });
    const ghost = subject({ handle: 'GhostlineRuiz', handle_key: 'ghostlineruiz' });
    const sealed = subject({ handle: 'Sealed_One', handle_key: 'sealed_one' });
    const caveated = record(sealed.id as string, { affiliated_org: 'Nine-Tails' });
    const world = (withheld: boolean): Record<string, Row[]> => ({
        intel_subjects: [nine, red, marrow, ghost, sealed],
        intel_reports: [
            record(nine.id as string), record(red.id as string), record(sealed.id as string),
            record(marrow.id as string, { affiliated_org: 'Nine-Tails' }),
            record(marrow.id as string, { affiliated_org: 'Nine-Tails' }),
            record(ghost.id as string, { affiliated_org: 'Nine-Tails' }),
            record(ghost.id as string, { affiliated_org: 'Red Hand' }),
            ...(withheld ? [
                // Above the reader: a third Marrow record, a new associate, and a second org on Ghostline's file.
                record(marrow.id as string, { affiliated_org: 'Nine-Tails', classification_level: 4 }),
                record(sealed.id as string, { affiliated_org: 'Nine-Tails', classification_level: 4 }),
                record(ghost.id as string, { affiliated_org: 'Red Hand', classification_level: 4 }),
                // Under a caveat the reader does not hold.
                caveated,
            ] : []),
        ],
        intel_report_limiting_markers: withheld ? [{ report_id: caveated.id, marker_id: 9 }] : [],
        security_limiting_markers: [{ id: 9, organization_id: ORG, name: 'NOFORN', code: 'NF' }],
    });
    const walk = async (withheld: boolean, id: unknown) => {
        install(world(withheld));
        const pages: unknown[] = [];
        let after: string | null = null;
        for (let i = 0; i < 5; i++) {
            const out = await page(id, reader(1), after, 1);
            pages.push(out);
            after = out?.next ?? null;
            if (after === null) break;
        }
        return JSON.stringify(pages);
    };
    it("an org's file: Known members, page by page", async () => {
        const without = await walk(false, nine.id);
        expect(without).toMatch(/Marrow_Vex[\s\S]*GhostlineRuiz/);
        expect(await walk(true, nine.id)).toBe(without);
    });
    it("a person's file: Affiliations, page by page", async () => {
        const without = await walk(false, ghost.id);
        expect(without).toMatch(/Nine-Tails|Red Hand/);
        expect(await walk(true, ghost.id)).toBe(without);
    });
});

describe("the file's ONE 404", () => {
    it('a subject the reader can see nothing about, one of another org, and none at all answer null', async () => {
        const above = subject({ kind: 'org', handle: 'Above' });
        const foreign = subject({ kind: 'org', handle: 'Theirs', organization_id: OTHER_ORG });
        install({ intel_subjects: [above, foreign], intel_reports: [record(above.id as string, { classification_level: 4 }), record(foreign.id as string, { organization_id: OTHER_ORG })] });
        expect(await page(above.id)).toBeNull();
        expect(await page(foreign.id)).toBeNull();
        expect(await page('5ab1ec70-0000-4000-8000-00000000ffff')).toBeNull();
    });
});

describe('the moved Alliances readers', () => {
    it('clearedAffiliationsOf pages past one read (it refused at 1,000 records)', async () => {
        const vex = subject({ handle: 'Busy', handle_key: 'busy' });
        const records = Array.from({ length: 1001 }, (_, i) => record(vex.id as string, { affiliated_org: i === 1000 ? 'Last Org' : 'Nine-Tails' }));
        install({ intel_subjects: [vex], intel_reports: records });
        const names = await clearedAffiliationsOf(ORG, reader(), vex.id as string);
        expect(names.sort()).toEqual(['Last Org', 'Nine-Tails']);
    });

    it('the old path still answers both by name', () => {
        expect(sight.flyingForSubjects).toBeTypeOf('function');
    });

    it('asks about orgs with long names in reads no address is too short for, and places each', async () => {
        const orgs = Array.from({ length: 25 }, (_, i) => ({ orgId: `o${i}`, name: `${'\u00E9'.repeat(76)} ${i}`, code: '' }));
        const people = [0, 12, 24].map((i) => ({ i, who: subject({ handle: `P${i}`, handle_key: `p${i}` }) }));
        install({ intel_subjects: people.map((p) => p.who), intel_reports: people.map((p) => record(p.who.id as string, { affiliated_org: orgs[p.i].name })) });
        const ors: string[] = [];
        const fake = h.fake as NonNullable<typeof h.fake>;
        h.fake = { ...fake, from: (t: string) => {
            const b = fake.from(t) as { or: (tree: string) => unknown };
            const or = b.or.bind(b);
            b.or = (tree) => { ors.push(tree); return or(tree); };
            return b;
        } };
        const found = await sight.flyingForSubjects(ORG, reader(), await readBlockedSources(ORG), orgs);
        expect(found).toEqual(new Map(people.map((p) => [`o${p.i}`, [p.who.id]])));
        expect(ors.length).toBeGreaterThan(1);
        expect(Math.max(...ors.map((o) => encodeURIComponent(o).length))).toBeLessThan(8_000);
        expect(sight.clearedAffiliationsOf).toBe(clearedAffiliationsOf);
    });
});
