import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * WHY A SOURCE-LEVEL SWEEP, AND WHY A NEW FILE tests/tenantScopeSweep.test.ts
 * pins the same invariant but ENUMERATES the functions it checks. An enumeration
 * cannot fail for the site nobody thought to enumerate, so this file is
 * deliberately EXHAUSTIVE over each file instead: it derives the set of sites
 * from the source and requires a guard at every one. A new function added
 * tomorrow is covered without anyone editing this list.
 *
 *   1. the fail-open `if (organizationId) q = q.eq('organization_id', …)` shape
 *      with no `else` — under the RLS-bypassing service-role key an undefined arg
 *      drops the tenant predicate and the query spans every tenant;
 *   2. a write that stamps `organization_id: organizationId` while the parameter
 *      is OPTIONAL — a falsy org writes an orphan/NULL-org row, and for the
 *      `settings` table specifically it overwrites the PLATFORM-level row the
 *      unauthenticated landing page + pre-login portal render.
 *
 * Behavioural coverage is not the goal here (these helpers all talk to the
 * service-role client); the defect class is "one site in a family was missed",
 * which is exactly what a shape assertion catches.
 */

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// lib/db/eam.ts (the emergency message) is swept from birth — every one of its readers and
// writers takes an org, and a missed guard there would fan one tenant's alarm across others.
const SWEPT_FILES = ['lib/db/system.ts', 'lib/db/hr.ts', 'lib/ai.ts', 'lib/radio.ts', 'lib/db/eam.ts'] as const;

/**
 * Blank out whole-line comments (keeping line count so offsets stay comparable)
 * so prose that QUOTES the fail-open shape — including the comments this change
 * added to explain it — is not mistaken for the shape itself.
 */
function stripCommentLines(src: string): string {
    return src
        .split('\n')
        .map(line => (/^\s*(\/\/|\*|\/\*)/.test(line) ? '' : line))
        .join('\n');
}

interface Decl {
    name: string;
    /** Declaration text with whole-line comments blanked. */
    body: string;
    /** Signature slice — everything up to the first `{` or `=>`. */
    signature: string;
}

/**
 * Split a module into top-level declaration slices. Non-exported helpers are
 * included deliberately: `notifyHRStaff` is module-private, and attributing its
 * body to the previous *exported* declaration would let that neighbour's guard
 * vouch for it.
 */
