// =============================================================================
// What Intelligence says about a partner, for one reader
// =============================================================================
// A partner's Intelligence subject is an ORG subject whose handle the database matches, case-insensitively, to the
// partner's name or its short code (an anchored regex over the escaped word, as the Associates match a name: PostgREST turns
// every `*` of a LIKE pattern into `%`; no code computes a subject's key). Everything after that is Intelligence's OWN reader, never a second clearance
// rule:
//   - withheld: a subject the reader may not open (lib/db/intel/reads/subject.ts readListedSubjects, the Index's listing
//     rule) that holds something above them (readSubjectSight's `above`). A partner with any such subject is withheld: a
//     hatched row on the board, dropped from the strip, the ONE 404 on its records.
//   - open advisories: on the partner's subjects and on the people our ACCEPTED records name as flying for them
//     (`affiliated_org` matched as above), counted at the reader's clearance (countClearedAdvisories, the legs).
//   - a partner's records from a trusted feed (`ext`, accepted), counted at the reader's clearance (countClearedRecords).
// Strict: a failed read throws, never a confident 0. Org-scoped: every read is the reader's org's.

import { caselessText, chunkedByFilter, escapeRegexLiteral, quoteFilterValue } from '../../../pgrest.js';
import type { IntelReader } from '../../../intelReader.js';
import { readBlockedSources, rowsOf, selectFrom, type BlockedSources } from '../../intel/reads/common.js';
import { readListedSubjects, readSubjectSight } from '../../intel/reads/subject.js';
import { atPace, type ReadPace } from '../../readPace.js';
import { type NamedOrg } from '../../intel/reads/associates.js';

// The two record readers moved to Intelligence; kept here by name.
export { flyingForSubjects, clearedAffiliationsOf, type NamedOrg } from '../../intel/reads/associates.js';

/** Words one lookup asks about at once (one `.or()` tree), if its address holds them. */
const LOOKUP_CHUNK = 50;
/** Rows one page of a lookup holds (PostgREST's ceiling); the read pages to an empty page. */
const PAGE = 1000;
/** A lookup that has not ended by then refuses rather than cut. */
const PAGES_MAX = 20;

/** A name without the one leading "@" a filer pasted. */
const bare = (name: string): string => name.trim().replace(/^@/, '').trim();
/** Attribution only: which words a row the DATABASE matched belongs to. Never used to find a row. */
const same = (a: string, b: string): boolean => caselessText(bare(a)) === caselessText(bare(b));
const handleIs = (word: string): string => `handle.imatch.${quoteFilterValue(`^\\s*@?${escapeRegexLiteral(word)}\\s*$`)}`;

const wordsOf = (o: NamedOrg): string[] =>
    [...new Map([o.name, o.code, ...(o.alsoNamed ?? [])].map((w) => bare(w ?? '')).filter((w) => w !== '').map((w) => [w.toLowerCase(), w])).values()];

function requireOrg(organizationId: string | undefined, fn: string): string {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    return organizationId;
}

/**
 * The org subjects filed under each org's name or code (kind org). A self-hosted ally chooses its own names: a row that cannot be placed is
 * every org's of that lookup, so it withholds more, and never fails the read.
 */
export async function partnerSubjects(organizationId: string, orgs: readonly NamedOrg[]): Promise<Map<string, string[]>> {
    const org = requireOrg(organizationId, 'partnerSubjects');
    const out = new Map<string, string[]>();
    const asked = orgs.flatMap((o) => wordsOf(o).map((w) => ({ orgId: o.orgId, w })));
    for (const words of chunkedByFilter(asked, ({ w }) => [handleIs(w)], LOOKUP_CHUNK)) {
        const tree = [...new Set(words.map(({ w }) => handleIs(w)))].join(',');
        let cursor: string | null = null;
        for (let page = 0; ; page++) {
            if (page >= PAGES_MAX) throw new Error('partnerSubjects: the lookup did not end');
            let q = selectFrom('intel_subjects', 'id, handle').eq('organization_id', org).eq('kind', 'org').or(tree);
            if (cursor !== null) q = q.gt('id', cursor);
            const rows = rowsOf<{ id: string; handle: string }>(await q.order('id', { ascending: true }).limit(PAGE), 'the partners\' subjects');
            for (const r of rows) {
                const placed = words.filter(({ w }) => same(r.handle, w));
                for (const o of new Set((placed.length > 0 ? placed : words).map(({ orgId }) => orgId))) {
                    const list = out.get(o) ?? [];
                    if (!list.includes(r.id)) list.push(r.id);
                    out.set(o, list);
                }
            }
            if (rows.length < PAGE) break;
            cursor = rows[rows.length - 1].id;
        }
    }
    return out;
}

export interface PartnerSight {
    /** Each org's subjects (absent: none on file). */
    subjectsOf: Map<string, string[]>;
    /** The orgs whose subject is above the reader's clearance. */
    withheld: Set<string>;
    blocked: BlockedSources;
}

/**
 * Which of these orgs are withheld from this reader: one of its subjects the reader may not open (the Index's listing
 * rule) holds something above them. Intelligence's readers decide both halves. Strict. `pace`: the screens read at once
 * (one statement per unlisted subject, the listing's legs together); a search passes SEQUENCED and holds one statement at
 * a time, the same sight either way (tests/partnerSightPace.test.ts).
 */
export async function readPartnerSight(organizationId: string, reader: IntelReader, orgs: readonly NamedOrg[], pace?: ReadPace): Promise<PartnerSight> {
    const org = requireOrg(organizationId, 'readPartnerSight');
    const [subjectsOf, blocked] = await atPace<unknown>(pace, [() => partnerSubjects(org, orgs), () => readBlockedSources(org)]) as [Map<string, string[]>, BlockedSources];
    return { subjectsOf, withheld: await withheldFor(org, reader, subjectsOf, blocked, pace), blocked };
}

/** The orgs withheld from one reader, given their subjects: readPartnerSight's rule, Intelligence's readers. Strict. */
async function withheldFor(org: string, reader: IntelReader, subjectsOf: ReadonlyMap<string, string[]>, blocked: BlockedSources, pace?: ReadPace): Promise<Set<string>> {
    const ids = [...new Set([...subjectsOf.values()].flat())];
    const withheld = new Set<string>();
    if (ids.length === 0) return withheld;
    const listed = await readListedSubjects(org, reader, blocked, ids, pace);
    const unlisted = ids.filter((id) => !listed.has(id));
    const above = new Set<string>();
    await atPace(pace, unlisted.map((id) => async () => {
        if ((await readSubjectSight(org, reader, blocked, id, pace)).above > 0) above.add(id);
    }));
    for (const [orgId, subjects] of subjectsOf) if (subjects.some((s) => above.has(s))) withheld.add(orgId);
    return withheld;
}

/**
 * readPartnerSight for many readers at once (who a message is owed to): the orgs' subjects and the blocked sources read
 * once, then each reader by the same rule, in order. Null when no org has a subject on file: `readers` is then never
 * called, as nothing of theirs can be above anyone. Strict.
 */
export async function readPartnerSightEach(
    organizationId: string, orgs: readonly NamedOrg[], readers: () => Promise<readonly IntelReader[]>,
): Promise<Set<string>[] | null> {
    const org = requireOrg(organizationId, 'readPartnerSightEach');
    const [subjectsOf, blocked] = await Promise.all([partnerSubjects(org, orgs), readBlockedSources(org)]);
    if (subjectsOf.size === 0) return null;
    const out: Set<string>[] = [];
    for (const reader of await readers()) out.push(await withheldFor(org, reader, subjectsOf, blocked));
    return out;
}
