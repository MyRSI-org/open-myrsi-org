// The subject file's AI read, written. `intel:generate_summary {subjectId}` on intel:manage (the map; Client-denied by
// the Client ROLE ID with the rest of `intel:`; behind the module switch; rate-limited per org).
//
// THE FEED is the requester at their OWN clearance and caveats: the records' gated leg in SQL (lib/db/intel/reads), never the
// intel:manage bypass and never the own-filing leg, so no record above their level or under a caveat they do not hold is
// sent, whatever else they may open. Only our own records, waiting or accepted, never a decision record, never a blocked
// source's, the newest AI_READ_RECORDS. THE BASIS is what the fed records hold: the highest level among them and every caveat
// on any of them, stored on the read (`used_max_level`, `used_markers`); the subject file shows a read only to a reader who
// clears both (readAiRead), and to anyone else nothing, not even that one exists. A record that changes level or caveats, or
// is deleted, drops its subject's reads before and after its own write (intelCommon dropAiReads); a change that lands while
// the AI is answering is caught by the check after the store. The read is stored SEALED (a basis no reader clears) in a row
// of this call's own (a fresh id, never an upsert that keeps another press's row) and opened to its basis only once that
// check holds, so a check or a drop that fails leaves it hidden, never shown under a basis its records outgrew, and no call
// opens another call's summary. THE CALL is the org's own AI (lib/ai.ts generateOrgText: its settings, its key, the timeout);
// every way it gives no text is a refusal in words and nothing is stored (an error is never kept as a summary).
//
// Outside the lib/db.ts barrel, as every Intelligence writer is.
import { supabase } from './common.js';
import { AiCallFailure, generateOrgText } from '../ai.js';
import { clearsDraws, intelReaderOf, levelOf, type IntelReader, type IntelReaderSource } from '../intelReader.js';
import { isIntelUuid, type IntelRecordRow, type IntelSubjectRef } from '../intelReads.js';
import { intelGone, intelRefusal, log } from './intelCommon.js';
import { IntelReadError, markerIdsOf, readBlockedSources, selectFrom } from './intel/reads/common.js';
import { OWN_ORIGINS, hydrateRecords, readClearedRecordRows } from './intel/reads/records.js';
import { AI_READ_SEALED_LEVEL, readOpenableSubjectRefs } from './intel/reads/subject.js';

/** The newest records one read is written from. */
export const AI_READ_RECORDS = 40;
/** One record's text as the AI is given it, at most (the prompt's bound, never what the file shows). */
export const AI_READ_LINE_MAX = 1200;
/** The stored read's bound (024's CHECK). */
export const AI_READ_SUMMARY_MAX = 20000;
const AI_READ_STATES = ['unverified', 'accepted'];
/** The basis a read is stored under until its check holds: above every level, and a caveat no marker row carries. */
export const AI_READ_SEALED = Object.freeze({ level: AI_READ_SEALED_LEVEL, markers: Object.freeze([-1]) });
/** One of the org's own records (filed here or before v16, naming no feed and no partner org): the only kind the AI is given. */
const ownRecord = (r: { origin: string; source_feed_id?: string | null; source_organization_id?: string | null }): boolean =>
    (OWN_ORIGINS as readonly string[]).includes(r.origin) && (r.source_feed_id ?? null) === null && (r.source_organization_id ?? null) === null;

export const AI_READ_WORDS = Object.freeze({
    empty: 'There is nothing on this file at your clearance for the AI to read.',
    tooLong: 'The AI\'s answer was too long to keep. Try again.',
    moved: 'A record on this file changed while the read was being written, so it was not kept. Try again.',
    unchecked: 'The read could not be checked against the records, so it was not kept. Try again.',
});

/** The requester as the feed reads them: their own level and caveats; no bypass, no own leg, off the board. */
export function aiReadFeeder(actor: IntelReaderSource): IntelReader {
    const r = intelReaderOf(actor);
    return Object.freeze({ id: null, level: r.level, held: r.held, bypass: false, board: false });
}

export interface AiReadBasis { level: number; markers: number[] }

/** The highest level among the records and every caveat on any of them. */
export function basisOf(rows: ReadonlyArray<{ classification_level: number | null; intel_report_limiting_markers?: unknown }>): AiReadBasis {
    let level = 0;
    const markers = new Set<number>();
    for (const r of rows) {
        level = Math.max(level, levelOf(r.classification_level));
        for (const m of markerIdsOf(r.intel_report_limiting_markers)) markers.add(m);
    }
    return { level, markers: [...markers].sort((a, b) => a - b) };
}

