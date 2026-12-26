import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The admin claim code is single-use — atomically
// =============================================================================
// `org:claim` promotes the caller to the org's Admin role. The claim code IS the
// privilege guard for that promotion: the handler documents an explicit
// assertCanAssignRole exemption because the caller is by definition not yet an
// admin. So "single use" is the whole security property, and it was implemented
// as read → compare → delete:
//
//   * two claimants submitting the correct code at the same moment both read the
//     row, both matched, and both deleted — the second deleting nothing, in
//     silence, because a PostgREST DELETE matching zero rows is not an error;
//   * both then returned true, and both were promoted to Admin off one code.
//
// The fix makes the DELETE the thing that decides the winner: DELETE ...
// RETURNING is one statement, so under READ COMMITTED the second caller blocks on
// the row lock, re-evaluates, finds the row gone and comes back with zero rows.
//
// The failed-attempt counter had the same shape and mattered for a different
// reason. CLAIM_MAX_ATTEMPTS is the per-org lockout that makes the 2^32 code
// keyspace unreachable; the 10/min/IP auth limiter bounds one source but not a
// distributed one. A read-modify-write counter meant every concurrent wrong guess
// read the same value and wrote back the same value, so the count advanced by one
// however many guesses landed together — and the lockout never fired.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    /** Fires once, immediately before a settings DELETE is evaluated. */
    beforeSettingsDelete: null as null | (() => void),
    /** Fires once, immediately before a settings UPDATE (the miss counter's) is evaluated. */
    beforeSettingsUpdate: null as null | (() => void),
    promotions: [] as number[],
    audits: [] as string[],
    /** Refused by the database, or matching nobody; and whether it landed all the same. */
    promoteFails: null as null | 'error' | 'error_but_landed' | 'none' | 'lost' | 'lost_lands_late',
    /** Run once after a members read answers: a promotion whose answer was lost landing late. */
    afterUserRead: null as null | (() => void),
    /** The code a lost answer carries: none, or a Node network code. */
    lostCode: '',
    readBackFails: false,
    putBackFails: false,
    adminRole: { id: 99 } as { id: number } | null,
}));

vi.mock('../lib/db.js', () => {
    const makeBuilder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        const isNulls: string[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: Record<string, unknown> = {};
        let headCount = false;

        /** Resolve one `.eq` predicate, including the JSON path form PostgREST
         *  accepts (`value->>failed_attempts`) that the attempt counter's CAS uses. */
        const read = (row: Record<string, unknown>, col: string): unknown => {
            const arrow = col.indexOf('->');
            if (arrow === -1) return row[col];
            const base = col.slice(0, arrow);
            const field = col.slice(arrow).replace(/^->>?/, '');
            const blob = row[base] as Record<string, unknown> | null;
            const v = blob?.[field];
            return col.slice(arrow).startsWith('->>') ? (v === undefined ? undefined : String(v)) : v;
        };

        const matched = () => (h.rows[table] || []).filter(r =>
            eqs.every(([c, v]) => read(r, c) === v) &&
            isNulls.every(c => (read(r, c) ?? null) === null));

        const settle = (): { data: Array<Record<string, unknown>>; count?: number; error: unknown } => {
            if (verb === 'insert') {
                if (table === 'settings' && h.putBackFails) return { data: [], error: { code: '23505' } };
                h.rows[table] = (h.rows[table] || []).concat(payload);
                return { data: [payload], error: null };
            }
            if (verb === 'update') {
                if (table === 'settings' && h.beforeSettingsUpdate) { const hook = h.beforeSettingsUpdate; h.beforeSettingsUpdate = null; hook(); }
                if (table === 'users' && h.promoteFails === 'none') return { data: [], error: null };
                if (table === 'users' && h.promoteFails === 'error') return { data: [], error: { code: 'XX000' } };
                if (table === 'users' && h.promoteFails === 'lost') return { data: [], error: { code: h.lostCode, message: 'fetch failed' } };
                if (table === 'users' && h.promoteFails === 'lost_lands_late') {
                    const late = matched();
                    h.afterUserRead = () => { late.forEach(r => Object.assign(r, payload)); for (const r of late) h.promotions.push(r.id as number); };
                    return { data: [], error: { code: h.lostCode, message: 'fetch failed' } };
                }
                const rows = matched();
                rows.forEach(r => Object.assign(r, payload));
                if (table === 'users' && h.promoteFails === 'error_but_landed') { h.promotions.push(Number(rows[0]?.id)); return { data: [], error: { code: 'ECONNRESET' } }; }
                if (table === 'users' && payload.role_id != null) {
                    for (const r of rows) h.promotions.push(r.id as number);
                }
                return { data: rows.map(r => ({ ...r })), error: null };
            }
            if (verb === 'delete') {
                if (table === 'settings' && h.beforeSettingsDelete) {
                    const hook = h.beforeSettingsDelete;
                    h.beforeSettingsDelete = null;
                    hook();
                }
                const doomed = new Set(matched());
                h.rows[table] = (h.rows[table] || []).filter(r => !doomed.has(r));
                return { data: [...doomed].map(r => ({ ...r })), error: null };
            }
            const rows = matched();
            if (headCount) return { data: [], count: rows.length, error: null };
            return { data: rows.map(r => ({ ...r })), error: null };
        };

        const builder: Record<string, unknown> = {
            select: (_c?: string, opts?: { head?: boolean; count?: string }) => {
                if (opts?.head && opts?.count) headCount = true;
                return builder;
            },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return builder; },
            is: (c: string) => { isNulls.push(c); return builder; },
            in: () => builder, or: () => builder, order: () => builder, limit: () => builder,
            single: async () => { const r = settle(); return { data: r.data[0] ?? null, error: r.data.length ? null : { message: 'no rows' } }; },
            maybeSingle: async () => {
                if (table === 'users' && h.readBackFails) return { data: null, error: { code: 'XX000' } };
                const r = settle();
                const out = { data: r.data[0] ? { ...r.data[0] } : null, error: null };
                if (table === 'users' && h.afterUserRead) { const late = h.afterUserRead; h.afterUserRead = null; late(); }
                return out;
            },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        getSystemRoles: async () => ({ admin: h.adminRole }),
        updateOrgMemberCount: async () => undefined,
        findActiveBan: async () => null,
    };
});

