// @vitest-environment node
// The console home neither counts nor dates it as waiting; an appeal with an open case, or with no case yet (People Ops
// off), still waits; the placer of a ban stays recused from its appeal. The Bans page's Pending facet is proved in
// tests/banAppealsCoreReads.test.ts.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { ConsoleDb } from './fixtures/consoleDb';

const h = vi.hoisted(() => ({ db: null as unknown as ConsoleDb }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));

const { makeConsoleDb } = await import('./fixtures/consoleDb');
const { readOpenAppeals } = await import('../lib/db/console');

const ORG = '00000000-0000-4000-8000-0000000000c1';
const VIEWER = 1001;
const PLACER = 1002;
const caseId = (n: number) => `00000000-0000-4000-8000-00000000a0${String(n).padStart(2, '0')}`;

beforeEach(() => {
    h.db = makeConsoleDb({
        organization_bans: [
            { id: 501, organization_id: ORG, user_id: 2001, banned_by: PLACER },
            { id: 502, organization_id: ORG, user_id: 2002, banned_by: PLACER },
            { id: 503, organization_id: ORG, user_id: 2003, banned_by: PLACER },
        ],
        hr_applications: [
            { id: caseId(1), organization_id: ORG, kind: 'ban_appeal', outcome: 'closed', sensitivity: 'restricted', assigned_recruiter_id: null },
            { id: caseId(2), organization_id: ORG, kind: 'ban_appeal', outcome: null, sensitivity: 'restricted', assigned_recruiter_id: null },
        ],
        hr_case_access: [
            { id: 1, organization_id: ORG, case_id: caseId(9), user_id: VIEWER, can_write: true, removed_at: null },
        ],
        organization_ban_appeals: [
            { id: 1, organization_id: ORG, ban_id: 501, case_id: caseId(1), status: 'pending', created_at: '2026-09-01T00:00:00.000Z' },
            { id: 2, organization_id: ORG, ban_id: 502, case_id: caseId(2), status: 'pending', created_at: '2026-09-10T00:00:00.000Z' },
            { id: 3, organization_id: ORG, ban_id: 503, case_id: null, status: 'pending', created_at: '2026-09-20T00:00:00.000Z' },
        ],
    });
});

describe('the console home\'s waiting appeals', () => {
    it('An open case and a case-less appeal wait', async () => {
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 2, oldestAt: '2026-09-10T00:00:00.000Z' });
    });

    it('with every case open the oldest is the first appeal again', async () => {
        h.db.tables.hr_applications[0].outcome = null;
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 3, oldestAt: '2026-09-01T00:00:00.000Z' });
    });

    it('a case of another org under the same key never closes this org\'s appeal', async () => {
        h.db.tables.hr_applications[0].organization_id = '00000000-0000-4000-8000-0000000000c2';
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 3, oldestAt: '2026-09-01T00:00:00.000Z' });
    });

    it('the placer of a ban stays recused: an open appeal on a ban the viewer placed is left out', async () => {
        h.db.tables.organization_bans[1].banned_by = VIEWER;
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 1, oldestAt: '2026-09-20T00:00:00.000Z' });
        h.db.tables.organization_bans[2].banned_by = VIEWER;
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 0, oldestAt: null });
    });

    // The desk reads an appeal in full at any tier but Sealed; a Sealed one it decides only as its owner or from a
    // writable access-list row (lib/caseAccess.ts), so the home counts it for those viewers alone.
    it('a Sealed appeal is counted only for the viewer who claimed it or holds a writable access-list row', async () => {
        h.db.tables.hr_applications[1].sensitivity = 'sealed';
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 1, oldestAt: '2026-09-20T00:00:00.000Z' });
        h.db.tables.hr_applications[1].assigned_recruiter_id = PLACER;
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 1, oldestAt: '2026-09-20T00:00:00.000Z' });
        h.db.tables.hr_applications[1].assigned_recruiter_id = VIEWER;
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 2, oldestAt: '2026-09-10T00:00:00.000Z' });
        h.db.tables.hr_applications[1].assigned_recruiter_id = null;
        h.db.tables.hr_case_access[0].case_id = caseId(2);
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 2, oldestAt: '2026-09-10T00:00:00.000Z' });
        h.db.tables.hr_case_access[0].can_write = false;
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 1, oldestAt: '2026-09-20T00:00:00.000Z' });
        h.db.tables.hr_case_access[0].can_write = true;
        h.db.tables.hr_case_access[0].removed_at = '2026-10-01T00:00:00.000Z';
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 1, oldestAt: '2026-09-20T00:00:00.000Z' });
        // Another org's access row under the same key admits nothing here.
        h.db.tables.hr_case_access[0].removed_at = null;
        h.db.tables.hr_case_access[0].organization_id = '00000000-0000-4000-8000-0000000000c2';
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 1, oldestAt: '2026-09-20T00:00:00.000Z' });
    });

    it('a Restricted appeal waits for the whole desk, claimed by someone else or not', async () => {
        h.db.tables.hr_applications[1].assigned_recruiter_id = PLACER;
        expect(await readOpenAppeals(ORG, VIEWER)).toEqual({ count: 2, oldestAt: '2026-09-10T00:00:00.000Z' });
    });
});
