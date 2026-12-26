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

import { respondToAllianceRequest, dissolveAlliance, updateAllianceType, agreeToBecomeAllies, upsertOrgDirectoryProfile } from '../lib/db/alliances';
import { directoryCopyOf, identityOf } from '../lib/brandIdentity';
import { FACE_KEYS_WORDS } from '../lib/allianceFace';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const ALLIANCE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR = 42;

type Refs = {
    org_a_api_key_id: string | null;
    org_b_api_key_id: string | null;
    org_a_feed_id: string | null;
    org_b_feed_id: string | null;
};

const NO_REFS: Refs = {
    org_a_api_key_id: null, org_b_api_key_id: null, org_a_feed_id: null, org_b_feed_id: null,
};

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

/** A Pending request from ORG_A that ORG_B is about to answer. */
function seedPending(type: string) {
    seedBase();
    h.state.rows.org_alliances = [{
        id: ALLIANCE, org_a_id: ORG_A, org_b_id: ORG_B, type, status: 'Pending',
        initiated_by: ORG_A, ...NO_REFS,
    }];
}

/** An Active relationship of `type`, already carrying provisioned credentials. */
function seedProvisioned(type: string) {
    seedBase();
    h.state.rows.api_keys = [
        { id: 'key-a', organization_id: ORG_A, label: 'Alliance: Org B', key_hash: 'ha', revoked_at: null, revoked_by: null },
        { id: 'key-b', organization_id: ORG_B, label: 'Alliance: Org A', key_hash: 'hb', revoked_at: null, revoked_by: null },
    ];
    h.state.rows.trusted_intel_feeds = [
        { id: 'feed-a', organization_id: ORG_A, label: 'Alliance: Org B', url: 'https://org-b.myrsi.org/api/query?target=feed', api_key: 'enc:kb' },
        { id: 'feed-b', organization_id: ORG_B, label: 'Alliance: Org A', url: 'https://org-a.myrsi.org/api/query?target=feed', api_key: 'enc:ka' },
    ];
    h.state.rows.org_alliances = [{
        id: ALLIANCE, org_a_id: ORG_A, org_b_id: ORG_B, type, status: 'Active',
        initiated_by: ORG_A,
        org_a_api_key_id: 'key-a', org_b_api_key_id: 'key-b',
        org_a_feed_id: 'feed-a', org_b_feed_id: 'feed-b',
    }];
}

const alliance = () => h.state.rows.org_alliances[0];
const keys = () => h.state.rows.api_keys;
const feeds = () => h.state.rows.trusted_intel_feeds;
const keyById = (id: string) => keys().find(k => k.id === id);

beforeEach(seedBase);

describe('provisioning follows the standing', () => {
    it('accepting an Alliance mints both keys, both feeds, and records all four ids', async () => {
        seedPending('Alliance');
        await respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR);

        expect(keys()).toHaveLength(2);
        expect(feeds()).toHaveLength(2);
        expect(alliance().status).toBe('Active');
        for (const col of ['org_a_api_key_id', 'org_b_api_key_id', 'org_a_feed_id', 'org_b_feed_id']) {
            expect(alliance()[col], `${col} must be recorded`).toBeTruthy();
        }
    });

    it('each org gets a key of its own, and each feed points at the OTHER org', async () => {
        seedPending('Alliance');
        h.state.rows.settings = [ORG_A, ORG_B].map((org) => ({ organization_id: org, key: 'systemConfig', value: { appUrl: `https://${org === ORG_A ? 'org-a' : 'org-b'}.myrsi.org` } }));
        await respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR);

        expect(keys().map(k => k.organization_id).sort()).toEqual([ORG_A, ORG_B].sort());
        const feedA = feeds().find(f => f.organization_id === ORG_A);
        const feedB = feeds().find(f => f.organization_id === ORG_B);
        expect(String(feedA?.url)).toContain('org-b');
        expect(String(feedB?.url)).toContain('org-a');
    });

    it('stores the partner key encrypted at rest, never raw', async () => {
        seedPending('Alliance');
        await respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR);

        for (const f of feeds()) {
            expect(String(f.api_key).startsWith('enc:'), 'partner key must be encrypted').toBe(true);
        }
    });

    it.each(['Rivalry', 'Neutral'])('accepting a %s standing federates NOTHING', async (type) => {
        seedPending(type);
        await respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR);

        expect(keys(), `${type} must not mint an api key`).toHaveLength(0);
        expect(feeds(), `${type} must not mint a feed`).toHaveLength(0);
        expect(alliance().status).toBe('Active');
        expect(alliance().org_a_api_key_id).toBeNull();
        expect(alliance().org_b_api_key_id).toBeNull();
    });

    it('a failed key insert aborts the accept instead of marking it Active', async () => {
        seedPending('Alliance');
        h.state.failOn = { table: 'api_keys', verb: 'insert' };

        await expect(respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR)).rejects.toThrow();
        expect(alliance().status, 'must not go Active on a failed provision').toBe('Pending');
        expect(feeds(), 'no feed may hold a key that was never persisted').toHaveLength(0);
    });
});

