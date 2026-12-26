import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SUBSET_REQUIRED_PERMISSION } from '../api/query';
import { fullPermissionMap } from '../api/services';
import { escapeLikePattern, sanitizeOrSearchTerm } from '../lib/pgrest';

/**
 * These are source-level assertions rather than behavioural ones. Pinning the
 * source shape catches the next omission in the same family, which is what
 * actually regressed here.
 *
 * Behavioural coverage for the two chains with real state machines lives in
 * tests/rsiHandleVerification.test.ts and tests/blueprintLifecycle.test.ts.
 */

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('LIKE metacharacters cannot survive into an identity lookup', () => {
    it('escapeLikePattern covers all four, including PostgREST\'s * alias', () => {
        expect(escapeLikePattern('%')).toBe('\\%');
        expect(escapeLikePattern('_')).toBe('\\_');
        expect(escapeLikePattern('\\')).toBe('\\\\');
        expect(escapeLikePattern('*')).toBe('\\*');
    });

    it('sanitizeOrSearchTerm still strips the .or() filter metacharacters', () => {
        // Separate helper, separate job: .or() takes a RAW string, so a comma or a
        // col.op.val fragment would inject another disjunct. Allowlist, not escape.
        expect(sanitizeOrSearchTerm('a,b.eq.1')).toBe('ab.eq.1'.replace(/[^a-zA-Z0-9 _-]/g, ''));
        expect(sanitizeOrSearchTerm('x%y')).toBe('xy');
        expect(sanitizeOrSearchTerm('a)b(c')).toBe('abc');
    });

    // The identity lookups the audit found unescaped. Each decides who a record
    // belongs to, so a widened match is a security bug, not a broad search.
    it.each([
        ['lib/db/users.ts', 'unregistered_client_rsi_handle'],
        // hr.ts's and requests.ts's handle lookups moved into users.ts's memberByRsiHandle.
        ['lib/db/users.ts', 'rsi_handle'],
    ])('%s escapes its %s lookup', (file, column) => {
        const src = read(file);
        // Capture the ARGUMENT rather than using a negative lookahead — `\s*`
        // matches zero characters, so the lookahead fires at the space and any
        // `(?!escapeLikePattern)` form passes vacuously.
        const calls = [...src.matchAll(new RegExp(`\\.ilike\\('${column}', *([^)]+)\\)`, 'g'))];
        expect(calls.length, `no .ilike('${column}', …) found in ${file} — did it move?`).toBeGreaterThan(0);
        for (const [full, arg] of calls) {
            expect(arg.trim(), `unescaped identity lookup in ${file}: ${full}`).toMatch(/^escapeLikePattern\(/);
        }
    });

    it('hr.ts and requests.ts look a member up by handle only through memberByRsiHandle (escaped above)', () => {
        for (const file of ['lib/db/hr.ts', 'lib/db/requests.ts']) {
            const src = read(file);
            expect(src, file).not.toContain(".ilike('rsi_handle'");
            expect(src, file).toMatch(/memberByRsiHandle[<(]/);
        }
    });

    it('intel.ts has no unescaped target lookup left', () => {
        const src = read('lib/db/intel.ts');
        // Every one of these decides which reports/warrants come back (the feed import's
        // dedupe lookups; the v15 dossier's nine went with it) — '%' once handed a
        // caller holding only alliance:view every warrant in the org.
        const calls = [...src.matchAll(/\.ilike\('(?:target_id|target_rsi_handle|affiliated_org|unregistered_client_rsi_handle|rsi_handle)', *([^)]+)\)/g)];
        expect(calls.length).toBeGreaterThanOrEqual(2);
        const unescaped = calls
            .map(m => m[1].trim())
            .filter(arg => arg !== 'safeTarget' && !arg.startsWith('escapeLikePattern('));
        expect(unescaped, `unescaped target lookups remain: ${unescaped.join(', ')}`).toEqual([]);
    });

    it('the comment that caused the intel gap is gone', () => {
        // "Supabase escapes the value" is false for LIKE metacharacters, and nine
        // sites in that file were written to match the claim.
        expect(read('lib/db/intel.ts')).not.toMatch(/Supabase escapes the value/);
    });
});

describe('org scope fails closed', () => {
    it.each([
        ['lib/db/system.ts', 'updateRankMapping'],
        ['lib/db/system.ts', 'createApiKey'],
        ['lib/db/system.ts', 'addTrustedFeed'],
        ['lib/db/system.ts', 'broadcastSystemAlert'],
        // The emergency message moved to its own module (broadcastEAM is retired).
        ['lib/db/eam.ts', 'sendEam'],
        ['lib/db/eam.ts', 'standDownEam'],
        ['lib/db/eam.ts', 'eamReach'],
        ['lib/db/eam.ts', 'eamAudienceRoles'],
        ['lib/db/eam.ts', 'resolveEamPing'],
        ['lib/db/eam.ts', 'getLiveEamsFor'],
        ['lib/db/eam.ts', 'getEamFor'],
        ['lib/db/eam.ts', 'ackEam'],
        ['lib/db/eam.ts', 'recordEamReceipt'],
        ['lib/db/eam.ts', 'listEamLog'],
        ['lib/db/eam.ts', 'getEamDelivery'],
        ['lib/db/eam.ts', 'getEamThread'],
        ['lib/db/eam.ts', 'recordEamPushOutcomes'],
        ['lib/db/intel.ts', 'syncTrustedFeeds'],
        ['lib/db/hr.ts', 'createHRApplication'],
        ['lib/db/requests.ts', 'createServiceRequest'],
        ['lib/db/users.ts', 'verifyRsiUpdate'],
    ])('%s %s throws without an organizationId', (file, fn) => {
        const src = read(file);
        const start = src.indexOf(`export async function ${fn}(`);
        expect(start, `${fn} not found in ${file}`).toBeGreaterThan(-1);
        const next = src.indexOf('\nexport ', start + 1);
        const body = src.slice(start, next === -1 ? src.length : next);

        const guard = body.indexOf(`if (!organizationId) throw new Error('${fn}: organizationId is required')`);
        expect(guard, `${fn} is missing its fail-closed org guard`).toBeGreaterThan(-1);

        // Position matters as much as presence: a guard after the first query has
        // been issued is not a guard. (Measured against the first supabase call,
        // not a character count — several of these have long comment preambles.)
        const firstQuery = body.indexOf('supabase.from(');
        if (firstQuery > -1) {
            expect(guard, `${fn}'s org guard runs AFTER its first query`).toBeLessThan(firstQuery);
        }
    });

    // The specific fail-open sites the audit found. Pinned by function rather
    // than by a file-wide regex: the shape legitimately appears elsewhere behind
    // an existing guard, and getAllSettings uses it with a REAL else (the
    // platform-NULL branch), which a naive scanner flags as a false positive.
    it.each([
        ['lib/db/system.ts', 'updateRankMapping'],
        ['lib/db/intel.ts', 'syncTrustedFeeds'],
        ['lib/db/hr.ts', 'createHRApplication'],
    ])('%s %s no longer builds its org filter conditionally', (file, fn) => {
        const src = read(file);
        const start = src.indexOf(`export async function ${fn}(`);
        const next = src.indexOf('\nexport ', start + 1);
        const body = src.slice(start, next === -1 ? src.length : next);
        // Under the RLS-bypassing service-role key this shape returns or deletes
        // every tenant's rows when the arg is undefined.
        expect(body, `${fn} still drops its tenant filter when the org is missing`)
            .not.toMatch(/if \(organizationId\)\s*\w+ = \w+\.eq\('organization_id'/);
    });

    it('the repairDatabase global fallback is gone', () => {
        const src = read('lib/db/system.ts');
        // It stamped the lowest-id system role from WHICHEVER tenant owned it
        // onto every null-role user across EVERY tenant.
        expect(src).not.toMatch(/Global Fallback: find any Client-tier role/);
        expect(src).toMatch(/NO GLOBAL FALLBACK/);
    });
});

describe('the clearance audit trail is actually written', () => {
    it('clearance_history inserts carry organization_id and check the error', () => {
        const src = read('lib/db/users.ts');
        const inserts = [...src.matchAll(/from\('clearance_history'\)\s*\.insert\(\{([\s\S]{0,400}?)\}\)/g)];
        // The third is writeVettedClearance (a vetting decided by a holder of admin:user:manage_clearance).
        expect(inserts.length, 'expected the single-user, bulk and vetted inserts').toBe(3);
        for (const [, body] of inserts) {
            // organization_id is NOT NULL, so omitting it made every insert fail
            // 23502 — and the error was never checked, so the trail was silently
            // never written at all.
            expect(body).toMatch(/organization_id:\s*organizationId/);
        }
        expect((src.match(/message: 'Failed to write clearance history'/g) || []).length).toBe(3);
    });
});

describe('privileged config writes are gated on the right permission', () => {
    it('the radio credential store requires comms:manage (radio:manage its alias), not the branding perm', () => {
        // settings.radioConfig holds the org's LiveKit url/apiKey/apiSecret, and every
        // sibling radio action already required radio:manage — comms:manage since.
        expect(fullPermissionMap['admin:update_radio_config']).toBe('comms:manage');
    });

    it('a tenant admin cannot write the LiveKit credentials at all', () => {
        const src = read('lib/db/system.ts');
        expect(src).toMatch(/TENANT_WRITABLE_RADIO_KEYS/);
        // The allowlist must not contain the credential keys under any spelling.
        const list = src.match(/const TENANT_WRITABLE_RADIO_KEYS = \[([^\]]*)\]/)?.[1] ?? '';
        expect(list).not.toMatch(/url|apiKey|apiSecret/i);
    });
});

describe('read-path gates', () => {
    it('the admin-console subsets are permission-gated', () => {
        expect(SUBSET_REQUIRED_PERMISSION.settings).toBe('admin:access');
        // The Discord page's own permission, not the seeded Dispatcher default.
        expect(SUBSET_REQUIRED_PERMISSION.discord).toBe('admin:config:discord');
        expect(SUBSET_REQUIRED_PERMISSION.admin_analytics).toBe('admin:access');
    });

    it('an unknown subset is refused rather than served the full bundle', () => {
        const src = read('api/query.ts');
        // Both gate maps are exact-key lookups, so an unknown key (or an array,
        // from ?subset=a&subset=b) skipped BOTH and fell through to getState().
        expect(src).toMatch(/if \(subset\) return res\.status\(400\)/);
        expect(src).toMatch(/typeof req\.query\.subset === 'string'/);
    });

    it('the EAM body is stripped from the settings blob', () => {
        // So the message rode main/settings/initial-state to every member, Clients
        // included. Nothing writes that row now, but the rows already written stay, so
        // the strip does too.
        expect(read('api/query.ts')).toMatch(/delete cleaned\.active_eam/);
    });
});

describe('the user-field strip has no role-name escape hatch', () => {
    it('stripSensitiveUserFields does not short-circuit on a role name', () => {
        const src = read('lib/db/userFilters.ts');
        // `role` is INFERRED FROM THE ROLE ROW'S NAME in toUser() — a custom role
        // named "Commander" or "Director" mapped to Admin before any permission
        // was consulted, and this line then returned the raw record.
        expect(src).not.toMatch(/if \(requester && requester\.role === 'Admin'\) return user;/);
    });

    it('toUser infers NO names at all now — the strip stays allowlist-only regardless', () => {
        // The tier is derived from permissions alone now, so there is no name to
        // bypass — but the allowlist rebuild stays, because it never depended on the
        // tier.
        expect(read('lib/db/mappers.ts')).not.toMatch(/'admin', 'administrator', 'commander', 'director'/);
    });

    it('the CLIENT-side hasPermission has no role-name escape hatch either', () => {
        // Same defect, other side of the wire. contexts/SessionContext.tsx used to
        // short-circuit `if (currentUser.role === 'Admin') return true`, so a custom
        // role merely NAMED Commander/Director/Administrator — holding zero
        // permissions — passed every UI gate. That could not widen a server boundary,
        // but it did widen every boundary that lives only in React (the client-feedback
        // panel among them, which is why it is fixed on this branch alongside the
        // server-side strip). A genuine Admin is unaffected: repairDatabase syncs every
        // row of `permissions` onto the Admin role, so its permissions array is complete.
        const src = read('contexts/SessionContext.tsx');
        expect(src).not.toMatch(/currentUser\.role === 'Admin'\s*\)\s*return true/);
        // ...and the permission check itself is still there. It now delegates to the
        // shared implication table (lib/permissionImplications.ts) so the UI answers
        // the same question the server does — permissionSatisfied's own first act is
        // `held.includes(required)`, and it consults ONLY permission strings, never
        // `role`. The table is pinned separately by permissionImplications.test.ts.
        expect(src).toMatch(/permissionSatisfied\(currentUser\.permissions, permission\)/);
        expect(src).toMatch(/from '\.\.\/lib\/permissionImplications'/);
    });
});

describe('the op-owner dispatcher bypass is narrow and cheap', () => {
    it('does not extend to operation:template:* and does not hydrate the operation', () => {
        const src = read('api/services.ts');
        expect(src).toMatch(/!action\.startsWith\('operation:template:'\)/);
        expect(src).toMatch(/getOperationOwnerId\(payload\.operationId/);
        // The full hydration ran on every unprivileged operation:* call with a
        // caller-supplied id, purely to read ownerId.
        expect(src).not.toMatch(/isOpOwner = [\s\S]{0,200}getFullOperationDetails/);
    });
});
