// =============================================================================
// A subject's Associates (v15's Known Members and Affiliations come back as the file's Associates tab). Two subjects are
// associated when our ACCEPTED records the reader clears put a person in an org: the record is on the person and its
// `affiliated_org` names the org (matched, case- insensitively, to the org subject's handle_key; the database matches,
// no code computes a key). Decision records never count, a blocked source's records are hidden, and every read pages to
// its end.
//   - an org's file lists the PERSON subjects those records put in it;
//   - a person's file lists the ORG subjects their own records name. Every other name on those records (no org subject on
//     file, or one the reader may not open) is `named`, the word the records already show this reader: the two read alike,
//     so the answer never says which of them holds a file, and a person's answers no `withheld` count (beside the names it
//     would say how many of them do).
// A row is only a subject the reader may open (the Index's listing rule, readListedSubjects); one they may not open is counted in
// an org's `withheld`, never named, and only when it holds something the reader does not clear: a subject with nothing on file
// (its last record deleted or moved) is neither a row nor withheld, to anyone. Associates found only through records the reader
// does not clear are not counted here: those records are already counted on the file, as records above the reader, and nothing
// more. The cursor carries its own keyset (records, the handle lower-cased, the id), so a page never reads a subject for its
// position: a cursor naming one the reader may not open moves nothing.
//
// flyingForSubjects and clearedAffiliationsOf were Alliances' (lib/db/alliances/reads/intelSight.ts re-exports them):
// the partner board's advisory count and the request's caution read through the same two rules.
// =============================================================================

import { chunkedByFilter, escapeRegexLiteral, quoteFilterValue } from '../../../pgrest.js';
import type { IntelReader } from '../../../intelReader.js';
import { shownWordOf } from '../../../intelAssessment.js';
import {
    decodeAssociatesCursor, encodeAssociatesCursor, INTEL_NAMED_ORGS_MAX, type IntelAssociate, type IntelAssociatesCursor, type IntelNamedOrg,
} from '../../../intelReads.js';
import {
    clearedLegs, legSelect, narrowToLeg, oneOf, readBlockedSources, recordsBlockedTree, RECORDS, requireOrg, rowsOf, selectFrom,
    type BlockedSources,
} from './common.js';
import { readListedSubjects, readSubjectSight, STANDING_COLS, toStoredStanding, type StandingRaw } from './subject.js';

/** An org as a lookup matches it: an id of the caller's and the words its subject may be filed under. */
export interface NamedOrg {
    orgId: string;
    name: string;
    code: string;
    /** Other names it had here (an ally on a self-hosted server names itself): withholding asks by each, nothing else does. */
    alsoNamed?: readonly string[];
}

/** Orgs or words one lookup asks about at once (one `.or()` tree), if its address holds them. */
const LOOKUP_CHUNK = 25;
/** Subject ids one read asks about at once (one `in` list). */
const ID_CHUNK = 100;
/** Rows one page of a lookup holds (PostgREST's ceiling); the read pages to an empty page. */
const PAGE = 1000;
/** A lookup that has not ended by then refuses rather than cut. */
const PAGES_MAX = 20;

/** A name without the one leading "@" a filer pasted: a subject or a record kept from before the strip may still carry it. */
const bare = (name: string): string => name.trim().replace(/^@/, '').trim();

/** Attribution only: which words a row the DATABASE matched belongs to. Never used to find a row. */
const same = (a: string, b: string): boolean => bare(a).toLowerCase() === bare(b).toLowerCase();

/**
 * An affiliation as the person side reads it (trimmed, any case): the database matches `affiliated_org` to the word with any
 * padding or a leading "@" around it (an older or imported row kept its spaces), so both sides of Associates agree.
 */
const affiliationIs = (word: string): string => `affiliated_org.imatch.${quoteFilterValue(`^\\s*@?${escapeRegexLiteral(bare(word))}\\s*$`)}`;

/**
 * An org subject keyed with this name (handle_key is lower(btrim(handle))): an anchored case-blind regex over the escaped
 * name, never ILIKE, since PostgREST turns every `*` of a LIKE pattern into `%` (a name "A*e" would match a key "a%e").
 */
const handleKeyIs = (name: string): string => `handle_key.imatch.${quoteFilterValue(`^@?${escapeRegexLiteral(bare(name))}$`)}`;

/**
 * Which of these ids the database matches for each word, by its own rule (`match` builds the filter): for rows it matched
 * that JavaScript's case folding cannot place (Postgres' lower() and toLowerCase() disagree, a dotted capital I), so a
 * row is attributed as the database matched it, never dropped and never a refusal.
 */