function declarations(src: string): Decl[] {
    const code = stripCommentLines(src);
    const starts: { name: string; index: number }[] = [];
    const declRe = /^(?:export\s+)?(?:async\s+function|function|const|let)\s+(\w+)/gm;
    for (const m of code.matchAll(declRe)) {
        starts.push({ name: m[1], index: m.index ?? 0 });
    }
    return starts.map((s, i) => {
        const body = code.slice(s.index, i + 1 < starts.length ? starts[i + 1].index : code.length);
        const brace = body.search(/\{|=>/);
        return { name: s.name, body, signature: brace === -1 ? body : body.slice(0, brace) };
    });
}

/**
 * Any fail-closed refusal on a missing org, whatever the message text — both the
 * one-line form and the braced form (getPublicFeedData uses the latter).
 */
const GUARD_RE = /if \(!organizationId\)\s*(?:\{\s*)?throw /;

function guardIndex(body: string): number {
    return body.search(GUARD_RE);
}

/** `if (organizationId) q = q.eq('organization_id', …)` in one-line or braced form. */
const FAIL_OPEN_RE = /if \(organizationId\)\s*\{?\s*(\w+) = \1\.eq\('organization_id'/g;

describe('the fail-open org filter cannot come back to the swept files', () => {
    it.each(SWEPT_FILES)('%s has no unguarded conditional org filter', file => {
        const offenders: string[] = [];
        for (const decl of declarations(read(file))) {
            for (const m of decl.body.matchAll(FAIL_OPEN_RE)) {
                const at = m.index ?? 0;
                // getAllSettings uses the shape with a REAL else (the deliberate
                // platform-NULL boot branch), which is not fail-open.
                const tail = decl.body.slice(at, at + 400);
                if (/\belse\b/.test(tail.split('\n').slice(0, 3).join('\n'))) continue;
                const g = guardIndex(decl.body);
                if (g === -1 || g > at) offenders.push(decl.name);
            }
        }
        expect(
            [...new Set(offenders)],
            `these functions drop their tenant predicate when organizationId is falsy — under the service-role key that spans every tenant`,
        ).toEqual([]);
    });
});

describe('an optional-org write cannot create a NULL-org row', () => {
    it.each(SWEPT_FILES)('%s guards every organization_id: organizationId write', file => {
        const offenders: string[] = [];
        for (const decl of declarations(read(file))) {
            // Only optional-org helpers can be reached without an org at all.
            if (!/organizationId\?\s*:/.test(decl.signature)) continue;
            const write = decl.body.indexOf('organization_id: organizationId');
            if (write === -1) continue;
            const g = guardIndex(decl.body);
            if (g === -1 || g > write) offenders.push(decl.name);
        }
        expect(
            [...new Set(offenders)],
            'these writers stamp organization_id from an optional param with no fail-closed guard',
        ).toEqual([]);
    });
});

describe('the sites this tier fixed keep their canonical guard', () => {
    // The named survivors, so a regression names itself rather than surfacing as a
    // bare count. The exhaustive sweeps above are the real net; this is the map.
    const PINNED: Array<[string, string]> = [
        // The worst of the set: unscoped platform-settings upsert + a platform-wide push fan-out.
        ['lib/db/system.ts', 'broadcastSystemAlert'],
        // settings writers whose falsy-org write lands on the PLATFORM config row.
        ['lib/db/system.ts', 'updateHeroCardConfig'],
        ['lib/db/system.ts', 'updateBrandingConfig'],
        ['lib/db/system.ts', 'updateOpenGraphConfig'],
        ['lib/db/system.ts', 'updateWikiHomeConfig'],
        ['lib/db/system.ts', 'updateAIConfig'],
        ['lib/db/system.ts', 'updateHRConfig'],
        ['lib/db/system.ts', 'updateGovernmentsConfig'],
        ['lib/db/system.ts', 'updateIntelSharingConfig'],
        ['lib/db/system.ts', 'updateSystemConfig'],
        // reference-data inserts — orphan NULL-org rows in shared serial id space.
        ['lib/db/system.ts', 'addRank'],
        ['lib/db/system.ts', 'addSpecializationTag'],
        ['lib/db/system.ts', 'addCertification'],
        ['lib/db/system.ts', 'addCommendation'],
        ['lib/db/system.ts', 'addLimitingMarker'],
        ['lib/db/system.ts', 'addServiceType'],
        ['lib/db/system.ts', 'addLocation'],
        ['lib/db/system.ts', 'addRadioChannel'],
        ['lib/db/system.ts', 'addRole'],
        ['lib/db/system.ts', 'addExternalTool'],
        ['lib/db/system.ts', 'addUnit'],
        // HR: the push fan-out's recipient set, and the template insert.
        ['lib/db/hr.ts', 'notifyHRStaff'],
        ['lib/db/hr.ts', 'createInterviewTemplate'],
        // AI: the settings read that picks the org's model/branding + BYO key.
        ['lib/ai.ts', 'generateOrgText'],
        ['lib/ai.ts', 'generateAARSummary'],
        // Radio: deletes every room the resolved credentials can see.
        ['lib/radio.ts', 'rebootRadioNetwork'],
        // The emergency message — the send and the stand-down ring a whole org, the reach
        // counts one, and the push outcomes write its delivery rows.
        ['lib/db/eam.ts', 'sendEam'],
        ['lib/db/eam.ts', 'standDownEam'],
        ['lib/db/eam.ts', 'eamReach'],
        ['lib/db/eam.ts', 'recordEamPushOutcomes'],
    ];

    it.each(PINNED)('%s %s throws without an organizationId, before it touches anything', (file, fn) => {
        const decl = declarations(read(file)).find(d => d.name === fn);
        expect(decl, `${fn} not found in ${file} — did it move or get renamed?`).toBeDefined();
        const body = decl!.body;

        const guard = body.indexOf(`if (!organizationId) throw new Error('${fn}: organizationId is required')`);
        expect(guard, `${fn} is missing its fail-closed org guard (canonical wording)`).toBeGreaterThan(-1);

        // Position matters as much as presence: a guard after the first query or
        // the first credential resolution is not a guard.
        for (const sink of ['supabase.from(', 'supabase.rpc(', 'getOrgSecret(', 'sendPushToAll(', 'sendPushToUsers(', 'notify(', 'eamAudienceRoles(']) {
            const at = body.indexOf(sink);
            if (at > -1) expect(guard, `${fn}'s org guard runs AFTER ${sink}`).toBeLessThan(at);
        }
    });
});

describe('settings upserts name their conflict target', () => {
    it('every settings upsert targets the (organization_id, key) primary key', () => {
        // Left implicit, PostgREST infers the PK — but the two broadcast writers
        // were the only ones omitting it, and an implicit target silently follows a
        // PK change instead of failing loudly. Uniform across the family now.
        const code = stripCommentLines(read('lib/db/system.ts'));
        const upserts = [...code.matchAll(/from\('settings'\)\s*\.upsert\(([\s\S]{0,400}?)\);/g)];
        expect(upserts.length, 'no settings upserts found — did the file move?').toBeGreaterThan(10);
        for (const [full, args] of upserts) {
            expect(args, `settings upsert without an explicit conflict target: ${full.slice(0, 120)}`)
                .toMatch(/onConflict: 'organization_id,key'/);
        }
    });
});

describe('the HR notification fan-out is org-scoped by construction', () => {
    it('notifyHRStaff reads nothing itself — it names the hr:recruiter audience and the spine resolves it', () => {
        // What stays pinned here is that the HR fan-out does not grow a private copy of
        // that walk again — a second copy is how the cross-tenant scan came back last
        // time.
        const decl = declarations(read('lib/db/hr.ts')).find(d => d.name === 'notifyHRStaff');
        expect(decl).toBeDefined();
        const body = decl?.body ?? '';
        expect(body, 'notifyHRStaff resolves recipients itself again').not.toMatch(/supabase\s*\.\s*from\(/);
        expect(body).toMatch(/sendPushToPermission\('hr:recruiter',/);
    });
});
