import { describe, it, expect, beforeAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { PLATFORM_TABLES } from './fixtures/platformTables';

// Cross-org RLS smoke test. The application layer enforces tenant isolation
// at api/services.ts:740-755 (TENANT ISOLATION CHECK), but the database
// itself should refuse cross-org reads even if that check is bypassed —
// otherwise the multi-tenant story has no defense in depth. This test
// connects as the ANON role (no authenticated user) and verifies that
// reads against org-scoped tables either return zero rows or an
// RLS-denial error.
//
// SKIPPED by default — only runs when explicitly opted in via
// RLS_TEST_LIVE=1, because it requires a reachable Supabase instance
// with seeded data. Intended to run against staging during deploy
// verification, not in unit-test CI against mocks.
//
// The boundary that holds when Express is bypassed entirely and the browser
// talks to PostgREST with the published anon key; had no automated verification
// ANYWHERE, and nothing tied this file to a moment when a human would think to
// run it. The runbook the operator is already following tells them to run it,
// against the database they have just changed. Keep those two in step.
//
// IT NEEDS A POSITIVE CONTROL, and this is the part that was missing. "anon read zero
// rows" is the same observation whether RLS is holding the line or the table is simply
// EMPTY — and an operator pointing this at a fresh staging project, which is exactly
// the moment the runbook asks them to run it, gets a green suite that probed nothing.
// So each table is first counted with the SERVICE-ROLE key (which bypasses RLS): if it
// holds no rows, the anon assertion cannot mean anything and the test FAILS as
// inconclusive rather than passing. A run that proves nothing must not look like a
// run that proves something.
//
// For the same reason a bare error is no longer accepted as a refusal. `42P01`
// (relation does not exist) and transport failures are inconclusive, not denials.
//
// AND THE ANON KEY MUST BE PROVEN LIVE, which is the same failure one level up again.
// The loop below scores an anon-side error as "the boundary refused me". An invalid,
// rotated, truncated or wrong-project anon key is rejected at the API-KEY GATE, before
// PostgREST evaluates a single policy — and the service-role control still succeeds,
// because it uses a different key. Every table then "passes" while RLS could be off on
// all of them. So one preflight proves the anon key authenticates, and a 401 anywhere in
// the loop is an inconclusive run rather than a denial. The runbook sits inside the
// legacy-JWT -> sb_publishable_ migration window, which is exactly when a stale anon key
// is most likely.
//
// To run: $env:SUPABASE_URL = "https://your-project.supabase.co"
// $env:SUPABASE_ANON_KEY = "your-anon-key"
// $env:SUPABASE_SERVICE_ROLE_KEY = "your-service-role-key" npm run
// test:rls
//
// bash/zsh:
//   SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_SERVICE_ROLE_KEY=... npm run test:rls
//
// Add tables for the run with RLS_TEST_TABLES="a,b,c" (the default list is below).
//
// The write half issues UPDATE statements against the database it is pointed at. They are
// filtered to match zero rows even when fully authorised (see the write test), so nothing
// is mutated — but set RLS_TEST_SKIP_WRITES=1 to run the read half alone if you would
// rather issue no DML at all.

const RLS_TEST_LIVE = process.env.RLS_TEST_LIVE === '1';
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
// The default list is the highest-consequence tenant tables, plus the two this
// deployment's DDL touched — a ballot table whose whole point is secrecy, and the
// listings the warehouse unwind rewrites. A table added here costs one query.
const RLS_TEST_TABLES = (process.env.RLS_TEST_TABLES
    || 'users,service_requests,operations,warrants,intel_reports,government_election_votes,marketplace_listings')
    .split(',')
    .map(t => t.trim())
    .filter(Boolean);

// tests/setup.ts fills SUPABASE_SERVICE_ROLE_KEY with a stub via `??=` before this
// module body runs, so an ABSENT key arrives here as a present-but-useless string.
// The "refuse to run without a positive control" guard below therefore could never
// fire: `service` was non-null either way, and a missing key surfaced one assertion
// later as an opaque auth error on the control query. Treat the stub as the absence
// it stands for.
const SERVICE_KEY_STUB = 'test-service-role-key';
const rawServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_SERVICE_ROLE_KEY = rawServiceKey === SERVICE_KEY_STUB ? undefined : rawServiceKey;
const live = RLS_TEST_LIVE && !!SUPABASE_URL && !!SUPABASE_ANON_KEY && SUPABASE_URL !== 'http://localhost:54321';

/**
 * The write probe filters on this in BOTH `id` and `organization_id`, so it can never
 * match a real row. See the write test for why that matters more than it looks.
 */
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * Sentinels for the write probe's `id` filter, tried in order until one is accepted.
 *
 * THE FILTER LITERAL MUST TYPE-CHECK OR THE PROBE NEVER REACHES THE BOUNDARY IT IS
 * TESTING. Postgres coerces it at parse-analyze, which happens BEFORE the executor
 * checks table privileges, so on a table whose `id` is an integer the nil-UUID filter
 * is rejected with `22P02` (invalid input syntax for type integer) and no grant or
 * policy is ever consulted. `users` is exactly that table, and the first live run of
 * the write half reported it unverified — six uuid/varchar-keyed siblings passed while
 * the highest-consequence table in the list had never been asked the question. No unit
 * test could have shown this; only a run against a real schema.
 *
 * BOTH VALUES REMAIN UNMATCHABLE, which is what keeps this side-effect-free against
 * production: `-1` cannot come from a sequence that starts at 1, the nil UUID is not a
 * value this application generates, and either way the ANDed `organization_id` filter
 * is the nil UUID too, so the row would have to hold BOTH sentinels at once.
 *
 * A key type outside this list fails the probe as unposed rather than passing it.
 */
const ID_SENTINELS: Array<string | number> = [NIL_UUID, -1];

/**
 * Tables with no `id` column: keyed by their org (one row per org), or by another key while still
 * carrying `organization_id`. The probes select and filter on `organization_id` instead of `id`;
 * everywhere else it is `id`. The write probe stays zero-match on these (no org holds the nil uuid).
 * A table left out of this map that has no `id` still fails as unposed (42703: Postgres resolves the
 * column before it checks a privilege), never as a pass.
 */
const ORG_KEYED_TABLES: ReadonlySet<string> = new Set([
    'office_grant_policy',
    'government_clock', // organization_id is the primary key
    'member_profiles',
    'eam_recipients', // PRIMARY KEY (eam_id, user_id), organization_id NOT NULL
    'comms_voice_leases',
    'org_setup_answers',
    'operation_intents', // PRIMARY KEY (operation_id, user_id), organization_id NOT NULL
    'intel_clock',
    'org_released_subscriptions',
    'intel_standings',
    'intel_task_takers', // PRIMARY KEY (task_id, user_id), organization_id NOT NULL
    'intel_watch', // PRIMARY KEY (subject_id, user_id), organization_id NOT NULL
    'warrant_limiting_markers', // PRIMARY KEY (warrant_id, marker_id), organization_id NOT NULL
    'hr_settings', // organization_id is the primary key
    'wiki_page_sections',
    'wiki_page_marks', // PRIMARY KEY (page_id, user_id, kind), organization_id NOT NULL
    'wiki_page_contributors', // PRIMARY KEY (page_id, user_id), organization_id NOT NULL
    'wiki_path_progress', // PRIMARY KEY (user_id, path_page_id, step_page_id), organization_id NOT NULL
    'wiki_page_edit_claims', // PRIMARY KEY (page_id, user_id), organization_id NOT NULL
    'alliance_member_lines',
    'alliance_partner_clients',
    'alliance_shared_certifications',
    'alliance_term_pages', // PRIMARY KEY (term_id, page_id), organization_id NOT NULL
    'alliance_term_stockrooms', // PRIMARY KEY (term_id, location_id), organization_id NOT NULL
    'diplomatic_conversation_claims',
    'diplomatic_reads', // PRIMARY KEY (organization_id, conversation_id, user_id)
    'operation_guest_certifications',
    'fleet_diagram_editors', // PRIMARY KEY (organization_id, diagram_id, user_id)
    'government_election_count_seen', // PRIMARY KEY (organization_id, election_id, user_id)
    'notification_preferences',
    'notification_digest_subscriptions',
    'support_voices', // PRIMARY KEY (thread_id, organization_id, user_id)
    'help_answer_marks', // PRIMARY KEY (organization_id, user_id, answer_id, build)
    'org_event_answers', // PRIMARY KEY (event_id, user_id), organization_id NOT NULL
    'comms_discord_links',
    'comms_discord_voice',
    'operation_comms_record',
    'bot_interaction_claims',
]);
const keyColumnOf = (table: string): string => (ORG_KEYED_TABLES.has(table) ? 'organization_id' : 'id');
/**
 * Tables with no `organization_id` (the named exemptions, tests/fixtures/platformTables.ts). The read probe is the usual
 * one; the write probe names their key alone, zero-match on the nil uuid, since a column it names that is not there fails as unposed.
 */
const ID_ONLY_TABLES: ReadonlySet<string> = new Set(PLATFORM_TABLES);

/** Escape hatch for an operator who would rather not issue any write at all. */
const SKIP_WRITES = process.env.RLS_TEST_SKIP_WRITES === '1';

/** Postgres/PostgREST codes that mean "the probe never happened", not "you were refused". */
const INCONCLUSIVE_CODES = new Set([
    '42P01', // undefined_table — the table is not there, so nothing was tested
    'PGRST205', // PostgREST: table not found in the schema cache
    'PGRST202',
]);

describe.skipIf(!live)('RLS cross-org smoke', () => {
    // `createClient` runs lazily — describe.skipIf still evaluates the body
    // to collect test declarations, but beforeAll is skipped along with the
    // tests, so the client only initialises when the suite actually runs.
    let anon: SupabaseClient;
    let service: SupabaseClient | null = null;
    beforeAll(() => {
        anon = createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!);
        service = SUPABASE_SERVICE_ROLE_KEY ? createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY) : null;
    });

    it('probes at least one table', () => {
        // A separator-only RLS_TEST_TABLES (",", ", ,", a whitespace line in .env.rls)
        // parses to an empty list, the probe loop declares no tests, and the run reports
        // green having never contacted the database. The degradation guard cannot see it:
        // that one asserts the suite was CONFIGURED to run, not that anything RAN.
        expect(
            RLS_TEST_TABLES.length,
            `RLS_TEST_TABLES parsed to an empty list from '${process.env.RLS_TEST_TABLES ?? ''}' — ` +
            'zero tables would be probed and the run would pass having verified nothing',
        ).toBeGreaterThan(0);
    });

    it('has the service-role key it needs to tell an empty table from a working policy', () => {
        // Without it every assertion below is "anon saw nothing", which is also what a
        // fresh project looks like. Refuse to run rather than report a green suite that
        // proved nothing — the failure mode this whole file exists to rule out, one
        // level up.
        expect(
            service,
            'set SUPABASE_SERVICE_ROLE_KEY: without it this suite cannot distinguish RLS ' +
            'holding from a database with no rows in it, and would pass either way',
        ).not.toBeNull();
    });

    /** Ground truth for "is there anything here to leak", via the RLS-bypassing key. */
    const controlCount = async (table: string) => {
        const { count, error } = await service!.from(table).select(keyColumnOf(table), { count: 'exact', head: true });
        return { count: count ?? 0, error };
    };

    for (const table of RLS_TEST_TABLES) {
        it(`anon role cannot read rows from ${table}`, async () => {
            // ANON FIRST, and the ordering is the point. The positive control used to run
            // ahead of this and hard-fail on an empty table, which let emptiness veto a
            // result the probe had already earned: `government_election_votes` holds no
            // ballots until an election runs, so the secrecy-critical table in the list was
            // the one table reported as unverifiable. But "the database REFUSED to answer"
            // is conclusive whether or not there were rows behind the refusal — a table
            // with no anon grant is proven shut while empty. Emptiness only undermines the
            // OTHER outcome, where anon was allowed to ask and got nothing back. So probe
            // first, then bring in the control only for the outcome that actually needs it.
            const { data, error, status } = await anon
                .from(table)
                .select(keyColumnOf(table), { head: false, count: 'exact' })
                .limit(5);

            if (error) {
                const code = error.code ?? '';
                const message = error.message ?? '';

                // A grant-level refusal needs no corroboration. THE SIGNAL IS THE SQLSTATE,
                // NOT THE HTTP STATUS: PostgREST answers 42501 with HTTP 401, so a real
                // Postgres "permission denied for table/function …" and a Supabase
                // "Invalid API key" arrive with the same status and mean opposite things.
                // Keying on 401 marked every genuine denial as an unauthenticated probe.
                if (code === '42501' || /permission denied for (table|function|relation|view|schema|sequence)\b/i.test(message)) return;

                // An API-key rejection carries no SQLSTATE and Supabase's own wording. This
                // is the false green the allowlist exists for: a rotated, truncated or
                // wrong-project anon key is refused before any policy runs, and without this
                // every table would score that refusal as proof the boundary held.
                if (!code || /invalid api key|no api key|jwt/i.test(message)) {
                    throw new Error(
                        `${table}: anon was refused with '${message}' (HTTP ${status}, no SQLSTATE) — ` +
                        'that is the API key failing, not RLS refusing it. Check SUPABASE_ANON_KEY ' +
                        'is the current publishable key for THIS project. Nothing is verified.',
                    );
                }

                // Anything else is ambiguous on its own: '42P01'/'PGRST205' says the probe
                // never reached a real table, which is ALSO what a table anon cannot see at
                // all looks like. The service-role key is what tells those apart — if it
                // can read the table, the table exists and anon simply cannot reach it,
                // which is a denial and the strongest one available.
                if (INCONCLUSIVE_CODES.has(error.code ?? '')) {
                    const control = await controlCount(table);
                    expect(
                        control.error,
                        `${table}: anon got '${error.code}' (${error.message}) and service-role ` +
                        `also failed (${control.error?.code ?? ''} ${control.error?.message ?? ''}) — ` +
                        'the table is not there, so nothing was tested',
                    ).toBeNull();
                    return; // exists for service-role, unreachable for anon => denied
                }

                throw new Error(
                    `${table}: anon got '${error.code}' (${error.message}) — that is the probe ` +
                    'failing in a way this suite does not recognise, not RLS refusing it',
                );
            }

            // No error: anon was permitted to run the query and the policy filtered it.
            // Zero rows only means something if there were rows to withhold.
            expect(
                data,
                `anon role read ${data?.length ?? 0} rows from ${table} — RLS is OFF or misconfigured`,
            ).toEqual([]);

            const control = await controlCount(table);
            expect(
                control.error,
                `service-role could not read ${table} (${control.error?.code ?? ''} ${control.error?.message ?? ''}) — ` +
                'so "anon saw nothing" cannot be corroborated',
            ).toBeNull();
            expect(
                control.count,
                `${table} is EMPTY and anon was allowed to query it, so "anon sees nothing" proves ` +
                'nothing. Point this at a seeded database, or drop the table from RLS_TEST_TABLES.',
            ).toBeGreaterThan(0);
        });

        it.skipIf(SKIP_WRITES)(`anon role cannot write to ${table}`, async () => {
            // THE WRITE HALF OF RULE 5. The reads above say nothing about it: the
            // baseline's grant loop revoked SELECT only for years, so standing
            // INSERT/UPDATE/DELETE grants survived and the write boundary rested on the
            // deny_all policy alone. A SELECT-only probe reports green through all of it.
            //
            // SCOPE LIMIT, so a green run is not over-read. THIS PROBES `anon` ONLY. The
            // claim this test earns is "anon cannot write", NOT "no client role can write".
            //
            // UPDATED.
            //
            // This suite only ever opens an `anon` client, so it cannot observe the
            // `authenticated` role at all — and note that the read assertion below accepts
            // "no error, data === []" as a pass, which for `authenticated` is EXACTLY the
            // pre-fix state (HTTP 200, empty array, grant intact). Parameterising this file
            // by role and reusing these assertions verbatim would therefore score the old gap
            // as GREEN on every table. An `authenticated` leg must accept only `42501` on the
            // revoked set; an empty 200 is a FAILURE there, not a pass. That is its own
            // change.
            //
            // SIDE-EFFECT-FREE BY CONSTRUCTION, which is not negotiable because this runs
            // against production. The UPDATE is filtered on id = nil-uuid AND
            // organization_id = nil-uuid, so it matches zero rows even when fully
            // authorised — the only row it could touch is one holding the all-zeros UUID
            // in BOTH columns, which is not a row this application creates. INSERT was
            // rejected as the probe shape for exactly this reason: an authorised INSERT
            // writes, and "it would have failed a constraint" is not a guarantee.
            const poseWrite = (idSentinel: string | number) => anon
                .from(table)
                .update({ organization_id: NIL_UUID })
                .eq('id', idSentinel)
                .eq('organization_id', NIL_UUID);
            // An org-keyed table has no `id`: the nil-uuid org filter alone is the zero-match
            // guard (no organisation holds the all-zeros uuid), so the UPDATE still touches
            // nothing even when authorised.
            const poseOrgKeyedWrite = () => anon
                .from(table)
                .update({ organization_id: NIL_UUID })
                .eq('organization_id', NIL_UUID);
            // A platform table has no `organization_id`: the nil uuid on its key is the zero-match guard.
            const poseIdOnlyWrite = () => anon
                .from(table)
                .update({ [keyColumnOf(table)]: NIL_UUID })
                .eq(keyColumnOf(table), NIL_UUID);

            // Walk the sentinels until one type-checks. `22P02` is the parser refusing the
            // literal, not the database refusing the caller — see ID_SENTINELS. Anything
            // else is an answer about the boundary, so stop and read it.
            let result = ORG_KEYED_TABLES.has(table) ? await poseOrgKeyedWrite()
                : ID_ONLY_TABLES.has(table) ? await poseIdOnlyWrite()
                : await poseWrite(ID_SENTINELS[0]);
            for (const idSentinel of ORG_KEYED_TABLES.has(table) || ID_ONLY_TABLES.has(table) ? [] : ID_SENTINELS.slice(1)) {
                if (result.error?.code !== '22P02') break;
                result = await poseWrite(idSentinel);
            }
            const { error, status } = result;

            if (error) {
                const code = error.code ?? '';
                const message = error.message ?? '';

                // Denied at the grant, at the policy, or at get_org_id. All conclusive.
                if (code === '42501' || /permission denied for (table|function|relation|view|schema|sequence)\b/i.test(message)) return;

                // The probe could not be posed — every sentinel was rejected by the type
                // parser before Postgres reached the privilege check, so this table's key
                // type is one ID_SENTINELS does not cover. Unverified, not denied.
                if (code === '22P02') {
                    throw new Error(
                        `${table}: the write probe could not be posed ('${code}' ${message}) — the ` +
                        'literal was rejected at parse time, before any grant or policy was consulted. ' +
                        "If the message names `id`, add a value matching this table's key type to " +
                        'ID_SENTINELS; if it names `organization_id`, this table does not take a uuid ' +
                        'there and the probe shape needs adjusting. Either way this is not a denial.',
                    );
                }

                // The probe could not be posed — a missing column proves nothing either way.
                if (code === '42703' || code === 'PGRST204') {
                    throw new Error(
                        `${table}: the write probe could not be posed ('${code}' ${message}) — it assumes ` +
                        'an `id` and an `organization_id` column (or `organization_id` alone for a table in ' +
                        'ORG_KEYED_TABLES). Add the table there if it is keyed by its org; either way this ' +
                        'is not a denial.',
                    );
                }

                throw new Error(
                    `${table}: anon write refused with '${code || '(no SQLSTATE)'}' (${message}, HTTP ${status}) — ` +
                    'not a recognised grant/policy denial, so the write boundary is unverified.',
                );
            }

            // No error means the UPDATE was AUTHORISED and simply matched nothing.
            throw new Error(
                `anon was permitted to UPDATE ${table} (HTTP ${status}, no error). It matched zero rows so ` +
                'nothing changed, but the grant is there: run v16-upgrade.sql. ' +
                'Rule 5 wants a deny_all policy AND a grant REVOKE, and this is the REVOKE missing.',
            );
        });
    }
});

