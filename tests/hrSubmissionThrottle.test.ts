import { describe, it, expect, beforeEach, vi } from 'vitest';
import { hrSelfApplicationLimiter } from '../lib/authRateLimit';

// =============================================================================
// Self-service HR submissions are throttled; recruiter tooling is not
// =============================================================================
// The entry point into createHRApplication — hr:create_application — sits on the
// user:manage:self pseudo-perm, i.e. "any valid session". The self-scope guard already stops a
// member filing for ANOTHER member's RSI handle; nothing stopped them filing for their OWN,
// repeatedly.
//
// Each call writes an hr_applications row, an application-log entry AND a push
// notification to every HR staffer in the org, so an unthrottled loop buries the
// recruiting queue and spams every recruiter's device — from a member-tier action.
//
// The cap sits inside the non-recruiter branch on purpose: filing twenty case
// files in an afternoon IS the recruiter's job (AddProspectModal,
// AddCaseFileModal, ScheduleInterviewModal all route through here).

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    inserted: [] as Record<string, unknown>[],
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: unknown = null;
        let headCount = false;
        const matched = () => (h.rows[table] || []).filter(r => eqs.every(([c, v]) => r[c] === v));
        const settle = () => {
            if (verb === 'insert') {
                // Inserted rows land in the store: createHRApplication reads the row
                // back through addApplicationLog, so an insert that returns an id
                // without persisting it fails on the very next statement.
                const arr = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
                const base = (h.rows[table] || []).length;
                const out = arr.map((r, i) => ({ id: `${table}-${base + i + 1}`, ...r }));
                h.rows[table] = (h.rows[table] || []).concat(out);
                return { data: out, error: null };
            }
            // addApplicationLog verifies the parent with a HEAD COUNT, so a fake
            // that ignores { count: 'exact', head: true } fails the very next call.
            if (headCount) return { data: [], count: matched().length, error: null };
            return { data: matched().map(r => ({ ...r })), error: null };
        };
        const builder: Record<string, unknown> = {
            select: (_c?: string, opts?: { head?: boolean; count?: string }) => {
                if (opts?.head && opts?.count) headCount = true;
                return builder;
            },
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return builder; },
            in: () => builder, is: () => builder, or: () => builder, not: () => builder,
            ilike: () => builder, order: () => builder, limit: () => builder,
            insert: (row: Record<string, unknown>) => {
                verb = 'insert';
                payload = row;
                if (table === 'hr_applications') h.inserted.push(row);
                return builder;
            },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            single: async () => { const r = settle(); return { data: r.data[0] ?? null, error: null }; },
            maybeSingle: async () => { const r = settle(); return { data: r.data[0] ?? null, error: null }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: () => {},
        broadcastToOrg: () => {},
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        getSystemRoles: async () => ({}),
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const { createHRApplication } = await import('../lib/db/hr');

const ORG = 'org-1';
const ME = 5;

const selfPayload = (over: Record<string, unknown> = {}) => ({
    name: 'Me',
    rsiHandle: 'me-handle',
    referral: 'WEBSITE_APPLICATION',
    notes: 'please',
    userId: ME,
    user: { id: ME, rsiHandle: 'me-handle', permissions: ['hr:view'] },
    ...over,
});

const recruiterPayload = (n: number) => ({
    name: `Prospect ${n}`,
    rsiHandle: `prospect-${n}`,
    referral: 'INTERNAL_CASE',
    notes: 'case',
    userId: ME,
    user: { id: ME, rsiHandle: 'me-handle', permissions: ['hr:view', 'hr:recruiter'] },
});

beforeEach(() => {
    h.rows = { users: [], hr_applications: [], hr_application_logs: [] };
    h.inserted = [];
    hrSelfApplicationLimiter._reset();
});

describe('a member cannot flood the recruiting queue', () => {
    it('accepts the first few submissions', async () => {
        for (let i = 0; i < 5; i++) {
            await expect(createHRApplication(selfPayload() as never, ORG)).resolves.toBeDefined();
        }
        expect(h.inserted).toHaveLength(5);
    });

    it('REFUSES the next one, and writes nothing', async () => {
        for (let i = 0; i < 5; i++) await createHRApplication(selfPayload() as never, ORG);
        await expect(createHRApplication(selfPayload() as never, ORG))
            .rejects.toThrow(/submitted several applications recently/i);
        expect(h.inserted).toHaveLength(5);
    });

    it('is keyed per member — one member\'s spree does not lock out another', async () => {
        for (let i = 0; i < 5; i++) await createHRApplication(selfPayload() as never, ORG);

        const other = selfPayload({
            userId: 6, rsiHandle: 'other-handle',
            user: { id: 6, rsiHandle: 'other-handle', permissions: ['hr:view'] },
        });
        await expect(createHRApplication(other as never, ORG)).resolves.toBeDefined();
    });

    it('is keyed per ORG — a member of two tenants is bucketed separately', async () => {
        // The key is `${organizationId}:${userId}`, and user ids are per-tenant
        // integers: keying on the id alone would collide id 5 in every org on the
        // platform into one bucket.
        for (let i = 0; i < 5; i++) await createHRApplication(selfPayload() as never, ORG);
        await expect(createHRApplication(selfPayload() as never, 'org-2')).resolves.toBeDefined();
    });

    it('does NOT throttle a recruiter — filing case files is the job', async () => {
        for (let i = 0; i < 30; i++) {
            await expect(createHRApplication(recruiterPayload(i) as never, ORG)).resolves.toBeDefined();
        }
        expect(h.inserted).toHaveLength(30);
    });

    it('still refuses a member filing for someone else\'s handle', async () => {
        // The self-scope guard is the other half and must not have been disturbed —
        // it runs BEFORE the throttle, so a cross-handle attempt is a denial rather
        // than a rate-limit message.
        const forged = selfPayload({ rsiHandle: 'someone-else' });
        await expect(createHRApplication(forged as never, ORG))
            .rejects.toThrow(/only file an application for your own RSI handle/i);
        expect(h.inserted).toEqual([]);
    });

    it('a refused cross-handle attempt does not spend the caller\'s budget', async () => {
        // Order matters: if the throttle ran first, a member could be locked out of
        // their own legitimate application by five rejected forgeries.
        for (let i = 0; i < 10; i++) {
            await expect(createHRApplication(selfPayload({ rsiHandle: 'someone-else' }) as never, ORG)).rejects.toThrow();
        }
        await expect(createHRApplication(selfPayload() as never, ORG)).resolves.toBeDefined();
    });
});

// Any session reaches this door, and every recruiter's list reads what it stored.
describe('what a filing may carry', () => {
    const long = (n: number) => 'x'.repeat(n);
    it.each<[string, Record<string, unknown>]>([
        ['notes past the statement\'s bound', { notes: long(4001) }], ['notes that are no text', { notes: { a: [1] } }],
        ['a referral past its bound', { referral: long(201) }], ['a referral that is no text', { referral: ['Job:'] }],
        ['a Discord id past its bound', { discordId: long(65) }], ['a Discord id that is no text', { discordId: 7 }],
    ])('%s is refused in words, nothing written and no filing spent', async (_what, over) => {
        for (let i = 0; i < 6; i++) {
            await expect(createHRApplication(selfPayload(over) as never, ORG)).rejects.toMatchObject({ httpStatus: 400, clientCode: 'APPLY_INVALID' });
        }
        await expect(createHRApplication({ ...recruiterPayload(1), ...over } as never, ORG)).rejects.toMatchObject({ httpStatus: 400 });
        expect(h.inserted).toEqual([]);
        await expect(createHRApplication(selfPayload() as never, ORG)).resolves.toBeDefined();
    });
    it('each at its bound is filed as it was sent', async () => {
        await createHRApplication(selfPayload({ notes: long(4000), referral: long(200), discordId: long(64) }) as never, ORG);
        expect(JSON.stringify(h.inserted)).toContain(long(4000));
        expect(JSON.stringify(h.inserted)).toContain(`"${long(200)}"`);
    });
    it('none of them is needed', async () => {
        await expect(createHRApplication(selfPayload({ notes: undefined, referral: undefined }) as never, ORG)).resolves.toBeDefined();
    });
});