const SURENESS_WORD: Record<string, string> = { first_hand: 'first hand', second_hand: 'second hand', rumour: 'rumour' };
const cut = (s: string, max: number): string => {
    const cps = [...s.replace(/\s+/g, ' ').trim()];
    return cps.length > max ? `${cps.slice(0, max).join('')}…` : cps.join('');
};

/** The prompt: the subject's handle and kind, and each record's facts. No member's name, no level, no caveat's name. */
export function aiReadPrompt(subject: Pick<IntelSubjectRef, 'kind' | 'handle'>, records: readonly IntelRecordRow[]): string {
    const lines = records.map((r) => {
        const day = (r.occurredAt ?? r.createdAt).slice(0, 10);
        const facts = [
            day,
            r.kind,
            r.state === 'accepted' ? 'accepted' : 'not yet reviewed',
            r.sureness ? SURENESS_WORD[r.sureness] ?? null : null,
            r.place ? `at ${cut(r.place.name ?? r.place.text ?? '', 120)}` : null,
        ].filter((x): x is string => !!x);
        const tags = r.tags.length > 0 ? ` Tags: ${r.tags.slice(0, 12).map((t) => cut(t, 50)).join(', ')}.` : '';
        return `- [${facts.join(' · ')}] ${cut(r.summary, AI_READ_LINE_MAX)}${tags}`;
    });
    return [
        `You are writing a short read of an organisation's intelligence records about one ${subject.kind === 'org' ? 'organisation' : 'person'} in the game Star Citizen, for the organisation's own members.`,
        'Use only the records below. Do not invent anything, do not guess who anyone is, and do not give a threat rating: the organisation sets its own assessment.',
        'Write plain text with no headings and no markdown, in British English, 150 words at most.',
        'Say what the records show: patterns of behaviour, places and times, ships, who the subject flies with, and where the records disagree or are not yet reviewed.',
        '',
        `Subject: ${cut(subject.handle, 200)}`,
        `Records, newest first (${records.length}):`,
        ...lines,
    ].join('\n');
}

const RECHECK_COLS = 'id, classification_level, origin, record_kind, source_feed_id, source_organization_id, intel_report_limiting_markers(marker_id)';

/**
 * After the sealed store: the fed records as they stand NOW still sit within the basis (none raised, none given a caveat
 * outside it, none gone, none now a partner's). Then the read is opened to its basis; otherwise it is dropped and the act
 * refused in words, and a drop or an opening that fails leaves it sealed (hidden from every reader the basis would not
 * reach). A reclassification drops its subject's reads before and after its own write, so either a drop removes this read
 * (the opening then finds nothing and refuses), or this check sees the change.
 */
async function holdBasis(organizationId: string, readId: string, fedIds: readonly string[], basis: AiReadBasis): Promise<void> {
    const res = await selectFrom('intel_reports', RECHECK_COLS).eq('organization_id', organizationId).in('id', [...fedIds]);
    const rows = !res.error && Array.isArray(res.data)
        ? res.data as Array<{ id: string; classification_level: number | null; origin: string; record_kind: string; source_feed_id: string | null; source_organization_id: string | null; intel_report_limiting_markers?: unknown }>
        : null;
    const held = rows !== null && rows.length === fedIds.length && rows.every((r) => ownRecord(r) && r.record_kind !== 'decision'
        && levelOf(r.classification_level) <= basis.level && markerIdsOf(r.intel_report_limiting_markers).every((m) => basis.markers.includes(m)));
    if (!held) {
        const { error: dropErr } = await supabase.from('intel_ai_reads').delete().eq('id', readId).eq('organization_id', organizationId);
        // Still sealed: no reader the basis would not reach is shown it; the next generate replaces it.
        if (dropErr) log.error('intel: an AI read that outran its records was not dropped (it stays sealed)', { organizationId, err: dropErr });
        throw intelRefusal(rows === null ? AI_READ_WORDS.unchecked : AI_READ_WORDS.moved, 'AI_READ_MOVED', 409, { organizationId });
    }
    const { data, error } = await supabase.from('intel_ai_reads').update({ used_max_level: basis.level, used_markers: basis.markers })
        .eq('id', readId).eq('organization_id', organizationId).select('id');
    if (error) throw error;
    // A record's drop took it between the check and the opening.
    if (!Array.isArray(data) || data.length === 0) throw intelRefusal(AI_READ_WORDS.moved, 'AI_READ_MOVED', 409, { organizationId });
}