// Always-on assertion: the suite itself loads (i.e. the file compiles and
// the createClient call doesn't blow up on import). Prevents bit-rot when
// nobody runs the live suite for a while.
describe('RLS test scaffold', () => {
    it('loads', () => {
        expect(typeof createClient).toBe('function');
    });

    // The failure this whole file guards against, one level up again: an operator who
    // asked for a live run and got a skip sees a green suite with one passing test,
    // which is indistinguishable from a run that probed the database and found it
    // sound. `npm run test:rls` now refuses to start when a variable is missing, but
    // that only covers the path through the runner — set RLS_TEST_LIVE by hand and
    // the gate below is the one that catches it. Never report skipped as passed.
    it('does not let an opted-in run degrade into a skip', () => {
        if (!RLS_TEST_LIVE) return;
        expect(
            live,
            'RLS_TEST_LIVE=1 was set but the live suite did not run — ' +
            `SUPABASE_URL ${SUPABASE_URL ? (SUPABASE_URL === 'http://localhost:54321' ? 'is the local stub' : 'set') : 'MISSING'}, ` +
            `SUPABASE_ANON_KEY ${SUPABASE_ANON_KEY ? 'set' : 'MISSING'}. ` +
            'A skipped probe verifies nothing, so it fails rather than reading as a pass.',
        ).toBe(true);
    });
});
