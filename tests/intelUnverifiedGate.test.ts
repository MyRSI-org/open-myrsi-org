import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// A filed report is UNVERIFIED, gated at the filer's suggestion, and weighs nothing until accepted
// =============================================================================
// Filing is four fields. The record lands `unverified`, `origin` local, at the level the filer SUGGESTED, which is never
// above their own clearance (assertCanClassify), so every read gate applies to it unchanged. The stale tab's alias keeps
// its caveats through the same ceiling (written sealed until they are on it) and drops its threat, tags and evidence. A
// subject is found or made on the database's own key (handle_key is generated: no code computes it). Every id the client
// names is this org's or refused before anything is written: a caveat, a task, a request, a subject, a place key. The
// filer edits and withdraws their OWN report only while it is unverified; intel:manage edits any time.

const h = vi.hoisted(() => ({ db: null as unknown as IntelWriteDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));

const { fileRecord, updateReport, withdrawReport } = await import('../lib/db/intelRecords');
const { findOrCreateSubject } = await import('../lib/db/intelSubjects');
const { ORG, OTHER, FILER, LOW, HIGH, MANAGE, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const S1 = '00000000-0000-4000-8000-000000000101';
const S_OTHER = '00000000-0000-4000-8000-000000000109';
const R1 = '00000000-0000-4000-8000-000000000201';

async function refused(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}
const reports = () => h.db.rows('intel_reports');
const httpOf = (e: Error) => (e as InstanceType<typeof RenderableDenial>).httpStatus;

beforeEach(() => {
    seedWorld(h.db, {
        intel_subjects: [subject(S1, 'Target'), { ...subject(S_OTHER, 'Elsewhere'), organization_id: OTHER }],
    });
});

describe('filing: unverified, at the filer\'s suggestion, never above their own clearance', () => {
    it('lands unverified and local, its level the suggestion, its threat None, weighing nothing', async () => {
        const out = await fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'Fired on a medevac.', sureness: 'second_hand', suggestedLevel: 1 }, { kind: 'report' });
        const row = reports().find((r) => r.id === out.id)!;
        expect(row).toMatchObject({
            review_state: 'unverified', origin: 'local', record_kind: 'report', classification_level: 1, suggested_level: 1,
            sureness: 'second_hand', threat_level: 'None', created_by_id: FILER, subject_id: S1, organization_id: ORG,
        });
        expect(out.subjectId).toBe(S1);
    });

    it('refuses a suggestion above the filer\'s own clearance, with nothing written', async () => {
        const err = await refused(fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'x', sureness: 'first_hand', suggestedLevel: 2 }, { kind: 'report' }));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(reports()).toHaveLength(0);
    });

    it('the four fields are refused in words when missing or too long (never cut)', async () => {
        expect((await refused(fileRecord(ORG, actor(FILER), { handle: 'Target', sureness: 'first_hand' }, { kind: 'report' }))).message).toBe('Enter details.');
        expect((await refused(fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'x' }, { kind: 'report' }))).message).toMatch(/reliability/);
        expect((await refused(fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'x'.repeat(8001), sureness: 'rumour' }, { kind: 'report' }))).message).toMatch(/can have up to 8000 characters/);
        expect((await refused(fileRecord(ORG, actor(FILER), { handle: '   ', what: 'x', sureness: 'rumour' }, { kind: 'report' }))).message).toBe('A subject needs a handle.');
        expect(reports()).toHaveLength(0);
    });

    it('an encounter is one gesture: first hand, a default line, unverified like any filing', async () => {
        // Picked by id, the subject must be one the member can see something on (else its ONE 404); typed by handle it is
        // found or made, which says nothing about what is on file.
        expect(httpOf(await refused(fileRecord(ORG, actor(FILER), { subjectId: S1, placeKey: 501 }, { kind: 'encounter' })))).toBe(404);
        await fileRecord(ORG, actor(FILER), { handle: 'target', placeKey: 501 }, { kind: 'encounter' });
        const out = await fileRecord(ORG, actor(FILER), { subjectId: S1, placeKey: 501 }, { kind: 'encounter' });
        expect(reports().find((r) => r.id === out.id)).toMatchObject({ record_kind: 'encounter', sureness: 'first_hand', review_state: 'unverified', platform_location_id: 501, summary: 'Sighting logged.' });
    });

    it('the stale tab\'s alias keeps its caveats through the ceiling, written sealed until they are on, and drops its threat, tags and evidence', async () => {
        const out = await fileRecord(ORG, actor(HIGH), {
            targetId: 'Target', subjectType: 'Person', summary: 'Old window.', classificationLevel: 2, markerIds: [7],
            threatLevel: 'Critical', tags: ['x'], evidenceUrls: ['https://e.example/1'],
        } as never, { kind: 'report', alias: true });
        const row = reports().find((r) => r.id === out.id)!;
        expect(row).toMatchObject({ classification_level: 2, threat_level: 'None', review_state: 'unverified', tags: [] });
        expect(row.evidence_urls).toBeUndefined();
        expect(h.db.rows('intel_report_limiting_markers')).toEqual([{ report_id: out.id, marker_id: 7 }]);
        // The insert was sealed above every level, the caveat went on, then the level came down to 2.
        const writes = h.db.writes().filter((c) => c.table === 'intel_reports' || c.table === 'intel_report_limiting_markers');
        expect(writes.map((c) => `${c.table}:${c.verb}`)).toEqual(['intel_reports:insert', 'intel_report_limiting_markers:upsert', 'intel_reports:update']);
        expect(writes[0].rows?.[0].classification_level).toBe(2147483647);
    });

    it('a caveat that cannot be written takes the sealed record back: nothing half-written is left', async () => {
        h.db.failNext.push({ table: 'intel_report_limiting_markers', verb: 'upsert', error: { code: '57014', message: 'timeout' } });
        await refused(fileRecord(ORG, actor(HIGH), { handle: 'Target', what: 'x', sureness: 'first_hand', markerIds: [7] }, { kind: 'report' }));
        expect(reports()).toHaveLength(0);
    });
});

