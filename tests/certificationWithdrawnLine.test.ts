// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A withdrawn certificate leaves a line
// =============================================================================
// Kind `certification`, the certificate's NAME as from_label (read in-org, before the delete), to_label null, the
// officer as the actor, no reason anywhere. The member is told as a withdrawn commendation is (bell only, source
// personnel, the line's id, generic words). Nothing held: no line, nobody told. Another org's certificate is the
// cross-org SecurityDenial and nothing is deleted. Executed over the constraint-true personnel store with the REAL
// notify(); the record's words are the client's eventWords.

import type { Row, Store } from './fixtures/personnelStore';

const h = vi.hoisted(() => ({ store: null as unknown as Store }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeStore } = await import('./fixtures/personnelStore');
    h.store = makeStore();
    return {
        supabase: h.store.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => undefined),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));

import { systemRoles } from './fixtures/personnelStore';
import { cache } from '../lib/cache';
import { revokeCertification } from '../lib/db/system';
import { MEMBER_NOTICE_WORDS, PERSONNEL_CHANGE_TYPE, recordLinkFor } from '../lib/db/personnelChanges';
import { SecurityDenial } from '../lib/errors';
import { eventWords } from '../components/views/personnel/record/recordFormat';
import type { RecordEvent } from '../types';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MEMBER = 10;
const OFFICER = 20;
const FOREIGN_MEMBER = 90;

const member = (id: number, org: string, roleId: number, extra: Row = {}): Row => ({ id, organization_id: org, role_id: roleId, deleted_at: null, unit_id: null, name: `Member ${id}`, ...extra });

beforeEach(() => {
    h.store.reset({
        roles: [...systemRoles(ORG, 1), ...systemRoles(OTHER, 11)],
        users: [member(MEMBER, ORG, 2), member(OFFICER, ORG, 4, { name: 'Tess Aldren' }), member(FOREIGN_MEMBER, OTHER, 12)],
        units: [],
        member_record_events: [],
        notifications: [],
        certifications: [{ id: 5, organization_id: ORG, name: 'Medic I' }, { id: 8, organization_id: OTHER, name: 'Their Medic' }],
        user_certifications: [],
    });
    cache.clear();
});

const events = () => h.store.rows.member_record_events;
const notes = () => h.store.rows.notifications;
const holdings = () => h.store.rows.user_certifications;
const hold = (userId: number, certId: number) => holdings().push({ user_id: userId, certification_id: certId, awarded_at: '2026-01-01T00:00:00.000Z', awarded_by: OFFICER });

describe('a withdrawn certificate leaves a dated, attributed line', () => {
    it('One line naming the certificate and the officer, no reason; a second withdraw adds nothing', async () => {
        hold(MEMBER, 5);
        await revokeCertification(MEMBER, 5, ORG, OFFICER);
        expect(holdings()).toEqual([]);
        expect(events()).toEqual([expect.objectContaining({
            organization_id: ORG, user_id: MEMBER, kind: 'certification', from_label: 'Medic I', to_label: null,
            seat: null, field: null, actor_user_id: OFFICER, actor_system: null, source: 'admin',
        })]);
        expect(events()[0].created_at).toEqual(expect.any(String));
        // No reason is written or told anywhere; nothing names who first awarded it.
        expect(Object.keys(events()[0])).not.toContain('reason');
        expect(notes()).toEqual([expect.objectContaining({
            user_id: MEMBER, kind: 'fyi', category: 'about_me', type: PERSONNEL_CHANGE_TYPE, source: 'personnel', source_id: events()[0].id,
            title: MEMBER_NOTICE_WORDS.certification.title, body: MEMBER_NOTICE_WORDS.certification.body, link: recordLinkFor(MEMBER),
        })]);
        expect(JSON.stringify(notes())).not.toMatch(/Medic I|Tess/);
        // Its own words, generic: which certificate and who withdrew it are on the record's line, never in the notice.
        expect(notes()[0]).toMatchObject({ title: 'A certificate was withdrawn', body: 'Your record shows which one and who withdrew it.' });

        await revokeCertification(MEMBER, 5, ORG, OFFICER);
        expect(events()).toHaveLength(1);
        expect(notes()).toHaveLength(1);
    });

    it('nothing held: no line and nobody told', async () => {
        await revokeCertification(MEMBER, 5, ORG, OFFICER);
        expect(events()).toEqual([]);
        expect(notes()).toEqual([]);
    });

    it("another org's certificate is the cross-org denial: nothing deleted, no line, nobody told", async () => {
        hold(MEMBER, 8); // a legacy holding of a foreign certificate
        const err = await revokeCertification(MEMBER, 8, ORG, OFFICER).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        expect(holdings()).toHaveLength(1);
        expect(events()).toEqual([]);
        expect(notes()).toEqual([]);
    });

    it("a member of another org is the cross-org denial, and a malformed certificate id never reaches the store", async () => {
        const err = await revokeCertification(FOREIGN_MEMBER, 5, ORG, OFFICER).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        const bad = await revokeCertification(MEMBER, '5 or 1=1' as unknown as number, ORG, OFFICER).then(() => null, (e: unknown) => e);
        expect(bad).toBeInstanceOf(SecurityDenial);
        expect(h.store.calls.filter((c) => c.table === 'certifications' && c.verb === 'select' && c.preds.some((p) => String(p.val).includes('or')))).toEqual([]);
    });

    it('the record reads it as the certificate withdrawn (the line\'s `by` is the officer)', () => {
        const e: RecordEvent = { id: 'e1', kind: 'certification', fromLabel: 'Medic I', toLabel: null, by: { id: OFFICER, name: 'Tess Aldren' }, at: '2026-10-20T10:00:00.000Z' };
        expect(eventWords(e)).toEqual({ title: 'Medic I withdrawn', detail: null });
        expect(eventWords({ ...e, fromLabel: null })).toEqual({ title: 'Certificate withdrawn', detail: null });
    });
});