async function placedByDatabase(table: 'intel_reports' | 'intel_subjects', org: string, ids: readonly string[], words: readonly string[], match: (w: string) => string): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (ids.length === 0) return out;
    for (const w of words) {
        const rows = rowsOf<{ id: string }>(await selectFrom(table, 'id').eq('organization_id', org).in('id', [...ids]).or(match(w))
            .order('id', { ascending: true }).limit(ids.length), 'the names on file');
        for (const r of rows) out.set(r.id, [...(out.get(r.id) ?? []), w]);
    }
    return out;
}

const wordsOf = (o: NamedOrg): string[] => {
    const out: string[] = [];
    for (const w of [o.name, o.code]) {
        const t = (w ?? '').trim();
        if (t !== '' && !out.some((x) => same(x, t))) out.push(t);
    }
    return out;
};

const chunked = <T,>(xs: readonly T[], n: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
    return out;
};

/**
 * Per org, the person-or-org subjects our ACCEPTED records (the reader clears) name as flying for it, each with how many
 * such records. Each leg pages by id to its end; the legs are disjoint, so a record is counted once. Strict.
 */
async function flyingForRecords(org: string, reader: IntelReader, blocked: BlockedSources, orgs: readonly NamedOrg[]): Promise<Map<string, Map<string, number>>> {
    const out = new Map<string, Map<string, number>>();
    const blockedTree = recordsBlockedTree(blocked);
    for (const chunk of chunkedByFilter(orgs, (o) => wordsOf(o).map(affiliationIs), LOOKUP_CHUNK)) {
        const words = chunk.flatMap((o) => wordsOf(o).map((w) => ({ orgId: o.orgId, w })));
        if (words.length === 0) continue;
        const named = `or(${words.map(({ w }) => affiliationIs(w)).join(',')})`;
        const trees = blockedTree ? [blockedTree, named] : [named];
        await Promise.all(clearedLegs(reader).map(async (leg) => {
            let cursor: string | null = null;
            for (let page = 0; ; page++) {
                if (page >= PAGES_MAX) throw new Error('flyingForSubjects: the lookup did not end');
                let q = selectFrom('intel_reports', legSelect('id, subject_id, affiliated_org', leg, RECORDS))
                    .eq('organization_id', org).eq('review_state', 'accepted').neq('record_kind', 'decision');
                if (cursor !== null) q = q.gt('id', cursor);
                const rows = rowsOf<{ id: string; subject_id: string | null; affiliated_org: string | null }>(
                    await narrowToLeg(q, leg, RECORDS, reader, trees).order('id', { ascending: true }).limit(PAGE),
                    'the records naming the orgs');
                const unplaced = rows.filter((r) => r.subject_id && r.affiliated_org && !words.some(({ w }) => same(r.affiliated_org as string, w)));
                const byDb = await placedByDatabase('intel_reports', org, unplaced.map((r) => r.id), [...new Set(words.map(({ w }) => w))], affiliationIs);
                for (const r of rows) {
                    if (!r.subject_id || !r.affiliated_org) continue;
                    const placed = byDb.get(r.id);
                    const owners = new Set(words.filter(({ w }) => (placed ? placed.includes(w) : same(r.affiliated_org as string, w))).map(({ orgId }) => orgId));
                    for (const orgId of owners) {
                        const per = out.get(orgId) ?? new Map<string, number>();
                        per.set(r.subject_id, (per.get(r.subject_id) ?? 0) + 1);
                        out.set(orgId, per);
                    }
                }
                if (rows.length < PAGE) break;
                cursor = rows[rows.length - 1].id;
            }
        }));
    }
    return out;
}

/**
 * The person subjects our ACCEPTED records (the reader clears) name as flying for each org (`affiliated_org` matched to
 * its name or code), per org. Decision records never. Strict; a lookup that does not end refuses.
 */
export async function flyingForSubjects(organizationId: string, reader: IntelReader, blocked: BlockedSources, orgs: readonly NamedOrg[]): Promise<Map<string, string[]>> {
    const org = requireOrg(organizationId, 'flyingForSubjects');
    const found = await flyingForRecords(org, reader, blocked, orgs);
    return new Map([...found].map(([k, v]) => [k, [...v.keys()]]));
}

/**
 * The affiliations (`affiliated_org`) on one subject's ACCEPTED records the reader clears, by the name lower-cased, each
 * with the spelling first read and how many records name it. Each leg pages by id to its end. Strict.
 */