/**
 * Write the actor's AI read of a subject: the ONE 404 when they may not open it, words when there is nothing at their
 * clearance or the AI gives no text, else the read stored under its basis (one per generator and subject, replaced).
 */
export async function generateAiRead(
    organizationId: string, actor: IntelReaderSource & { id: number }, p: { subjectId?: unknown },
): Promise<{ generatedAt: string; model: string }> {
    if (!organizationId) throw new Error('generateAiRead: organizationId is required');
    if (!isIntelUuid(p.subjectId)) throw intelGone('subject', { organizationId });
    const subjectId = p.subjectId.toLowerCase();
    const [subject] = await readOpenableSubjectRefs(organizationId, intelReaderOf(actor), [subjectId]);
    if (!subject) throw intelGone('subject', { organizationId });

    const feeder = aiReadFeeder(actor);
    const { rows } = await readClearedRecordRows(organizationId, feeder, await readBlockedSources(organizationId), {
        subjectId, own: true, states: AI_READ_STATES, noDecisions: true, before: null, limit: AI_READ_RECORDS,
    });
    // Belt over the SQL: a row outside the feed is never sent.
    for (const r of rows) {
        const markers = markerIdsOf(r.intel_report_limiting_markers);
        if (r.subject_id !== subjectId || !ownRecord(r) || r.record_kind === 'decision' || !AI_READ_STATES.includes(r.review_state)
            || !clearsDraws(feeder, { level: r.classification_level, markers })) {
            throw new IntelReadError('a record outside the AI read\'s feed');
        }
    }
    if (rows.length === 0) throw intelRefusal(AI_READ_WORDS.empty, 'AI_READ_EMPTY', 409, { organizationId });
    const records = await hydrateRecords(organizationId, feeder, rows);
    const basis = basisOf(rows);

    let answer: { text: string; model: string };
    try {
        answer = await generateOrgText(organizationId, aiReadPrompt(subject, records));
    } catch (err) {
        if (err instanceof AiCallFailure) {
            throw intelRefusal(err.message, `AI_${err.kind.toUpperCase()}`, err.kind === 'quota' ? 429 : 409, { organizationId });
        }
        throw err;
    }
    const summary = answer.text.trim();
    if (summary === '' || [...summary].length > AI_READ_SUMMARY_MAX) throw intelRefusal(AI_READ_WORDS.tooLong, 'AI_READ_TOO_LONG', 409, { organizationId });

    // Each call stores its OWN row: the actor's read of this subject goes, then this one is inserted with a fresh id. An upsert
    // on (subject_id, generated_by) keeps the old row's id, so a second press by the same member would share it and THIS
    // call's opening could show that press's summary under this call's lower basis. A press that inserts between this
    // delete and this insert takes the unique key first, and this one is not kept.
    const { error: clearErr } = await supabase.from('intel_ai_reads').delete()
        .eq('organization_id', organizationId).eq('subject_id', subjectId).eq('generated_by', actor.id);
    if (clearErr) throw clearErr;
    const generatedAt = new Date().toISOString();
    const { data, error } = await supabase.from('intel_ai_reads').insert({
        organization_id: organizationId,
        subject_id: subjectId,
        generated_by: actor.id,
        used_max_level: AI_READ_SEALED.level,
        used_markers: [...AI_READ_SEALED.markers],
        summary,
        model: answer.model,
        generated_at: generatedAt,
    }).select('id');
    if (error) {
        if ((error as { code?: string }).code === '23505') throw intelRefusal(AI_READ_WORDS.moved, 'AI_READ_MOVED', 409, { organizationId });
        throw error;
    }
    const readId = (Array.isArray(data) ? data[0] as { id?: unknown } | undefined : undefined)?.id;
    if (typeof readId !== 'string') throw new Error('generateAiRead: the read was not stored');
    await holdBasis(organizationId, readId, rows.map((r) => r.id), basis);
    return { generatedAt, model: answer.model };
}
