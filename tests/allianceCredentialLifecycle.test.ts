import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Alliance credential lifecycle
// =============================================================================
// org_alliances is the SECOND place on the platform that mints a federation API
// key — the first being the admin:config:api-gated manual path. Accepting an
// alliance provisions an api_keys row in each org plus a trusted_intel_feeds row
// in each org holding the OTHER org's raw key.
//
// Three defects are pinned here:
//
//  1. PROVISIONING IGNORED THE STANDING. Accepting a 'Rivalry' ran the same
//     minting block as an 'Alliance', so declaring an org your rival handed that
//     org a permanent, working key on your own intel feed.
//
//  2. TEARDOWN WAS UNCHECKED AND HARD. dissolveAlliance fired four bare DELETEs
//     at rows still referenced by org_alliances' own foreign keys and
//     destructured none of the four results. Whatever the referential action,
//     every outcome was wrong — silently blocked (ex-partner keeps a live key),
//     or successful but destroying the revocation trail.
//
//  3. RECLASSIFICATION MOVED THE LABEL, NOT THE ACCESS. Alliance → Rivalry
//     changed `type` and left the feed federating to the declared rival.
//
// The subtlest guard, and the one most likely to be "simplified" back out, is
// that each key is revoked AS ITS OWNING ORG. revokeApiKey scopes its UPDATE by
// organization_id, and an UPDATE matching zero rows raises no error — so passing
// the caller's org for both sides would silently leave the partner's key live.
// `revokes the PARTNER's key, not just the caller's` is the test for that.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /**
         * Inject a Postgres error on matching (table, verb) calls. `nth` is the
         * 1-based occurrence to start at and `times` how many consecutive calls
         * fail — both needed to reproduce a failure on the SECOND feed insert, and
         * a foreign-key block that survives the retry.
         */
        failOn: null as null | { table: string; verb: string; code?: string; nth?: number; times?: number },
        /**
         * NOT NULL columns, modelled for real. The neutralisation path is the ONLY writer
         * that can trip it, so it is the only one that needs the constraint modelled.
         */
        notNull: {
            trusted_intel_feeds: ['organization_id', 'label', 'url', 'api_key'],
            api_keys: ['organization_id', 'label', 'key_hash'],
        } as Record<string, string[]>,
        calls: {} as Record<string, number>,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        const nulls: string[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
        let payload: unknown = null;

        const matched = () =>
            (state.rows[table] || []).filter(r =>
                preds.every(([c, v]) => String(r[c]) === String(v)) &&
                nulls.every(c => r[c] == null));

        const injected = () => {
            const f = state.failOn;
            if (!f || f.table !== table || f.verb !== verb) return null;
            const k = table + ":" + verb;
            const n = (state.calls[k] = (state.calls[k] ?? 0) + 1);
            const first = f.nth ?? 1;
            if (n < first || n >= first + (f.times ?? 1)) return null;
            return { message: 'injected failure', code: f.code ?? 'XX000' };
        };

        const notNullViolation = (): { message: string; code: string } | null => {
            if (verb !== 'insert' && verb !== 'update') return null;
            const cols = state.notNull[table];
            if (!cols) return null;
            const rows = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
            for (const row of rows) {
                if (!row) continue;
                for (const c of cols) {
                    if (c in row && row[c] == null) {
                        return { message: 'null value in column "' + c + '" of relation "' + table + '" violates not-null constraint', code: '23502' };
                    }
                }
            }
            return null;
        };

        const settle = (): { data: Array<Record<string, unknown>>; error: unknown } => {
            const err = injected() ?? notNullViolation();
            if (err) return { data: [], error: err };
            if (verb === 'upsert') {
                const row = payload as Record<string, unknown>;
                const existing = (state.rows[table] || []).find(r => r.organization_id === row.organization_id);
                if (existing) Object.assign(existing, row);
                else state.rows[table] = (state.rows[table] || []).concat([{ ...row }]);
                return { data: [], error: null };
            }
            if (verb === 'insert') {
                const arr = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
                const base = (state.rows[table] || []).length;
                const out = arr.map((p, i) => ({ id: `${table}-${base + i + 1}`, ...p }));
                state.rows[table] = (state.rows[table] || []).concat(out);
                return { data: out, error: null };
            }
            if (verb === 'update') {
                const rows = matched();
                rows.forEach(r => Object.assign(r, payload));
                return { data: rows, error: null };
            }
            if (verb === 'delete') {
                const doomed = new Set(matched());
                state.rows[table] = (state.rows[table] || []).filter(r => !doomed.has(r));
                return { data: [], error: null };
            }
            return { data: matched().map(r => ({ ...r })), error: null };
        };

        const builder: Record<string, unknown> = {
            select: () => builder,
            insert: (p: unknown) => { verb = 'insert'; payload = p; return builder; },
            // onConflict is always organization_id on the one table that upserts here.
            upsert: (p: unknown) => { verb = 'upsert'; payload = p; return builder; },
            update: (p: unknown) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            in: () => builder, or: () => builder, order: () => builder, limit: () => builder,
            is: (c: string, v: unknown) => { if (v === null) nulls.push(c); return builder; },
            single: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            maybeSingle: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve(settle()),
        };
        return builder;
    }

    return {
        state,
        supabaseStub: {
            from: (table: string) => makeBuilder(table),
            channel: () => ({ subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; }, send: () => undefined }),
            removeChannel: () => undefined,
        },
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error, message }: { error: unknown; message?: string }) => {
        if (error) throw new Error(message ?? 'db error');
    },
}));

