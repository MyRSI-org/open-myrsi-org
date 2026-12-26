import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// verifyOperationAccess (lib/db/ops.ts): a read that FAILED is "could not tell", never "not found". The board's admission
// (operation:board_admit) answers the ONE 404 for not found, which ends a live board stream for `access`, and a 500 for a
// fault, which the re-judging holds (lib/live/recheck.ts boardVerdictOf). So the operations read's error, and the ally
// count's, must throw as themselves; only .single()'s no-row (PGRST116) and a zero count are the refusal. An id that is no
// uuid names no operation: it is refused before the read (Postgres answers it 22P02, which would read as a fault).
// Mutation-proved: the malformed-id check removed (a read is made, and the 22P02 leaves as the read's fault).
// =============================================================================

const h = vi.hoisted(() => ({
    op: { data: null as unknown, error: null as unknown },
    ally: { count: 0 as number | null, error: null as unknown },
    reads: [] as string[],
}));

vi.mock('../lib/supabaseServer.js', () => {
    const chain = (table: string): any => {
        const c: any = {
            select: () => c,
            eq: () => c,
            single: async () => h.op,
            then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(table === 'operation_allied_orgs' ? h.ally : h.op).then(ok, bad),
        };
        return c;
    };
    // As the real one: a fault leaves as an Error with the caller's fixed words, never the upstream object or its body.
    return { supabase: { from: (t: string) => { h.reads.push(t); return chain(t); } }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { verifyOperationAccess } = await import('../lib/db/ops');
const { SecurityDenial } = await import('../lib/errors');
const { operationActions } = await import('../api/actions/operations');

const OP = '40000000-0000-4000-8000-000000000004';
const refusalOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

beforeEach(() => {
    h.op = { data: null, error: null };
    h.ally = { count: 0, error: null };
    h.reads = [];
});

describe('a malformed operation id is refused as a missing operation is', () => {
    const viewer = { id: 5, organizationId: 'org-a', roleId: 2, permissions: ['operations:view'] };
    const facts = (e: unknown) => {
        expect(e).toBeInstanceOf(SecurityDenial);
        const d = e as InstanceType<typeof SecurityDenial>;
        return { name: d.constructor.name, message: d.message, auditEvent: d.auditEvent, outcome: d.outcome };
    };
    const MALFORMED: unknown[] = ['not-an-op', '', '40000000-0000-4000-8000-00000000000', `${OP}' or 1=1`, '%', 7, null, undefined, { id: OP }];

    it.each(MALFORMED.map(id => [id]))('verifyOperationAccess(%j): the same words and record, and nothing read', async (id) => {
        h.op = { data: null, error: { code: 'PGRST116', message: 'no rows' } };
        const missing = facts(await refusalOf(verifyOperationAccess(OP, 'org-a')));
        h.reads = [];
        // What Postgres says of such an id: a fault, were it asked.
        h.op = { data: null, error: { code: '22P02', message: 'invalid input syntax for type uuid' } };
        const e = await refusalOf(verifyOperationAccess(id as string, 'org-a'));
        expect(facts(e)).toEqual(missing);
        expect(h.reads).toEqual([]);
        // The raw text it sent is in no record.
        expect((e as InstanceType<typeof SecurityDenial>).auditFields).toEqual({ organizationId: 'org-a' });
    });

    it('an upper-case uuid is an id', async () => {
        h.op = { data: { organization_id: 'org-a', is_joint: false }, error: null };
        await expect(verifyOperationAccess('AAAAAAAA-0000-4000-8000-00000000000B', 'org-a')).resolves.toEqual({ isJoint: false, hostOrgId: 'org-a' });
    });

    it.each([
        'operation:get_details', 'operation:board_admit', 'operation:get_discord_channel',
        'operation:get_participant_ships', 'operation:template:from_operation',
    ])('%s: one refusal for a missing and a malformed id, no read of it', async (action) => {
        // The Discord channel read answers anyone but the staff "none" from its narrow read (stage 3 LOW 2): the staff meet the guard.
        const who = action === 'operation:get_discord_channel' ? { ...viewer, permissions: ['operations:view', 'operations:manage'] } : viewer;
        const run = (operationId: string) => (operationActions as unknown as Record<string, (p: unknown) => Promise<unknown>>)[action]({ operationId, userId: 5, organizationId: 'org-a', user: who });
        h.op = { data: null, error: { code: 'PGRST116', message: 'no rows' } };
        const missing = facts(await refusalOf(run(OP)));
        expect(missing.message).toBe('Operation not found or access denied.');
        h.reads = [];
        h.op = { data: null, error: { code: '22P02', message: 'invalid input syntax for type uuid' } };
        expect(facts(await refusalOf(run('not-an-op')))).toEqual(missing);
        expect(h.reads).toEqual([]);
    });
});

describe('verifyOperationAccess: a failed read is not a not-found', () => {
    it('no row (PGRST116) is the not-found refusal', async () => {
        h.op = { data: null, error: { code: 'PGRST116', message: 'no rows' } };
        const e = await refusalOf(verifyOperationAccess(OP, 'org-a'));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ message: 'Operation not found or access denied.', auditEvent: 'authz.not_found.denied' });
    });

    it('the operations read failing throws a fault in fixed words, not a refusal and never the upstream body', async () => {
        const fault = { message: '<html><body>502 Bad Gateway upstream-host-7</body></html>' };
        h.op = { data: null, error: fault };
        const e = await refusalOf(verifyOperationAccess(OP, 'org-a'));
        expect(e).not.toBeInstanceOf(SecurityDenial);
        expect(e).toBeInstanceOf(Error);
        expect((e as Error).message).toBe('Failed to read the operation');
    });

    it('the ally count failing throws its own error; a zero count is the cross-org refusal', async () => {
        h.op = { data: { organization_id: 'org-host', is_joint: true }, error: null };
        const fault = { code: '57014', message: 'canceling statement due to statement timeout' };
        h.ally = { count: null, error: fault };
        const allyFault = await refusalOf(verifyOperationAccess(OP, 'org-a'));
        expect(allyFault).not.toBeInstanceOf(SecurityDenial);
        expect((allyFault as Error).message).toBe("Failed to read the operation's allies");
        h.ally = { count: 0, error: null };
        expect(await refusalOf(verifyOperationAccess(OP, 'org-a'))).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        h.ally = { count: 1, error: null };
        await expect(verifyOperationAccess(OP, 'org-a')).resolves.toEqual({ isJoint: true, hostOrgId: 'org-host' });
    });
});
