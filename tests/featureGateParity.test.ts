import { describe, it, expect } from 'vitest';
import { SUBSET_REQUIRED_FEATURE, SUBSET_REQUIRED_PERMISSION } from '../api/query';
import { OPTIONAL_FEATURE_NAMESPACES, PROTECTED_PREFIXES, MARKETPLACE_LIVE_WORK_ACTIONS, fullPermissionMap } from '../api/services';

/**
 * Optional modules (marketplace, warehouse, academy, finances, quartermaster,
 * government, star comms) are toggled per-org in Settings → Optional Features.
 * The toggle must be a REAL server boundary — a disabled module 403s both its
 * write actions AND its read subsets, not merely hides in the UI. That's enforced
 * in two places which MUST agree:
 *   - write path: api/services.ts   OPTIONAL_FEATURE_NAMESPACES (namespace → flag)
 *   - read path:  api/query.ts      SUBSET_REQUIRED_FEATURE     (subset    → flag)
 *
 * The historical gap this suite guards: finances/quartermaster/government had NO
 * server feature gate at all (permission-only), and warehouse's reads were ungated
 * even though its writes were gated — so a member holding the *:view perm could
 * still read/transact a "disabled" module. If a future feature subset is added with
 * a permission but no feature gate, the drift check below fails.
 */

// Optional modules whose data is permission-gated by a dedicated *:view perm. Any
// read subset carrying one of these perms belongs to that module and therefore
// MUST also be feature-gated on the read path.
const FEATURE_VIEW_PERM_TO_FEATURE: Record<string, string> = {
    // Academy is a LADDER, so its subsets sit on different rungs: academy_my on the
    // member baseline, the staff bundle on academy:instruct. Keying only on
    // 'academy:view' silently dropped the staff subset out of BOTH checks below
    // (they `continue` on an unknown perm), leaving the exact gap this suite exists
    // to catch. Every rung a subset can sit on needs an entry.
    'academy:view': 'academy',
    'academy:instruct': 'academy',
    'academy:manage': 'academy',
    'warehouse:view': 'warehouse',
    'finance:view': 'finances',
    'qm:view': 'quartermaster',
    'gov:view': 'government',
    // Blueprints is RPC-hydrated today (no read subset), so this entry is inert —
    // it exists so that ADDING a blueprint read subset later cannot land without a
    // read-path feature gate, which is the exact gap that left warehouse's reads
    // ungated while its writes were gated.
    'blueprint:view': 'blueprints',
    // The six modules that were permission-only. Default-ON keys, but a key all the same —
    // every subset on one of these perms must be in SUBSET_REQUIRED_FEATURE or the module's
    // OFF is a UI hide, not a boundary. `warrant:view` is deliberately absent: Justice
    // stays outside the Intelligence switch.
    'operations:view': 'operations',
    'hr:view': 'hr',
    'wiki:view': 'wiki',
    'alliance:view': 'alliances',
    'fleet:view': 'fleet',
    'intel:view': 'intel',
};

const writeFeatureKeys = new Set(Object.values(OPTIONAL_FEATURE_NAMESPACES).map(g => g.feature));

describe('The stores meet the rest', () => {
    it('op_kit is Quartermaster\'s, off with it; op_local_stock sits under the Logistics parent and the handler asks each kind\'s own module', () => {
        expect(SUBSET_REQUIRED_FEATURE.op_kit).toBe('quartermaster');
        expect(SUBSET_REQUIRED_FEATURE.op_local_stock).toBe('logistics');
    });
});

describe('Members\' supply', () => {
    it('sits under the Logistics parent; the handler then asks each kind\'s own module, as logistics_short does', () => {
        expect(SUBSET_REQUIRED_FEATURE.logistics_supply).toBe('logistics');
        expect(SUBSET_REQUIRED_FEATURE.logistics_short).toBe('logistics');
    });
});