vi.mock('../lib/firstBoot.js', () => ({ assertNoAdminYet: async () => undefined }));
vi.mock('../lib/setup/licence.js', () => ({ assertLicenceAgreed: async () => undefined, nameWhoAgreed: async () => undefined }));
vi.mock('../lib/audit.js', () => ({
    securityAudit: (rec: { event: string }) => { h.audits.push(rec.event); },
}));

const { authActions, _resetClaimGuesses } = await import('../api/actions/auth');

const ORG = 'org-1';
const USER_A = 5;
const USER_B = 6;
const CODE = 'SETUP-DEADBEEF';

const claim = (userId: number, code: string) =>
    (authActions as Record<string, (p: unknown) => Promise<unknown>>)['org:claim']({ code, userId });

function seed(value: Record<string, unknown>) {
    h.rows = {
        users: [
            { id: USER_A, organization_id: ORG, role_id: 1 },
            { id: USER_B, organization_id: ORG, role_id: 1 },
        ],
        settings: [{ organization_id: ORG, key: 'admin_setup_code', value }],
        // What the Admin role holds: a claim asks for one permission of it.
        role_permissions: [{ role_id: 99, permission_id: 1 }],
    };
}
const codeRow = () => h.rows.settings.find(r => r.key === 'admin_setup_code');
const attempts = () => (codeRow()?.value as Record<string, unknown> | undefined)?.failed_attempts;

beforeEach(() => {
    _resetClaimGuesses();
    h.rows = {};
    h.beforeSettingsDelete = null;
    h.promotions = [];
    h.audits = [];
    h.promoteFails = null;
    h.afterUserRead = null;
    h.lostCode = '';
    h.readBackFails = false;
    h.putBackFails = false;
    h.adminRole = { id: 99 };
});