async function affiliationsOf(org: string, reader: IntelReader, blocked: BlockedSources, subjectId: string): Promise<Map<string, { name: string; records: number; spellings: Set<string> }>> {
    const blockedTree = recordsBlockedTree(blocked);
    const out = new Map<string, { name: string; records: number; spellings: Set<string> }>();
    await Promise.all(clearedLegs(reader).map(async (leg) => {
        let cursor: string | null = null;
        for (let page = 0; ; page++) {
            if (page >= PAGES_MAX) throw new Error('clearedAffiliationsOf: the lookup did not end');
            let q = selectFrom('intel_reports', legSelect('id, affiliated_org', leg, RECORDS))
                .eq('organization_id', org).eq('subject_id', subjectId).eq('review_state', 'accepted').neq('record_kind', 'decision')
                .not('affiliated_org', 'is', null);
            if (cursor !== null) q = q.gt('id', cursor);
            const rows = rowsOf<{ id: string; affiliated_org: string | null }>(
                await narrowToLeg(q, leg, RECORDS, reader, blockedTree ? [blockedTree] : []).order('id', { ascending: true }).limit(PAGE),
                'the subject\'s affiliations');
            for (const r of rows) {
                const name = (r.affiliated_org ?? '').trim();
                if (name === '') continue;
                const key = name.toLowerCase();
                const had = out.get(key) ?? { name, records: 0, spellings: new Set<string>() };
                had.records += 1;
                had.spellings.add(name);
                out.set(key, had);
            }
            if (rows.length < PAGE) break;
            cursor = rows[rows.length - 1].id;
        }
    }));
    return out;
}

/** The affiliations (`affiliated_org`) on one subject's ACCEPTED records the reader clears, each spelling once. Strict; paged to its end. */
export async function clearedAffiliationsOf(organizationId: string, reader: IntelReader, subjectId: string): Promise<string[]> {
    const org = requireOrg(organizationId, 'clearedAffiliationsOf');
    const found = await affiliationsOf(org, reader, await readBlockedSources(org), subjectId);
    return [...found.values()].flatMap((a) => [...a.spellings]);
}

interface SubjectLite { id: string; kind: string; handle: string }

/** On file for anyone: the listing rule with every leg open (what intel:manage would list), blocked sources still out. */
const ON_FILE: IntelReader = Object.freeze({ id: null, level: 0, held: [], bypass: true, board: false });

/** These subjects' rows (id, kind, handle), the org's only, chunked. Strict. */
async function readSubjectRows(org: string, ids: readonly string[]): Promise<SubjectLite[]> {
    const out: SubjectLite[] = [];
    for (const chunk of chunked([...new Set(ids)], ID_CHUNK)) {
        out.push(...rowsOf<SubjectLite>(await selectFrom('intel_subjects', 'id, kind, handle')
            .eq('organization_id', org).in('id', chunk).order('id', { ascending: true }).limit(chunk.length), 'the associates'));
    }
    return out;
}

/** The ORG subjects whose handle_key matches each of these names (the database matches; each row attributed back). */
async function orgSubjectsNamed(org: string, names: readonly string[]): Promise<Map<string, SubjectLite[]>> {
    const out = new Map<string, SubjectLite[]>();
    for (const chunk of chunkedByFilter(names, (n) => [handleKeyIs(n)], LOOKUP_CHUNK)) {
        const tree = chunk.map(handleKeyIs).join(',');
        let cursor: string | null = null;
        for (let page = 0; ; page++) {
            if (page >= PAGES_MAX) throw new Error('readSubjectAssociates: the lookup did not end');
            let q = selectFrom('intel_subjects', 'id, kind, handle').eq('organization_id', org).eq('kind', 'org').or(tree);
            if (cursor !== null) q = q.gt('id', cursor);
            const rows = rowsOf<SubjectLite>(await q.order('id', { ascending: true }).limit(PAGE), 'the orgs on file');
            const unplaced = rows.filter((r) => !chunk.some((n) => same(r.handle, n)));
            const byDb = await placedByDatabase('intel_subjects', org, unplaced.map((r) => r.id), chunk, handleKeyIs);
            for (const r of rows) {
                const owners = byDb.get(r.id) ?? chunk.filter((n) => same(r.handle, n));
                for (const n of owners) {
                    const key = n.trim().toLowerCase();
                    const list = out.get(key) ?? [];
                    if (!list.some((x) => x.id === r.id)) list.push(r);
                    out.set(key, list);
                }
            }
            if (rows.length < PAGE) break;
            cursor = rows[rows.length - 1].id;
        }
    }
    return out;
}

export interface IntelAssociatesPage {
    rows: IntelAssociate[];
    /** The keyset after the last row, or null when no further associate follows. */
    next: string | null;
    /** Every associate this reader may open (exact: the whole set is read, strict). */
    total: number;
    /** An org's: associates the same records name that the reader may not open, a count, never a name. A person's: always 0. */
    withheld: number;
    /** A person's: the orgs the same records name that are not rows, most records first; `namedMore` counts any past the cap. */
    named: IntelNamedOrg[];
    namedMore: number;
}

const keyOf = (handle: string): string => handle.trim().toLowerCase();
const order = (a: { records: number; key: string; id: string }, b: { records: number; key: string; id: string }): number =>
    b.records - a.records || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * `intel_subject_associates?id=`: one page of a subject's Associates for this reader at `now`, or null (the file's ONE 404:
 * missing, another org's, or nothing on it the reader can see). Strict: a failed read throws (the subset's 500).
 */
