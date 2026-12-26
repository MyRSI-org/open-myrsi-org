// A People Ops case names the court's reference only while Government is switched on. Off, or the switch unreadable, the case
// file carries no court reference (never one on a guess). Through the case read, with Government's switch read from the
// world's settings row by the real isGovernmentEnabled. The People Ops recusal scope is a row of the same table, read
// strictly: only the switch's row fails here, and a failed scope row refuses the file rather than answering it on a guessed
// scope.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/supabaseServer.js', async () => {
    const { W } = await import('./fixtures/peopleOpsCaseWorld');
    return {
        supabase: { from: (t: string) => W.db.client.from(t), rpc: (fn: string, args: Record<string, unknown>) => W.db.client.rpc(fn, args) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, CASE, resetWorld } = await import('./fixtures/peopleOpsCaseWorld');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { caseRef } = await import('../lib/justice');
const { cache } = await import('../lib/cache');
const { RECUSAL_SETTINGS_KEY } = await import('../lib/db/recusal');

const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const governmentSwitch = (enabled: boolean) => {
    (W.db.tables as Record<string, unknown[]>).settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled } }];
};
/** Fails the settings read of one key only (code 57014, a statement timeout). */
const failSettingsKey = (key: string) => {
    const before = W.db.fail;
    W.db.fail = (call) => {
        const asked = (call as { preds?: Array<{ op: string; col: string; val: unknown }> }).preds?.find((p) => p.op === 'eq' && p.col === 'key')?.val;
        return call.table === 'settings' && asked === key ? { code: '57014', message: 'canceling statement due to statement timeout' } : before(call);
    };
};
const courtRefOf = async (): Promise<unknown> => {
    const a = await readPeopleCase(ORG, owner, CASE.court);
    expect(a?.view).toBe('full');
    return a?.view === 'full' ? a.courtRef : undefined;
};

beforeEach(() => {
    resetWorld();
    cache.clear();
    W.db.tables.government_cases = [{ id: 'gc-1', organization_id: ORG, hr_case_id: CASE.court, ref_year: 2026, ref_seq: 4 }];
});

describe('The court\'s reference on a People Ops case follows Government\'s switch', () => {
    it('Government on: the reference, as today', async () => {
        governmentSwitch(true);
        expect(await courtRefOf()).toBe(caseRef(2026, 4));
    });

    it('Government off: no court reference', async () => {
        governmentSwitch(false);
        expect(await courtRefOf()).toBeNull();
    });

    it('the switch unreadable: no court reference', async () => {
        governmentSwitch(true);
        failSettingsKey('governmentsConfig');
        expect(await courtRefOf()).toBeNull();
    });

    it('the recusal scope unreadable: the case file refuses (strict), never a court reference on a guessed scope', async () => {
        governmentSwitch(true);
        failSettingsKey(RECUSAL_SETTINGS_KEY);
        await expect(readPeopleCase(ORG, owner, CASE.court)).rejects.toThrow(/readRecusalScope/);
    });
});