describe('The centre rail\'s read', () => {
    it('is Operations\' though its gate is an award permission, so the *:view walk below cannot see it', () => {
        expect(SUBSET_REQUIRED_FEATURE.ops_awards_pending).toBe('operations');
    });
    it("The month's own commends read is Operations' too", () => {
        expect(SUBSET_REQUIRED_FEATURE.ops_my_commends).toBe('operations');
    });
    it("Past, the centre's older operations, is Operations' as the list is", () => {
        expect(SUBSET_REQUIRED_FEATURE.operations_past).toBe(SUBSET_REQUIRED_FEATURE.operations);
    });
});

describe('Help is not an optional module', () => {
    it('neither filing read nor the support: namespace sits behind a switch', () => {
        expect(SUBSET_REQUIRED_FEATURE.support_mine).toBeUndefined();
        expect(SUBSET_REQUIRED_FEATURE.support_report).toBeUndefined();
        expect(SUBSET_REQUIRED_FEATURE.support_triage).toBeUndefined();
        expect(Object.keys(OPTIONAL_FEATURE_NAMESPACES).some((ns) => 'support:file_report'.startsWith(ns))).toBe(false);
    });
});

describe('optional-feature gate parity (write ⇄ read ⇄ permission)', () => {
    it('the write-path registry is exported, non-trivial, and well-formed', () => {
        const entries = Object.entries(OPTIONAL_FEATURE_NAMESPACES);
        expect(entries.length).toBeGreaterThanOrEqual(7);
        for (const [prefix, gate] of entries) {
            expect(prefix.endsWith(':'), `${prefix} should be a namespace prefix`).toBe(true);
            // A gated namespace must also be auth/permission-gated (PROTECTED_PREFIXES),
            // else a non-tenant caller could reach it before the feature gate runs.
            expect(PROTECTED_PREFIXES, `${prefix} must be a PROTECTED_PREFIX`).toContain(prefix);
            expect(gate.feature, `${prefix} needs a feature key`).toBeTruthy();
            expect(gate.label, `${prefix} needs a user-facing label`).toBeTruthy();
            expect(['features', 'government']).toContain(gate.source);
            for (const exemptAction of gate.exempt ?? []) {
                expect(exemptAction.startsWith(prefix), `exempt action ${exemptAction} must live in ${prefix}`).toBe(true);
            }
        }
    });

    it('Your cases is behind Government\'s own switch, as every other Justice read is', () => {
        expect(SUBSET_REQUIRED_FEATURE.gov_my_cases).toBe('government');
        expect(SUBSET_REQUIRED_FEATURE.gov_my_cases).toBe(SUBSET_REQUIRED_FEATURE.gov_case);
    });

    it('only Government uses the settings-based source, and it exempts its re-enable action', () => {
        // Government's toggle lives in settings.governmentsConfig (isGovernmentEnabled),
        // not organizations.features (hasFeature). Its re-enable action must be exempt or
        // a disabled org could never turn Government back on.
        const govSourced = Object.values(OPTIONAL_FEATURE_NAMESPACES).filter(g => g.source === 'government');
        expect(govSourced.map(g => g.feature)).toEqual(['government']);
        expect(OPTIONAL_FEATURE_NAMESPACES['gov:']?.exempt ?? []).toContain('gov:update_feature_config');
    });

    it('features-JSONB modules need no in-namespace exemption (their toggle is admin:update_features), Marketplace live work aside', () => {
        for (const [prefix, gate] of Object.entries(OPTIONAL_FEATURE_NAMESPACES)) {
            if (gate.source === 'features' && prefix !== 'marketplace:') {
                expect(gate.exempt ?? [], `${prefix} should have no exemption`).toEqual([]);
            }
        }
    });

    it('Marketplace exempts exactly its live work: registered acts on a contract, nothing that starts one', () => {
        // The behaviour (each passes the switch and the Client sub-toggle, everything else 403s) is
        // tests/marketplaceSwitchedOff.test.ts; this pins the list's shape so a starter cannot join it unseen.
        const exempt = OPTIONAL_FEATURE_NAMESPACES['marketplace:']?.exempt ?? [];
        expect(exempt).toBe(MARKETPLACE_LIVE_WORK_ACTIONS);
        expect(exempt.length).toBeGreaterThan(0);
        // Filing a report (a listing's or a contract's) starts work; the desk finishing one already filed does not.
        const STARTS = ['create_listing', 'update_listing', 'delete_listing', 'create_org_listing', 'update_org_listing', 'propose_contract', 'accept_contract', 'delete_milestone', 'report_listing', 'report_contract', 'browse', 'get_listing'];
        for (const action of exempt) {
            const perm = fullPermissionMap[action];
            expect(perm, `${action} is a registered action`).toBeTruthy();
            // Listing, and selling for the org, are never live work: those are the switches' to stop.
            expect(['marketplace:list', 'marketplace:sell_as_org'], action).not.toContain(perm);
            expect(STARTS.map(s => `marketplace:${s}`), `${action} starts nothing`).not.toContain(action);
        }
    });

    it('the read-path feature map is exported and only references modules with a write-path gate', () => {
        expect(Object.keys(SUBSET_REQUIRED_FEATURE).length).toBeGreaterThan(0);
        const unknown = [...new Set(Object.values(SUBSET_REQUIRED_FEATURE))].filter(f => !writeFeatureKeys.has(f));
        expect(unknown, `read subsets gated on features with no write-path namespace gate: ${unknown.join(', ')}`).toEqual([]);
    });

    it('every feature-owned (*:view-gated) subset is also feature-gated on the read path', () => {
        const missing: string[] = [];
        for (const [subset, perm] of Object.entries(SUBSET_REQUIRED_PERMISSION)) {
            const expectedFeature = FEATURE_VIEW_PERM_TO_FEATURE[perm];
            if (!expectedFeature) continue;
            if (SUBSET_REQUIRED_FEATURE[subset] !== expectedFeature) {
                missing.push(`${subset} (perm ${perm} ⇒ expected feature ${expectedFeature}, got ${SUBSET_REQUIRED_FEATURE[subset] ?? 'NONE'})`);
            }
        }
        expect(missing, `feature-owned subsets missing/mismatched in SUBSET_REQUIRED_FEATURE:\n${missing.join('\n')}`).toEqual([]);
    });

    // Every Wiki read is behind the Wiki switch, the delete preview too (its permission is not a view perm, so the rule above
    // does not reach it).
    it('every Wiki read is behind the Wiki switch', () => {
        for (const s of ['wiki', 'wiki_page', 'wiki_link_targets', 'wiki_delete_preview', 'wiki_classify_preview', 'wiki_wanted', 'wiki_backlinks', 'wiki_home', 'wiki_search', 'wiki_drafts', 'wiki_reading_check']) {
            expect(SUBSET_REQUIRED_FEATURE[s], s).toBe('wiki');
        }
    });

    // The partners read is reader-decided (not in SUBSET_REQUIRED_PERMISSION, so the rule above does not reach it): it
    // sits behind the Alliances switch by name.
    it('the partners read is behind the Alliances switch', () => {
        expect(SUBSET_REQUIRED_FEATURE.alliance_partners).toBe('alliances');
        expect(OPTIONAL_FEATURE_NAMESPACES['alliance:']).toBeTruthy();
    });

    it('no read subset is feature-gated to a module other than the one its view perm implies', () => {
        for (const [subset, feature] of Object.entries(SUBSET_REQUIRED_FEATURE)) {
            const perm = SUBSET_REQUIRED_PERMISSION[subset];
            if (!perm) continue; // self-scoped subsets (e.g. academy_my) have no perm entry — fine
            const impliedFeature = FEATURE_VIEW_PERM_TO_FEATURE[perm];
            if (impliedFeature) {
                expect(feature, `${subset} is feature-gated on '${feature}' but its perm ${perm} implies '${impliedFeature}'`).toBe(impliedFeature);
            }
        }
    });
});