export async function readSubjectAssociates(
    organizationId: string, reader: IntelReader, subjectId: string,
    q: { after: string | null; limit: number; now: string },
): Promise<IntelAssociatesPage | null> {
    const org = requireOrg(organizationId, 'readSubjectAssociates');
    const after = decodeAssociatesCursor(q.after);
    if (after === 'bad') throw new Error('readSubjectAssociates: not a cursor of ours');
    const subject = oneOf<SubjectLite>(await selectFrom('intel_subjects', 'id, kind, handle').eq('organization_id', org).eq('id', subjectId).maybeSingle(), 'the subject');
    if (!subject) return null;
    const blocked = await readBlockedSources(org);
    if ((await readSubjectSight(org, reader, blocked, subject.id)).listing === 0) return null;

    // Every associate the reader's cleared records name, with how many records link the two.
    const found = new Map<string, { ref: SubjectLite; records: number }>();
    // A person's: each org named, with the org subjects it matched (named below when the reader may open none of them).
    const names: Array<IntelNamedOrg & { orgs: string[] }> = [];
    if (subject.kind === 'org') {
        const per = (await flyingForRecords(org, reader, blocked, [{ orgId: subject.id, name: subject.handle, code: '' }])).get(subject.id) ?? new Map<string, number>();
        const rows = await readSubjectRows(org, [...per.keys()].filter((id) => id !== subject.id));
        for (const r of rows) if (r.kind === 'person') found.set(r.id, { ref: r, records: per.get(r.id) ?? 0 });
    } else {
        const named = await affiliationsOf(org, reader, blocked, subject.id);
        const orgs = named.size === 0 ? new Map<string, SubjectLite[]>() : await orgSubjectsNamed(org, [...named.values()].map((n) => n.name));
        for (const [key, a] of named) {
            names.push({ handle: a.name, records: a.records, orgs: (orgs.get(key) ?? []).map((r) => r.id) });
            for (const r of orgs.get(key) ?? []) {
                if (r.id === subject.id) continue;
                const had = found.get(r.id);
                found.set(r.id, { ref: r, records: (had?.records ?? 0) + a.records });
            }
        }
    }

    const listed = await readListedSubjects(org, reader, blocked, [...found.keys()]);
    const shown = [...found.values()].filter((f) => listed.has(f.ref.id))
        .map((f) => ({ ref: f.ref, records: f.records, key: keyOf(f.ref.handle), id: f.ref.id }))
        .sort(order);
    // Withheld: a found subject the reader may not open that holds something (a record that is not a decision record, or an
    // advisory, a blocked source's never) they do not clear. One with nothing on file is no one's to open: not counted.
    const unlisted = [...found.keys()].filter((id) => !listed.has(id));
    const unopened = names.filter((n) => !n.orgs.some((id) => listed.has(id)))
        .sort((a, b) => b.records - a.records || (keyOf(a.handle) < keyOf(b.handle) ? -1 : 1));
    const withheld = subject.kind !== 'org' || unlisted.length === 0 ? 0 : (await readListedSubjects(org, ON_FILE, blocked, unlisted)).size;

    let from = 0;
    if (after) {
        // The cursor's own keyset: no subject is read to place it.
        from = shown.findIndex((s) => order(s, after) > 0);
        if (from < 0) from = shown.length;
    }
    const page = shown.slice(from, from + q.limit);
    const more = from + q.limit < shown.length;
    const last = page[page.length - 1];

    const ids = page.map((p) => p.id);
    const standings = ids.length === 0 ? [] : rowsOf<StandingRaw>(await selectFrom('intel_standings', STANDING_COLS)
        .eq('organization_id', org).in('subject_id', ids).order('subject_id', { ascending: true }).limit(ids.length), 'their assessments');
    const stored = new Map(standings.map((r) => [r.subject_id, toStoredStanding(r)]));
    const cursor: IntelAssociatesCursor | null = more && last ? { records: last.records, key: last.key, id: last.id } : null;
    return {
        rows: page.map((p): IntelAssociate => ({
            subject: { id: p.id.toLowerCase(), kind: p.ref.kind === 'org' ? 'org' : 'person', handle: p.ref.handle },
            word: shownWordOf(stored.get(p.id) ?? null, reader, q.now),
            records: p.records,
        })),
        next: cursor ? encodeAssociatesCursor(cursor) : null,
        total: shown.length,
        withheld,
        named: unopened.slice(0, INTEL_NAMED_ORGS_MAX).map((n) => ({ handle: n.handle, records: n.records })),
        namedMore: Math.max(0, unopened.length - INTEL_NAMED_ORGS_MAX),
    };
}