describe('dissolve withdraws the credentials', () => {
    it('SOFT-revokes both keys — the rows survive with revoked_at set', async () => {
        seedProvisioned('Alliance');
        await dissolveAlliance(ALLIANCE, ORG_A, ACTOR);

        expect(keys(), 'revocation must not destroy the trail').toHaveLength(2);
        expect(keyById('key-a')?.revoked_at).toBeTruthy();
        expect(keyById('key-b')?.revoked_at).toBeTruthy();
    });

    it("revokes the PARTNER's key, not just the caller's", async () => {
        // The trap: revokeApiKey scopes by organization_id and an UPDATE matching
        // zero rows raises no error, so passing the acting org for both sides would
        // leave the partner's key live while reporting success.
        seedProvisioned('Alliance');
        await dissolveAlliance(ALLIANCE, ORG_A, ACTOR);

        expect(keyById('key-b')?.revoked_at, "org B's key must be revoked when org A dissolves").toBeTruthy();
    });

    it("stamps revoked_by only on the acting org's own key", async () => {
        seedProvisioned('Alliance');
        await dissolveAlliance(ALLIANCE, ORG_A, ACTOR);

        expect(keyById('key-a')?.revoked_by).toBe(ACTOR);
        expect(keyById('key-b')?.revoked_by ?? null, "must not smear an identity across the tenant boundary").toBeNull();
    });

    it('clears the four references and removes both polling configs', async () => {
        seedProvisioned('Alliance');
        await dissolveAlliance(ALLIANCE, ORG_A, ACTOR);

        expect(feeds()).toHaveLength(0);
        expect(alliance().org_a_api_key_id).toBeNull();
        expect(alliance().org_b_api_key_id).toBeNull();
        expect(alliance().org_a_feed_id).toBeNull();
        expect(alliance().org_b_feed_id).toBeNull();
        expect(alliance().status).toBe('Dissolved');
    });

    it('does NOT mark the alliance Dissolved if a key cannot be revoked', async () => {
        seedProvisioned('Alliance');
        h.state.failOn = { table: 'api_keys', verb: 'update' };

        await expect(dissolveAlliance(ALLIANCE, ORG_A, ACTOR)).rejects.toThrow();
        expect(alliance().status, 'a dissolve that could not withdraw access must not report success').toBe('Active');
    });

    it('leaves the references intact when withdrawal fails, so a retry can complete it', async () => {
        // Clearing the refs before revoking would erase the only record of WHICH
        // credentials to withdraw — stranding a live key permanently.
        seedProvisioned('Alliance');
        h.state.failOn = { table: 'api_keys', verb: 'update' };
        await expect(dissolveAlliance(ALLIANCE, ORG_A, ACTOR)).rejects.toThrow();

        expect(alliance().org_a_api_key_id, 'refs must survive a failed withdrawal').toBe('key-a');

        await dissolveAlliance(ALLIANCE, ORG_A, ACTOR);
        expect(keyById('key-a')?.revoked_at).toBeTruthy();
        expect(keyById('key-b')?.revoked_at).toBeTruthy();
        expect(alliance().status).toBe('Dissolved');
    });

    it('is idempotent — dissolving a credential-less alliance does not throw', async () => {
        seedBase();
        h.state.rows.org_alliances = [{
            id: ALLIANCE, org_a_id: ORG_A, org_b_id: ORG_B, type: 'Neutral', status: 'Active',
            initiated_by: ORG_A, ...NO_REFS,
        }];
        await expect(dissolveAlliance(ALLIANCE, ORG_A, ACTOR)).resolves.toBeUndefined();
        expect(alliance().status).toBe('Dissolved');
    });
});

