import { describe, it, expect, vi } from 'vitest';

// ONE 404 for a subject that is missing, another org's, or one the reader can see nothing about.
//
// The dossier (`intel_subject`), its chronology (`intel_subject_records`) and its peek (`intel_peek`) open on the Index's own
// listing rule: at least one record that is not a decision record, or one advisory, that the reader clears (a blocked
// source's hidden from everyone). So a subject that never lists never opens, a request-only client never opens, and a reader
// never learns the handle, the word or anything else of a subject whose every record is above them: they get exactly what
// they get for an id that does not exist. One record (`intel_record`) and one advisory's notes (`intel_advisory_notes`)
// answer the same way for one they do not clear.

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

import { readSubjectFile, readPeek, readSubjectSightFor } from '../lib/db/intel/reads/subject';
import { readRecord } from '../lib/db/intel/reads/records';
import { readAdvisoryNotes } from '../lib/db/intel/reads/advisories';
import { intelReaderOf } from '../lib/intelReader';
import { makeIntelReadsFake, subject, record, advisory, standing, user, ORG, OTHER_ORG, NOW, type Row } from './fixtures/intelReadsFake';

const S = {
    open: '5ab1ec70-0000-4000-8000-000000000a01',
    above: '5ab1ec70-0000-4000-8000-000000000a02',
    foreign: '5ab1ec70-0000-4000-8000-000000000a03',
    decisionOnly: '5ab1ec70-0000-4000-8000-000000000a04',
    advisoryOnly: '5ab1ec70-0000-4000-8000-000000000a05',
    requestOnly: '5ab1ec70-0000-4000-8000-000000000a06',
    blocked: '5ab1ec70-0000-4000-8000-000000000a07',
    missing: '5ab1ec70-0000-4000-8000-000000000aff',
};
const FEED = 'feed0000-0000-4000-8000-000000000001';
const REC_ABOVE = '4ec04d00-0000-4000-8000-000000000a21';
const ADV_ABOVE = 'ad715000-0000-4000-8000-000000000a31';

function install(extra: Record<string, Row[]> = {}) {
    const f = makeIntelReadsFake({
        intel_subjects: [
            subject({ id: S.open, handle: 'OpenFile' }),
            subject({ id: S.above, handle: 'SecretHandle' }),
            subject({ id: S.foreign, handle: 'TheirFile', organization_id: OTHER_ORG }),
            subject({ id: S.decisionOnly, handle: 'DecisionOnly' }),
            subject({ id: S.advisoryOnly, handle: 'AdvisoryOnly' }),
            subject({ id: S.requestOnly, handle: 'RequestClient', request_only: true }),
            subject({ id: S.blocked, handle: 'BlockedSourceOnly' }),
        ],
        intel_reports: [
            record(S.open, { summary: 'open', created_by_id: 99 }),
            record(S.above, { id: REC_ABOVE, summary: 'SECRET', classification_level: 5, created_by_id: 99 }),
            record(S.foreign, { summary: 'theirs', organization_id: OTHER_ORG, created_by_id: 99 }),
            record(S.decisionOnly, { summary: 'decided', record_kind: 'decision', created_by_id: 99 }),
            record(S.blocked, { summary: 'from a blocked partner', origin: 'ext', source_feed_id: FEED, created_by_id: null }),
        ],
        intel_report_limiting_markers: [],
        warrants: [
            advisory(S.advisoryOnly, { reason: 'public advisory', issued_by: 99 }),
            advisory(S.above, { id: ADV_ABOVE, reason: 'secret advisory', classification_level: 5, issued_by: 99, notes: 'CARRIED-SECRET-NOTE' }),
        ],
        warrant_limiting_markers: [],
        warrant_notes: [{ id: 1, warrant_id: ADV_ABOVE, author_id: 99, content: 'SECRET-THREAD', created_at: '2026-10-01T00:00:00.000Z' }],
        intel_standings: [standing(S.open), standing(S.above), standing(S.advisoryOnly)],
        intel_source_tiers: [{ id: 'f1e1e1e1-0000-4000-8000-000000000001', organization_id: ORG, partner_organization_id: null, feed_id: FEED, tier: 'blocked' }],
        trusted_intel_feeds: [{ id: FEED, organization_id: ORG, partner_organization_id: null, label: 'Partner' }],
        users: [user(99), user(5)],
        intel_bulletins: [], intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [], intel_watch: [],
        intel_standing_changes: [], intel_ai_reads: [], intel_report_questions: [], security_limiting_markers: [], platform_locations: [],
        ...extra,
    });
    h.fake = f.client;
    return f;
}