describe('Every id the client names is this org\'s, refused before anything is written', () => {
    it('a caveat of another org', async () => {
        const err = await refused(fileRecord(ORG, actor(HIGH), { handle: 'Target', what: 'x', sureness: 'first_hand', markerIds: [70] }, { kind: 'report' }));
        // The one 404.
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.not_found.denied');
        expect(reports()).toHaveLength(0);
    });

    it('a subject of another org is the subject\'s ONE 404', async () => {
        const err = await refused(fileRecord(ORG, actor(FILER), { subjectId: S_OTHER, what: 'x', sureness: 'first_hand' }, { kind: 'report' }));
        expect(httpOf(err)).toBe(404);
        expect(err.message).toBe('That file is no longer available.');
        expect(reports()).toHaveLength(0);
    });

    it('a task of another org, and a task above the filer\'s clearance, are the task\'s ONE 404', async () => {
        h.db.tables.intel_collection_tasks = [
            { id: '00000000-0000-4000-8000-000000000301', organization_id: OTHER, classification_level: 0, closed_at: null },
            { id: '00000000-0000-4000-8000-000000000302', organization_id: ORG, classification_level: 3, closed_at: null },
        ];
        for (const taskId of ['00000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000302']) {
            const err = await refused(fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'x', sureness: 'first_hand', taskId }, { kind: 'report' }));
            expect(err.message).toBe('That task is no longer available.');
        }
        expect(reports()).toHaveLength(0);
    });

    it('a request of another org, or one the filer cannot read, is refused', async () => {
        h.db.tables.service_requests = [
            { id: 'REQ-OTHER', organization_id: OTHER, client_id: FILER, lead_responder_id: null },
            { id: 'REQ-MINE', organization_id: ORG, client_id: 77, lead_responder_id: null },
        ];
        for (const requestId of ['REQ-OTHER', 'REQ-MINE']) {
            const err = await refused(fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'x', sureness: 'first_hand', requestId }, { kind: 'report' }));
            expect(err.message).toBe('That request is not available.');
        }
        // The request's own lead reads it.
        h.db.rows('service_requests')[1].lead_responder_id = FILER;
        await expect(fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'x', sureness: 'first_hand', requestId: 'REQ-MINE' }, { kind: 'report' })).resolves.toMatchObject({ subjectId: S1 });
    });

    it('a place key the catalogue does not hold is refused in words, never left to the FK', async () => {
        const err = await refused(fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'x', sureness: 'first_hand', placeKey: 999 }, { kind: 'report' }));
        expect(err.message).toBe('That place is not in the catalogue.');
        expect(reports()).toHaveLength(0);
    });
});

