// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync  } from 'node:fs';
import { join } from 'node:path';
import { SUBSET_REQUIRED_PERMISSION, GATED_BUNDLE_SLICES, SUBSET_DENIED_TO_CLIENTS } from '../api/query';
import { STAFF_VIEW_PERMS } from '../lib/staffPerms';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';
import { STAFF_JOIN_PERMS } from '../contexts/DataCoreContext';

/**
 * api/query.ts's read-side permission map was module-private, so no parity test could
 * check it; a sensitive subset gated with a typo'd or non-existent permission would
 * silently be readable by any authenticated member (the comment in query.ts records
 * this exact past drift for `alliances`). Now that the map is exported, assert every
 * required read permission is a REAL, defined permission.
 *
 * The canonical permission universe = the base seed (lib/db/system.ts), the seeder,
 * and the per-feature permission migrations (finances/QM/warehouse add theirs there).
 */
const ROOT = process.cwd();
const sources = [
    readFileSync(join(ROOT, 'lib/db/system.ts'), 'utf8'),
    readFileSync(join(ROOT, 'lib/db/seeder.ts'), 'utf8'),
].join('\n');

const canonical = new Set<string>();
for (const m of sources.matchAll(/['"]([a-z][a-z0-9_]*:[a-z0-9_:]+)['"]/g)) canonical.add(m[1]);

describe('The centre rail\'s read', () => {
    it('is the award permission\'s and is refused to a Client by the role id', () => {
        expect(SUBSET_REQUIRED_PERMISSION.ops_awards_pending).toBe('admin:award:commendation');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('ops_awards_pending');
    });
});

describe("Past: the centre's older operations", () => {
    it('is operations:view and is refused to a Client by the role id, as the list is', () => {
        expect(SUBSET_REQUIRED_PERMISSION.operations_past).toBe(SUBSET_REQUIRED_PERMISSION.operations);
        expect(SUBSET_REQUIRED_PERMISSION.operations_past).toBe('operations:view');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('operations_past');
    });
});

describe("The month's own commends read", () => {
    it('is operations:view and is refused to a Client by the role id', () => {
        expect(SUBSET_REQUIRED_PERMISSION.ops_my_commends).toBe('operations:view');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('ops_my_commends');
    });
});

describe('The stores meet the rest', () => {
    it('op_kit names who is unequipped, so it is qm:manage; op_local_stock is gated in its handler as logistics_short is; a Client is refused both by the role id', () => {
        expect(SUBSET_REQUIRED_PERMISSION.op_kit).toBe('qm:manage');
        expect(SUBSET_REQUIRED_PERMISSION.op_local_stock).toBeUndefined();
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('op_kit');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('op_local_stock');
    });
});

describe('Members\' supply', () => {
    it('is gated in its handler as logistics_short is (each kind its own permission, tests/logisticsSupply.test.ts), so it is no map entry; a Client is refused by the role id', () => {
        expect(SUBSET_REQUIRED_PERMISSION.logistics_supply).toBeUndefined();
        expect(SUBSET_REQUIRED_PERMISSION.logistics_short).toBeUndefined();
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('logistics_supply');
    });
});

describe('Your cases: the viewer\'s own cases', () => {
    it('is scoped to the viewer in its handler (the cases they are in, whatever they hold), so it is no map entry; a Client is refused by the role id', () => {
        expect(SUBSET_REQUIRED_PERMISSION.gov_my_cases).toBeUndefined();
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('gov_my_cases');
    });
});

describe('Help: Member reports', () => {
    it('support_triage is support:triage and refused to the Client role id', () => {
        expect(SUBSET_REQUIRED_PERMISSION.support_triage).toBe('support:triage');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('support_triage');
    });
});

describe('Help: My reports and one report', () => {
    it("are any member's, a Client included, so they are no map entry and no Client denial: each reader decides whose rows", () => {
        for (const subset of ['support_mine', 'support_report']) {
            expect(SUBSET_REQUIRED_PERMISSION[subset]).toBeUndefined();
            expect(SUBSET_DENIED_TO_CLIENTS).not.toContain(subset);
        }
    });
});

describe('The status page', () => {
    it("is any member's, so it is no map entry, and is refused to a Client by the role id", () => {
        expect(SUBSET_REQUIRED_PERMISSION.capability_status).toBeUndefined();
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('capability_status');
    });
});

describe('read-path permission map parity', () => {
    it('is exported and non-trivial (so it can be parity-tested)', () => {
        expect(typeof SUBSET_REQUIRED_PERMISSION).toBe('object');
        expect(Object.keys(SUBSET_REQUIRED_PERMISSION).length).toBeGreaterThan(10);
    });

    it('every read-side required permission is a real, defined permission (no drift/typo)', () => {
        const unknown = [...new Set(Object.values(SUBSET_REQUIRED_PERMISSION))].filter(p => !canonical.has(p));
        expect(unknown, `read perms not found in any permission seed/grant: ${unknown.join(', ')}`).toEqual([]);
    });

    // Every Wiki read is permission-gated, Client-refused by ROLE ID, and the delete preview sits on the permission
    // of the act it previews (never on wiki:view alone).
    it('every Wiki read sits on a real permission and on the Client denial list', () => {
        const wiki = ['wiki', 'wiki_page', 'wiki_link_targets', 'wiki_delete_preview', 'wiki_classify_preview', 'wiki_wanted', 'wiki_backlinks', 'wiki_home', 'wiki_search', 'wiki_drafts', 'wiki_reading_check'];
        for (const s of wiki) {
            expect(SUBSET_REQUIRED_PERMISSION[s], s).toBeTruthy();
            expect(canonical.has(SUBSET_REQUIRED_PERMISSION[s]), s).toBe(true);
            expect(SUBSET_DENIED_TO_CLIENTS, s).toContain(s);
        }
        expect(SUBSET_REQUIRED_PERMISSION.wiki_delete_preview).toBe('wiki:delete_page');
        expect(GATED_BUNDLE_SLICES.find((g) => g.keys.includes('wikiPagesMeta'))?.perms).toEqual(['wiki:view']);
    });

    // The partners read's permission is the reader's, per `for`, each a real permission; a Client never reads it.
    it('the partners read is reader-decided on real permissions and on the Client denial list', async () => {
        const { PARTNERS_READ_PERMS, PARTNERS_FOR } = await import('../lib/alliancePartners');
        expect(SUBSET_REQUIRED_PERMISSION).not.toHaveProperty('alliance_partners');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('alliance_partners');
        for (const f of PARTNERS_FOR) {
            expect(PARTNERS_READ_PERMS[f].length, f).toBeGreaterThan(0);
            for (const p of PARTNERS_READ_PERMS[f]) expect(canonical.has(p), p).toBe(true);
        }
    });

    it('the intel:view ⇄ intel:view:clearance synonym pair is valid (both defined)', () => {
        expect(canonical.has('intel:view')).toBe(true);
        expect(canonical.has('intel:view:clearance')).toBe(true);
    });

    // The places read sits on its own permission — never on a store's *:view, which would tie
    // it to that store's module switch (featureGateParity keys the feature gate off it).
    it('the places subset is gated on org:places:view, a real permission', () => {
        expect(SUBSET_REQUIRED_PERMISSION.places).toBe('org:places:view');
        expect(canonical.has('org:places:view')).toBe(true);
    });
});

/**
 * The SECOND half of the read gate, and until now unpinned by any parity test.
 *
 * SUBSET_REQUIRED_PERMISSION only guards a NAMED `?subset=` probe. The bundles —
 * `main` (which merges the whole settings blob) and `target=initial-state` — are
 * ungated, so for anything riding those, GATED_BUNDLE_SLICES *is* the boundary.
 * That is exactly how the `settings`/`discord` admin:access subset entries came to
 * be no-ops: the identical data travelled on the ungated path. A typo'd perm here
 * fails the same way a typo'd perm there does — callerHasSubsetPermission simply
 * never matches it, and (unlike the subset map) it fails OPEN in the direction that
 * matters least while quietly stripping the slice from everyone who should see it.
 *
 * 'admin:access' is this map's first non-'*:view' permission, so the check is no
 * longer trivially satisfied by the *:view convention.
 */
describe('GATED_BUNDLE_SLICES permission parity', () => {
    it('is exported and non-trivial (so it can be parity-tested)', () => {
        expect(Array.isArray(GATED_BUNDLE_SLICES)).toBe(true);
        expect(GATED_BUNDLE_SLICES.length).toBeGreaterThan(3);
        for (const slice of GATED_BUNDLE_SLICES) {
            // `perms` is ANY-OF. An EMPTY array would gate the slice on nothing and
            // strip it from everyone — the over-blocking direction, which is silent.
            expect(Array.isArray(slice.perms)).toBe(true);
            expect(slice.perms.length).toBeGreaterThan(0);
            for (const p of slice.perms) expect(typeof p).toBe('string');
            expect(slice.keys.length).toBeGreaterThan(0);
        }
    });

    it('every gated-bundle permission is a real, defined permission (no drift/typo)', () => {
        const perms = [...new Set(GATED_BUNDLE_SLICES.flatMap(s => s.perms))];
        const unknown = perms.filter(p => !canonical.has(p));
        expect(unknown, `bundle-slice perms not found in any permission seed/grant: ${unknown.join(', ')}`).toEqual([]);
    });

    /**
     * The Client-tier boundary. A CLIENT is an external customer of the org who holds
     * only CLIENT_DEFAULT_PERMS; they are also an authenticated org member, which is
     * how the org-config + roster core came to be served to them. STAFF_VIEW_PERMS is
     * the discriminator, so it is only a boundary at all while it stays disjoint from
     * what a Client holds — one overlapping entry silently reopens the whole leak.
     */
    it('STAFF_VIEW_PERMS is disjoint from CLIENT_DEFAULT_PERMS (or the client gate is a no-op)', () => {
        const overlap = STAFF_VIEW_PERMS.filter(p => (CLIENT_DEFAULT_PERMS as readonly string[]).includes(p));
        expect(overlap, `a Client holds these staff perms, so the bundle gate would pass for them: ${overlap.join(', ')}`).toEqual([]);
    });

    it('every STAFF_VIEW_PERMS entry is a real, defined permission', () => {
        const unknown = STAFF_VIEW_PERMS.filter(p => !canonical.has(p));
        expect(unknown, `staff perms not found in any permission seed/grant: ${unknown.join(', ')}`).toEqual([]);
    });

    /**
     * The realtime layer already splits Clients from staff via STAFF_JOIN_PERMS. If
     * STAFF_VIEW_PERMS were ever NARROWER, a member who joins the staff realtime
     * channel would be denied the bundle slices those events refresh — receiving
     * signals for data the server then refuses to hand back.
     */
    it('STAFF_JOIN_PERMS is a subset of STAFF_VIEW_PERMS (realtime ⊆ read)', () => {
        const missing = STAFF_JOIN_PERMS.filter(p => !STAFF_VIEW_PERMS.includes(p));
        expect(missing, `perms that join the staff realtime channel but fail the bundle gate: ${missing.join(', ')}`).toEqual([]);
    });

    it('no bundle key is claimed by two slices (its effective gate would be the union)', () => {
        const keys = GATED_BUNDLE_SLICES.flatMap(s => s.keys);
        const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
        expect(dupes, `keys gated by more than one permission: ${dupes.join(', ')}`).toEqual([]);
    });
});