const member = intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 1 } });
const board = intelReaderOf({ id: 5, permissions: ['intel:view', 'request:dispatch'], clearanceLevel: { level: 9 } });
const manager = intelReaderOf({ id: 6, permissions: ['intel:manage'] });

describe('the dossier, its chronology and its peek: one answer for "not here"', () => {
    it('a subject the reader can see opens, on all three', async () => {
        install();
        expect((await readSubjectFile(ORG, member, S.open, NOW))?.subject.handle).toBe('OpenFile');
        expect((await readPeek(ORG, member, S.open, NOW))?.subject.handle).toBe('OpenFile');
        expect(await readSubjectSightFor(ORG, member, S.open)).not.toBeNull();
    });

    it.each([
        ['missing', S.missing],
        ['another org\'s (even for intel:manage)', S.foreign],
        ['every record and advisory above the reader', S.above],
        ['a request-only client (never lists, I1 i)', S.requestOnly],
        ['only a blocked source\'s records (hidden from everyone)', S.blocked],
    ])('%s: null on all three, exactly as missing', async (_label, id) => {
        install();
        const who = id === S.foreign || id === S.blocked ? manager : member;
        expect(await readSubjectFile(ORG, who, id, NOW)).toBeNull();
        expect(await readPeek(ORG, who, id, NOW)).toBeNull();
        expect(await readSubjectSightFor(ORG, who, id)).toBeNull();
    });

    it('a decision record does not open a file, not even for the board (the Index\'s listing rule)', async () => {
        install();
        expect(await readSubjectFile(ORG, member, S.decisionOnly, NOW)).toBeNull();
        expect(await readSubjectFile(ORG, board, S.decisionOnly, NOW)).toBeNull();
    });

    it('one advisory the reader clears is enough to open a file', async () => {
        install();
        expect((await readSubjectFile(ORG, member, S.advisoryOnly, NOW))?.subject.handle).toBe('AdvisoryOnly');
    });

    it('a reader cleared for the level opens the file the lower reader could not (it is a gate, not a hole)', async () => {
        install();
        expect((await readSubjectFile(ORG, intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 5 } }), S.above, NOW))?.subject.handle).toBe('SecretHandle');
        expect((await readSubjectFile(ORG, manager, S.above, NOW))?.subject.handle).toBe('SecretHandle');
    });

    it('a failed read is a failure (thrown), never "not here"', async () => {
        const f = install();
        f.state.faults.intel_reports = { code: '57014', message: 'canceling statement due to statement timeout' };
        await expect(readSubjectFile(ORG, member, S.open, NOW)).rejects.toThrow();
    });
});

describe('one record and one advisory\'s notes answer the same way', () => {
    it('a record above the reader is null; the same id opens for a reader cleared for it', async () => {
        install();
        expect(await readRecord(ORG, member, ['intel:view'], REC_ABOVE)).toBeNull();
        expect((await readRecord(ORG, manager, ['intel:manage'], REC_ABOVE))?.record.summary).toBe('SECRET');
    });

    it('an advisory above the reader: no notes, no carried note, null (one 404)', async () => {
        install();
        expect(await readAdvisoryNotes(ORG, member, ADV_ABOVE)).toBeNull();
        const notes = await readAdvisoryNotes(ORG, manager, ADV_ABOVE);
        expect(notes?.carriedNote).toBe('CARRIED-SECRET-NOTE');
        expect(notes?.notes.map((n) => n.content)).toEqual(['SECRET-THREAD']);
    });
});