describe('a subject is found or made on the DATABASE\'s key (handle_key is generated; nothing in code computes it)', () => {
    it('another spelling of the same handle finds the same subject; the newest spelling is kept; nothing writes handle_key', async () => {
        const a = await findOrCreateSubject(ORG, 'person', 'Target');
        const b = await findOrCreateSubject(ORG, 'person', '  TARGET  ');
        expect(b.id).toBe(a.id);
        expect(b.handle).toBe('TARGET');
        const upserts = h.db.writes('intel_subjects');
        expect(upserts.every((c) => c.verb === 'upsert' && c.onConflict === 'organization_id,kind,handle_key')).toBe(true);
        expect(upserts.every((c) => (c.rows ?? []).every((r) => !('handle_key' in r)))).toBe(true);
    });

    it('a person and an organisation of one handle are two subjects; another org\'s subject is never answered', async () => {
        const person = await findOrCreateSubject(ORG, 'person', 'Elsewhere');
        const org = await findOrCreateSubject(ORG, 'org', 'Elsewhere');
        expect(new Set([person.id, org.id, S_OTHER]).size).toBe(3);
    });

    it('a request-only subject a filing names is request-only no more', async () => {
        h.db.rows('intel_subjects')[0].request_only = true;
        await fileRecord(ORG, actor(FILER), { handle: 'Target', what: 'x', sureness: 'first_hand' }, { kind: 'report' });
        expect(h.db.rows('intel_subjects')[0].request_only).toBe(false);
    });
});

describe('the filer\'s own edit and withdrawal, while unverified; intel:manage any time', () => {
    beforeEach(() => {
        h.db.tables.intel_reports = [record(R1, S1, { classification_level: 1, suggested_level: 1 })];
    });

    it('the filer edits their unverified report within their own ceiling', async () => {
        await updateReport(ORG, actor(FILER), R1, { what: 'Two ships, not one.', suggestedLevel: 0 });
        expect(reports()[0]).toMatchObject({ summary: 'Two ships, not one.', classification_level: 0, suggested_level: 0 });
        expect((await refused(updateReport(ORG, actor(FILER), R1, { suggestedLevel: 2 }))).message).toBe('You cannot classify content above your own clearance level.');
    });

    it('another member, even a verifier, is refused the filer\'s edit', async () => {
        const err = await refused(updateReport(ORG, actor(LOW), R1, { what: 'mine now' }));
        expect(err.message).toBe('Only its filer can edit this report.');
        expect(httpOf(err)).toBe(403);
        expect(reports()[0].summary).toBe('Seen at the pads.');
    });

    it('once reviewed, the filer can no longer edit or withdraw it; intel:manage still can edit', async () => {
        reports()[0].review_state = 'accepted';
        reports()[0].accepted_at = '2026-10-11T00:00:00.000Z';
        expect((await refused(updateReport(ORG, actor(FILER), R1, { what: 'late' }))).message).toBe('This report was already reviewed: it can no longer be edited.');
        expect((await refused(withdrawReport(ORG, actor(FILER), R1))).message).toBe('This report was already reviewed: it can no longer be withdrawn.');
        await updateReport(ORG, actor(MANAGE), R1, { what: 'Officer fix.', tags: ['Pirates'] });
        expect(reports()[0]).toMatchObject({ summary: 'Officer fix.', tags: ['Pirates'] });
    });

    it('a review that lands during the filer\'s edit wins: the edit is a 409 and its caveat comes off', async () => {
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { reports()[0].review_state = 'accepted'; } });
        const err = await refused(updateReport(ORG, actor(HIGH, { id: FILER }), R1, { what: 'race', markerIds: [] }));
        expect(httpOf(err)).toBe(409);
    });

    it('only the filer withdraws; it stays on the dossier as withdrawn', async () => {
        expect((await refused(withdrawReport(ORG, actor(LOW), R1))).message).toBe('Only its filer can withdraw this report.');
        await withdrawReport(ORG, actor(FILER), R1);
        expect(reports()[0]).toMatchObject({ review_state: 'withdrawn' });
        expect(reports()[0].withdrawn_at).toEqual(expect.any(String));
    });
});