describe('reclassification moves the access, not just the label', () => {
    it.each(['Rivalry', 'Neutral'])('Alliance → %s withdraws the federation', async (type) => {
        seedProvisioned('Alliance');
        await updateAllianceType(ALLIANCE, ORG_A, type, ACTOR);

        expect(alliance().type).toBe(type);
        expect(keyById('key-a')?.revoked_at, 'reclassifying away from Alliance must revoke').toBeTruthy();
        expect(keyById('key-b')?.revoked_at).toBeTruthy();
        expect(feeds()).toHaveLength(0);
        expect(alliance().org_a_api_key_id).toBeNull();
    });

    it('Rivalry → Alliance provisions the federation that was never minted', async () => {
        seedBase();
        h.state.rows.org_alliances = [{
            id: ALLIANCE, org_a_id: ORG_A, org_b_id: ORG_B, type: 'Rivalry', status: 'Active',
            initiated_by: ORG_A, ...NO_REFS,
        }];

        await updateAllianceType(ALLIANCE, ORG_A, 'Alliance', ACTOR);
        expect(keys(), 'asking mints nothing').toHaveLength(0);
        await agreeToBecomeAllies(ALLIANCE, ORG_B, ACTOR);

        expect(alliance().type).toBe('Alliance');
        expect(keys()).toHaveLength(2);
        expect(feeds()).toHaveLength(2);
        expect(alliance().org_a_api_key_id).toBeTruthy();
        expect(alliance().org_b_feed_id).toBeTruthy();
    });

    it('reconciles a legacy non-Alliance row that still carries credentials', async () => {
        // Rows provisioned under the old always-provision behaviour: Rivalry WITH
        // live credentials. Any reclassification away from Alliance must clean them
        // up, which a transition-handler keyed on "was Alliance" would miss.
        seedProvisioned('Rivalry');
        await updateAllianceType(ALLIANCE, ORG_A, 'Neutral', ACTOR);

        expect(keyById('key-a')?.revoked_at, 'legacy Rivalry credentials must be withdrawn').toBeTruthy();
        expect(keyById('key-b')?.revoked_at).toBeTruthy();
        expect(feeds()).toHaveLength(0);
    });

    it('does not double-mint when a legacy row already carries credentials', async () => {
        seedProvisioned('Neutral');
        await updateAllianceType(ALLIANCE, ORG_A, 'Alliance', ACTOR);
        await agreeToBecomeAllies(ALLIANCE, ORG_B, ACTOR);

        expect(alliance().type).toBe('Alliance');
        expect(keys(), 'existing credentials must be reused, not orphaned by a second pair').toHaveLength(2);
        expect(alliance().org_a_api_key_id).toBe('key-a');
    });
});

// =============================================================================
// =============================================================================
// All three were INTRODUCED by that fix, and all three were asserted to be
// impossible by a comment shipped alongside them. Order of writes is why:
// keyA, keyB, feedA (which PERSISTS keyB), feedB — so a throw part-way is not
// inert, it is a live one-way federation with nothing pointing at it.

describe('a partial provision is unwound, not abandoned', () => {
    it('rolls back when the SECOND feed insert fails — no live credential survives', async () => {
        seedPending('Alliance');
        h.state.failOn = { table: 'trusted_intel_feeds', verb: 'insert', nth: 2 };

        await expect(respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR)).rejects.toThrow();

        expect(feeds(), 'the first feed row must not survive the failure').toHaveLength(0);
        expect(keys().filter(k => !k.revoked_at), 'no key may be left live').toHaveLength(0);
        expect(alliance().status).toBe('Pending');
        expect(alliance().org_a_api_key_id).toBeNull();
    });

    it('rolls back when the reference-recording write fails', async () => {
        // Until the four ids land on the alliance row the credentials are live but
        // anonymous.
        seedPending('Alliance');
        h.state.failOn = { table: 'org_alliances', verb: 'update' };

        await expect(respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR)).rejects.toThrow();

        expect(feeds()).toHaveLength(0);
        expect(keys().filter(k => !k.revoked_at)).toHaveLength(0);
        expect(alliance().status, 'must not be left Active with unrecorded credentials').toBe('Pending');
    });
});