describe('a claim that promoted nobody does not spend the code', () => {
    const VALUE = () => ({ code: CODE, created_at: new Date().toISOString(), failed_attempts: 3 });

    it.each(['error', 'none'] as const)('the role write answered %s: refused in words, and the code is back exactly as it was and works', async (how) => {
        const value = VALUE();
        seed({ ...value });
        h.promoteFails = how;
        await expect(claim(USER_A, CODE)).rejects.toThrow("Your claim couldn't be completed. The code still works: try again.");
        expect(h.promotions).toEqual([]);
        expect(codeRow()?.value).toEqual(value);

        h.promoteFails = null;
        await expect(claim(USER_A, CODE)).resolves.toEqual({ success: true });
        expect(h.promotions).toEqual([USER_A]);
        expect(codeRow()).toBeUndefined();
    });

    it('an answer lost after the write landed is a claim that worked, and the code stays spent', async () => {
        seed(VALUE());
        h.promoteFails = 'error_but_landed';
        await expect(claim(USER_A, CODE)).resolves.toEqual({ success: true });
        expect(codeRow()).toBeUndefined();
    });

    it('a promotion nobody can confirm never puts a live code beside a possible new Admin', async () => {
        seed(VALUE());
        h.promoteFails = 'error';
        h.readBackFails = true;
        await expect(claim(USER_A, CODE)).rejects.toThrow(/couldn't be confirmed/);
        expect(codeRow()).toBeUndefined();
    });

    it.each(['', 'EPIPE', 'ECONNRESET'])('an answer lost on the way (code %j, no database code) never puts the code back, even when a read says not an Admin', async (code) => {
        seed(VALUE());
        h.promoteFails = 'lost';
        h.lostCode = code;
        await expect(claim(USER_A, CODE)).rejects.toThrow("Your claim couldn't be completed. Restart the server for a new code.");
        expect(codeRow()).toBeUndefined();
        expect(h.promotions).toEqual([]);
    });

    it('a promotion whose answer was lost and which lands after the first read is a claim that worked, the code spent', async () => {
        seed(VALUE());
        h.promoteFails = 'lost_lands_late';
        await expect(claim(USER_A, CODE)).resolves.toEqual({ success: true });
        expect(h.promotions).toEqual([USER_A]);
        expect(codeRow()).toBeUndefined();
    });

    // A connection lost during the statement (PGRST001, SQLSTATE class 08) is a lost answer: the COMMIT may have landed.
    it.each(['PGRST001', '08006'])('a promotion answered %s that lands after the first read is a claim that worked, the code spent', async (code) => {
        seed(VALUE());
        h.promoteFails = 'lost_lands_late';
        h.lostCode = code;
        await expect(claim(USER_A, CODE)).resolves.toEqual({ success: true });
        expect(h.promotions).toEqual([USER_A]);
        expect(codeRow()).toBeUndefined();
    });

    it.each(['PGRST001', '08006', '08003'])('a promotion answered %s with the member still not an Admin keeps the code spent, in words', async (code) => {
        seed(VALUE());
        h.promoteFails = 'lost';
        h.lostCode = code;
        await expect(claim(USER_A, CODE)).rejects.toThrow("Your claim couldn't be completed. Restart the server for a new code.");
        expect(codeRow()).toBeUndefined();
        expect(h.promotions).toEqual([]);
    });

    // Refused before any statement ran, or refused by the database: nobody was promoted, so the code goes back.
    it.each(['PGRST000', 'PGRST002', 'PGRST003', '23505'])('a promotion refused with %s puts the code back as it was', async (code) => {
        const value = VALUE();
        seed({ ...value });
        h.promoteFails = 'lost';
        h.lostCode = code;
        await expect(claim(USER_A, CODE)).rejects.toThrow("Your claim couldn't be completed. The code still works: try again.");
        expect(codeRow()?.value).toEqual(value);
    });

    it('a code that could not be put back is said, never promised', async () => {
        seed(VALUE());
        h.promoteFails = 'none';
        h.putBackFails = true;
        await expect(claim(USER_A, CODE)).rejects.toThrow("Your claim couldn't be completed. Restart the server for a new code.");
    });

    it('an org with no Admin role is refused before the code is spent', async () => {
        seed(VALUE());
        h.adminRole = null;
        await expect(claim(USER_A, CODE)).rejects.toThrow('This organisation has no Admin role yet, so nobody can claim it. Ask whoever runs this server to check its log. Your code has not been used.');
        expect(codeRow()).toBeDefined();
    });
});

describe('the claim code is consumed atomically', () => {
    it('promotes exactly ONE of two simultaneous claimants', async () => {
        // The defect, stated as a test: one code, two correct submissions at the
        // same moment, two Admins.
        seed({ code: CODE, created_at: new Date().toISOString() });

        const results = await Promise.allSettled([claim(USER_A, CODE), claim(USER_B, CODE)]);

        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
        expect(h.promotions).toHaveLength(1);
        expect(codeRow()).toBeUndefined();
    });

    it('the loser is refused, and the refusal is audited', async () => {
        seed({ code: CODE, created_at: new Date().toISOString() });
        // Consume the row inside the winner's own read→delete window.
        h.beforeSettingsDelete = () => { h.rows.settings = []; };

        await expect(claim(USER_A, CODE)).rejects.toThrow(/already been used/i);
        expect(h.promotions).toEqual([]);
        expect(h.audits).toContain('auth.claim_code.race');
    });

    it('a single correct claim still promotes and clears the code', async () => {
        // The no-op direction: the CAS must not have broken the only flow that
        // matters, which is one person setting their org up.
        seed({ code: CODE, created_at: new Date().toISOString() });
        await expect(claim(USER_A, CODE)).resolves.toEqual({ success: true });
        expect(h.promotions).toEqual([USER_A]);
        expect(codeRow()).toBeUndefined();
    });

    it('a re-submitted code after a successful claim is refused', async () => {
        seed({ code: CODE, created_at: new Date().toISOString() });
        await claim(USER_A, CODE);
        await expect(claim(USER_B, CODE)).rejects.toThrow();
        expect(h.promotions).toEqual([USER_A]);
    });
});

describe('the failed-attempt counter counts every attempt', () => {
    it('ten concurrent wrong guesses advance the counter ten times', async () => {
        // Read-modify-write advanced it by ONE, so the per-org lockout — the
        // control that makes the code keyspace unreachable to a distributed
        // guesser — never fired.
        seed({ code: CODE, created_at: new Date().toISOString() });

        const results = await Promise.allSettled(
            Array.from({ length: 10 }, (_, i) => claim(USER_A, `WRONG-${i}`)),
        );
        expect(results.every(r => r.status === 'rejected')).toBe(true);
        expect(attempts()).toBe(10);
    });

    it('counts the first failure from a code that has no counter yet', async () => {
        // The absent-field case: `value->>failed_attempts = '0'` does not match a
        // key that is not there, so the CAS needs its `is null` form or the very
        // first increment is lost.
        seed({ code: CODE, created_at: new Date().toISOString() });
        await expect(claim(USER_A, 'WRONG')).rejects.toThrow(/Invalid Claim Code/i);
        expect(attempts()).toBe(1);
    });

    it('a miss that crosses the code being replaced counts on the new code, and never writes the old one back', async () => {
        seed({ code: CODE, created_at: new Date().toISOString() });
        const replacement = { code: 'SETUP-0BADCAFE', created_at: new Date().toISOString() };
        h.beforeSettingsUpdate = () => { (codeRow() as { value: unknown }).value = replacement; };
        await expect(claim(USER_A, 'WRONG')).rejects.toThrow(/Invalid Claim Code/i);
        expect(codeRow()?.value).toEqual({ ...replacement, failed_attempts: 1 });
    });

    it("a spent budget is the claimant's alone: B waits, the code stays, A's right code claims", async () => {
        seed({ code: CODE, created_at: new Date().toISOString() });
        for (let n = 0; n < 10; n++) await expect(claim(USER_B, 'SETUP-00000000')).rejects.toThrow();
        await expect(claim(USER_B, CODE)).rejects.toThrow(/Too many wrong codes from this account/);
        expect(h.audits).toContain('auth.claim_code.claimant_locked');
        expect(h.audits).not.toContain('auth.claim_code.lockout');
        expect(codeRow()).toBeTruthy();
        expect(h.promotions).toEqual([]);
        await expect(claim(USER_A, CODE)).resolves.toEqual({ success: true });
        expect(h.promotions).toEqual([USER_A]);
    });

    it('PROPERTY: misses by claimant X never change the answer for claimant Y', async () => {
        for (const xMisses of [0, 1, 5, 9, 10, 25]) {
            _resetClaimGuesses();
            seed({ code: CODE, created_at: new Date().toISOString() });
            h.promotions = [];
            for (let n = 0; n < xMisses; n++) await claim(USER_B, `SETUP-${String(n).padStart(8, '0')}`).catch(() => undefined);
            // Y's wrong code: the first miss of their own count, whatever X did.
            await expect(claim(USER_A, 'SETUP-FFFFFFFF')).rejects.toThrow('Invalid Claim Code.');
            await expect(claim(USER_A, CODE)).resolves.toEqual({ success: true });
            expect(h.promotions).toEqual([USER_A]);
        }
    });

    it('a correct guess still wins with failures on the record', async () => {
        seed({ code: CODE, created_at: new Date().toISOString(), failed_attempts: 3 });
        await expect(claim(USER_A, CODE)).resolves.toEqual({ success: true });
        expect(h.promotions).toEqual([USER_A]);
    });

    it('an expired code is refused and cleared, however many attempts remain', async () => {
        const old = new Date(Date.now() - 100 * 60 * 60 * 1000).toISOString();
        seed({ code: CODE, created_at: old });
        await expect(claim(USER_A, CODE)).rejects.toThrow(/expired/i);
        expect(h.audits).toContain('auth.claim_code.expired');
        expect(codeRow()).toBeUndefined();
    });
});
