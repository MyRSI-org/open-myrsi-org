import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, SUBJECT, CLIENT_ROLE, VIEWERS, viewerOf, seedRecordOrg, fullUserRow } from './fixtures/personnelRecordSeed';
import type { PersonnelRecord } from '../types';

// =============================================================================
// A withdrawn conduct entry's record line
// =============================================================================
// The `conduct_withdrawn` line names the entry's type and the officer who withdrew it. The Conduct card is the member's and
// conduct readers' (user:manage:conduct_record) alone, so the REAL reader (lib/db/memberRecord.ts) over the PostgREST-shaped
// fake filters the line in SQL for anyone else, exactly as the probation line is filtered: a peer's record carries no trace
// of it, and the events meta stays computed on the same query.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    moduleSwitchOf: async () => true,
}));

const { getPersonnelRecord } = await import('../lib/db/memberRecord');
const { USER_SELECT_QUERY } = await import('../lib/db/users');

const WITHDRAWN_TYPE = 'Insubordination-7c4';

const read = async (viewerRow: Record<string, unknown>): Promise<PersonnelRecord> => {
    const rec = await getPersonnelRecord(ORG, SUBJECT, viewerOf(viewerRow), { clientRoleId: CLIENT_ROLE });
    if (!rec) throw new Error('expected a record');
    return JSON.parse(JSON.stringify(rec)) as PersonnelRecord;
};
const kinds = (rec: PersonnelRecord): string[] => (rec.events.state === 'ok' ? rec.events.data.map((e) => e.kind) : []);

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    (h.db.state.tables.member_record_events as Array<Record<string, unknown>>).push({
        id: 'e7', organization_id: ORG, user_id: SUBJECT, kind: 'conduct_withdrawn', seat: null, field: null,
        from_label: WITHDRAWN_TYPE, to_label: null, actor_user_id: 99, actor_system: null, source: 'admin',
        created_at: '2026-09-27T10:00:00.000Z',
    });
});

describe('who reads a withdrawn conduct entry\'s line on a record', () => {
    it('the member reads it on their own record', async () => {
        const rec = await read(VIEWERS.self());
        expect(kinds(rec)).toContain('conduct_withdrawn');
    });

    it('a conduct reader (user:manage:conduct_record) reads it', async () => {
        const rec = await read(VIEWERS.hr());
        expect(kinds(rec)).toContain('conduct_withdrawn');
    });

    it.each([
        ['a peer', VIEWERS.peer],
        ['a dispatcher', VIEWERS.dispatcher],
        ['a roster-only staff role', VIEWERS.rosterOnly],
        ['hr:recruiter without the conduct permission', () => fullUserRow(34, { role_id: 8, __perms: ['user:view:roster', 'hr:recruiter', 'hr:manager'] })],
    ])('%s never reads it: not the line, not its type, the other lines intact', async (_label, viewer) => {
        const rec = await read(viewer());
        expect(kinds(rec)).not.toContain('conduct_withdrawn');
        expect(kinds(rec)).toEqual(expect.arrayContaining(['rank', 'unit']));
        expect(JSON.stringify(rec)).not.toContain(WITHDRAWN_TYPE);
    });
});