describe('agreeing to become allies commits nothing it cannot record', () => {
    it('leaves the type UNCHANGED when provisioning fails, so a retry can still run', async () => {
        // Writing the type first would make the failure permanent: a retry would find an
        // Alliance with no ask left to agree to, and a later reclassify to Rivalry would
        // find no refs and withdraw nothing.
        seedBase();
        h.state.rows.org_alliances = [{
            id: ALLIANCE, org_a_id: ORG_A, org_b_id: ORG_B, type: 'Rivalry', status: 'Active',
            initiated_by: ORG_A, ...NO_REFS,
        }];
        await updateAllianceType(ALLIANCE, ORG_A, 'Alliance', ACTOR);
        h.state.failOn = { table: 'api_keys', verb: 'insert' };

        await expect(agreeToBecomeAllies(ALLIANCE, ORG_B, ACTOR)).rejects.toThrow('Failed to provision');
        expect(alliance().type, 'the standing must not move without its credentials').toBe('Rivalry');

        h.state.failOn = null;
        await agreeToBecomeAllies(ALLIANCE, ORG_B, ACTOR);
        expect(alliance().type).toBe('Alliance');
        expect(keys()).toHaveLength(2);
        expect(alliance().org_a_api_key_id, 'the retry must actually provision').toBeTruthy();
    });

    it('rolls back the new credentials if the combined type+refs write fails', async () => {
        seedBase();
        h.state.rows.org_alliances = [{
            id: ALLIANCE, org_a_id: ORG_A, org_b_id: ORG_B, type: 'Neutral', status: 'Active',
            initiated_by: ORG_A, ...NO_REFS,
        }];
        await updateAllianceType(ALLIANCE, ORG_A, 'Alliance', ACTOR);
        h.state.calls = {};
        h.state.failOn = { table: 'org_alliances', verb: 'update' };

        await expect(agreeToBecomeAllies(ALLIANCE, ORG_B, ACTOR)).rejects.toThrow('Failed to update alliance type');
        expect(keys(), 'it minted, and unwound').toHaveLength(2);
        expect(alliance().type).toBe('Neutral');
        expect(feeds()).toHaveLength(0);
        expect(keys().filter(k => !k.revoked_at), 'no orphan credential may outlive the failed write').toHaveLength(0);
    });
});

describe('withdrawal keeps the references until the feeds are actually gone', () => {
    it('leaves the references intact when a feed delete fails, so a retry completes it', async () => {
        seedProvisioned('Alliance');
        h.state.failOn = { table: 'trusted_intel_feeds', verb: 'delete' };

        await expect(dissolveAlliance(ALLIANCE, ORG_A, ACTOR)).rejects.toThrow();
        expect(alliance().org_a_feed_id, 'refs must survive so the retry can find the rows').toBe('feed-a');
        expect(alliance().status).toBe('Active');

        await dissolveAlliance(ALLIANCE, ORG_A, ACTOR);
        expect(feeds()).toHaveLength(0);
        expect(alliance().status).toBe('Dissolved');
    });

    it("clears the references and retries when org_alliances' own FK blocks the delete", async () => {
        seedProvisioned('Alliance');
        h.state.failOn = { table: 'trusted_intel_feeds', verb: 'delete', code: '23503' };

        await dissolveAlliance(ALLIANCE, ORG_A, ACTOR);

        expect(feeds(), 'the FK fallback must clear the refs and complete the delete').toHaveLength(0);
        expect(alliance().org_a_feed_id).toBeNull();
        expect(alliance().status).toBe('Dissolved');
    });

    it('strips the credential and keeps the row when imported intel still references the feed', async () => {
        // intel_reports.source_feed_id and warrants.source_feed_id also point at these
        // rows. If those restrict, the delete can NEVER succeed — and refusing the
        // dissolve would mean an alliance that was actually used can never be ended.
        seedProvisioned('Alliance');
        // Every delete of either feed is refused: each feed's own, and the one more try each gets after the references clear.
        h.state.failOn = { table: 'trusted_intel_feeds', verb: 'delete', code: '23503', times: 4 };

        await dissolveAlliance(ALLIANCE, ORG_A, ACTOR);

        expect(feeds(), 'the provenance rows are kept').toHaveLength(2);
        for (const f of feeds()) {
            // Blanked, not nulled: the column is NOT NULL, so a null write raises 23502.
            expect(f.api_key, 'no credential may be left at rest on a dead poller').toBe('');
        }
        expect(keyById('key-a')?.revoked_at, 'the keys are revoked regardless').toBeTruthy();
        expect(keyById('key-b')?.revoked_at).toBeTruthy();
        expect(alliance().status, 'a used alliance must still be dissolvable').toBe('Dissolved');
    });
});