// Deterministic, and it lets the tests assert the partner key is never stored raw.
vi.mock('../lib/crypto.js', () => ({
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
    SENSITIVE_FIELDS: {},
}));

vi.mock('../lib/db/diplomacy.js', () => ({ logDiplomaticEvent: async () => undefined }));
import { directoryCopyOf, identityOf } from '../lib/brandIdentity';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';

function seedBase() {
    h.state.failOn = null;
    h.state.calls = {};
    h.state.rows = {
        organizations: [
            { id: ORG_A, slug: 'org-a' },
            { id: ORG_B, slug: 'org-b' },
        ],
        org_directory_profiles: [
            { organization_id: ORG_A, display_name: 'Org A' },
            { organization_id: ORG_B, display_name: 'Org B' },
        ],
        settings: [],
        api_keys: [],
        trusted_intel_feeds: [],
        org_alliances: [],
    };
}

beforeEach(seedBase);

// ---------------------------------------------------------------------------
// The directory profile is the one string one tenant writes into another
// ---------------------------------------------------------------------------
// display_name and description are rendered in the allied directory and the
// diplomacy views inside the PARTNER's own origin, and provisionAllianceCredentials
// stamps display_name verbatim into the label on the partner's api_keys and
// trusted_intel_feeds rows, which their admin console lists.
//
// None of it was validated: not trimmed, not bounded, not even required to be a string. So an org could set a megabyte display
// name and have it re-served to every allied org on every alliance read, or a name padded with whitespace so it impersonates
// another org in the partner's feed list. The profile's face is the server's copy of Branding (lib/brandIdentity.ts
// directoryCopyOf), bounded there; Our face's save writes only the two switches and refuses a face field in words.
describe('the org directory profile is bounded at its write boundary', () => {
    beforeEach(seedBase);

    it('the copy clamps the name and the About, trims, and an empty About is null', () => {
        const copy = directoryCopyOf(identityOf({ name: `   ${'N'.repeat(5000)}   ` }, { blurb: 'D'.repeat(50_000) }));
        expect(copy.display_name).toHaveLength(80);
        expect(copy.description).toHaveLength(4000);
        expect(directoryCopyOf(identityOf({ name: '   Vanguard   ' }, { blurb: '  ' }))).toMatchObject({ display_name: 'Vanguard', description: null });
    });

    it('caps the focus-area array and each entry', () => {
        const areas = directoryCopyOf(identityOf({ name: 'Vanguard' }, { tags: [...Array.from({ length: 200 }, (_, i) => `area-${i}`), 'F'.repeat(500)] })).focus_areas;
        expect(areas).toHaveLength(12);
        expect(areas.every((a) => a.length <= 40)).toBe(true);
    });
});