// ---------------------------------------------------------------------------
// The feed URL is built from stored config, so it is validated on READ
// ---------------------------------------------------------------------------
// systemConfig.appUrl became the partner's poll target here. updateSystemConfig
// now validates it on the way IN, but every value written before that fix is
// still in `settings` exactly as an operator typed it — and this is the more
// dangerous of its two consumers, because the URL is handed to ANOTHER org's
// server, which then polls it on a schedule with a live bearer credential.
// safeShardFetch would refuse the request at the far end, but only if the partner
// is running a build that has it.
describe('the provisioned feed URL is validated, not trusted', () => {
    const setting = (org: string, appUrl: unknown) =>
        ({ organization_id: org, key: 'systemConfig', value: { appUrl } });

    it('uses a valid stored appUrl as the address a partner reads from', async () => {
        seedPending('Alliance');
        h.state.rows.settings = [setting(ORG_A, 'https://ops.org-a.example')];
        await respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR);

        // Org B polls org A's feed.
        const feedB = feeds().find(f => f.organization_id === ORG_B)!;
        expect(feedB.url).toBe('https://ops.org-a.example/api/query?target=feed');
    });

    for (const [label, poisoned] of [
        ['a metadata-service address', 'http://169.254.169.254/latest/meta-data'],
        ['a private-range address', 'https://10.0.0.5'],
        ['a loopback address', 'https://localhost:3000'],
        ['a javascript: URL', 'javascript:alert(1)'],
        ['plaintext http', 'http://org-a.myrsi.org'],
    ] as const) {
        it(`never hands out ${label}`, async () => {
            seedPending('Alliance');
            h.state.rows.settings = [setting(ORG_A, poisoned)];
            await respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR);

            const feedB = feeds().find(f => f.organization_id === ORG_B)!;
            expect(String(feedB.url)).not.toContain(poisoned);
            expect(String(feedB.url)).not.toMatch(/^(?:http:|javascript:)|169\.254|10\.0\.0\.5|localhost/);
        });
    }

    it('does not double the slash when the stored value ends in one', async () => {
        // The write path strips trailing slashes; a pre-fix row need not have. A
        // doubled slash is not a security bug, but it is a broken feed.
        seedPending('Alliance');
        h.state.rows.settings = [setting(ORG_A, 'https://ops.org-a.example/')];
        await respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR);

        const feedB = feeds().find(f => f.organization_id === ORG_B)!;
        expect(feedB.url).toBe('https://ops.org-a.example/api/query?target=feed');
    });
});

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

    it('a face field sent to Our face is refused in words, nothing written', async () => {
        const before = JSON.stringify(h.state.rows.org_directory_profiles);
        await expect(upsertOrgDirectoryProfile({ displayName: 'N'.repeat(5000) } as never, ORG_A)).rejects.toThrow(FACE_KEYS_WORDS);
        expect(JSON.stringify(h.state.rows.org_directory_profiles)).toBe(before);
    });

    it("the bounded name is what reaches the PARTNER's key and feed labels", async () => {
        // The reason the bound lives in the copy: this string leaves the tenant.
        seedPending('Alliance');
        h.state.rows.org_directory_profiles = [
            { organization_id: ORG_A, display_name: directoryCopyOf(identityOf({ name: 'N'.repeat(5000) }, {})).display_name },
            { organization_id: ORG_B, display_name: 'Org B' },
        ];
        await respondToAllianceRequest(ALLIANCE, ORG_B, true, ACTOR);

        for (const row of [...keys(), ...feeds()]) {
            expect(String(row.label).length).toBeLessThanOrEqual(80 + 'Alliance: '.length);
        }
    });
});
