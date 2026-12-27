import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * lib/modules.ts is the ONE vocabulary for what an org runs. This suite pins.
 *   2. its parity with the three server consumers that must agree with it (the dispatcher's
 *      OPTIONAL_FEATURE_NAMESPACES, the query path's SUBSET_REQUIRED_FEATURE +
 *      FEATURE_BUNDLE_SLICES, the export header's EXPORTED_FEATURE_MODULES);
 *   3. The write allowlist (assertFeaturesPatch / updateOrgFeatures)
 *   4. the server primitive isModuleOn — the DEFAULT-ON reading against a real (stubbed) row,
 *      because hasFeature reads `{}` as OFF and every existing org sits at `{}`;
 *   5. The switches inside Marketplace's row (MODULE_SWITCHES, switchOn) and the org selling save.
 */

// ---------------------------------------------------------------------------
// Stubs for the server half (isModuleOn / updateOrgFeatures). The supabase client is the ONLY
// thing replaced: common.ts's cache, registry lookups and the allowlist all run for real.
// ---------------------------------------------------------------------------
const h = vi.hoisted(() => ({
    orgRows: {} as Record<string, { features: unknown } | null>,
    readError: null as { code: string; message: string } | null,
    govRows: {} as Record<string, { value: unknown } | null>,
    updates: [] as { table: string; row: unknown; filters: [string, unknown][] }[],
    accounts: [] as { id: number; organization_id: string; is_active: boolean }[],
    broadcasts: [] as { orgId: unknown; event: string; payload: unknown }[],
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { jsonbEquals } = await import('./helpers/jsonbEq');
    const builder = (table: string) => {
        const filters: [string, unknown][] = [];
        let pendingUpdate: unknown = undefined;
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = (c: string, v: unknown) => { filters.push([c, v]); return b; };
        // The module switches' compare-and-set: `features=eq.<the column as read>`.
        b.filter = (c: string, op: string, v: unknown) => { filters.push([`${c}.${op}`, v]); return b; };
        b.limit = () => b;
        b.is = () => b;
        b.in = () => b;
        b.order = () => b;
        b.update = (row: unknown) => { pendingUpdate = row; return b; };
        b.maybeSingle = async () => {
            if (h.readError) return { data: null, error: h.readError };
            if (table === 'treasury_accounts') {
                const v = (c: string) => filters.find(([k]) => k === c)?.[1];
                const row = h.accounts.find(a => a.id === v('id') && a.organization_id === v('organization_id'));
                return { data: row ? { id: row.id, is_active: row.is_active } : null, error: null };
            }
            const id = filters.find(([c]) => c === 'id' || c === 'organization_id')?.[1] as string;
            if (table === 'organizations') return { data: h.orgRows[id] ?? null, error: null };
            if (table === 'settings') return { data: h.govRows[id] ?? null, error: null };
            return { data: null, error: null };
        };
        // Awaiting the builder directly (the UPDATE path) resolves the write.
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
            if (pendingUpdate === undefined) return Promise.resolve({ data: null, error: null }).then(onF, onR);
            // An update lands only on the column as read (jsonb equality), and answers the rows it changed.
            const id = filters.find(([c]) => c === 'id')?.[1] as string;
            const cas = filters.find(([c]) => c === 'features.eq');
            if (cas && !(table === 'organizations' && jsonbEquals(h.orgRows[id]?.features, cas[1]))) {
                return Promise.resolve({ data: [], error: null }).then(onF, onR);
            }
            h.updates.push({ table, row: pendingUpdate, filters: [...filters] });
            return Promise.resolve({ data: [{ id }], error: null }).then(onF, onR);
        };
        return b;
    };
    return {
        supabase: { from: (table: string) => builder(table) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

vi.mock('../lib/log.js', () => {
    const noop = () => {};
    const child = (): unknown => ({ info: noop, warn: noop, error: noop, debug: noop, child });
    return { log: child() };
});

const modules = await import('../lib/modules');
const { MODULES, NEW_FEATURE_KEYS, FEATURE_MODULE_KEYS, moduleOn, moduleSpec, MODULE_SWITCHES, moduleSwitches, switchOn } = modules;
const { OPTIONAL_FEATURE_NAMESPACES } = await import('../api/services');
const { SUBSET_REQUIRED_FEATURE, FEATURE_BUNDLE_SLICES, GATED_BUNDLE_SLICES } = await import('../api/query');
const common = await import('../lib/db/common');
const { isModuleOn, isModuleSwitchOn, invalidateFeatureCache, invalidateGovernmentEnabledCache } = common;
const orgs = await import('../lib/db/organizations');
const { assertFeaturesPatch, updateOrgFeatures } = orgs;
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const { MARKETPLACE_WORDS } = await import('../lib/marketplace');

// broadcastToOrg is a real function on common.ts; observe it rather than mock the module
// (mocking common wholesale would shadow isModuleOn, the thing under test).
vi.spyOn(common, 'broadcastToOrg').mockImplementation((orgId, event, payload) => {
    h.broadcasts.push({ orgId, event, payload });
    return Promise.resolve();
});

const ORG = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
    h.orgRows = {};
    h.govRows = {};
    h.readError = null;
    h.updates = [];
    h.broadcasts = [];
    h.accounts = [];
    invalidateFeatureCache(ORG);
    invalidateGovernmentEnabledCache(ORG);
});

// ---------------------------------------------------------------------------
// 1. The registry
// ---------------------------------------------------------------------------
describe('MODULES — the registry', () => {
    it('opens with the \'s ten in the \'s order, then the pre-existing keys', () => {
        expect(MODULES.slice(0, 10).map(m => m.key)).toEqual([
            'operations', 'hr', 'wiki', 'alliances',          // fundamental
            'fleet', 'academy', 'finances',                    // recommended
            'marketplace', 'government', 'intel',              // later
        ]);
        // The pre-existing keys are five.
        expect(MODULES.slice(10).map(m => m.key)).toEqual(['logistics', 'quartermaster', 'warehouse', 'blueprints', 'starcomms', 'externalTools']);
        expect(moduleSpec('leaderboard')).toBeUndefined();
        expect(FEATURE_MODULE_KEYS).not.toContain('leaderboard');
        expect(MODULES.filter(m => m.kind === 'fundamental').map(m => m.key)).toEqual(['operations', 'hr', 'wiki', 'alliances']);
        expect(MODULES.filter(m => m.kind === 'recommended').map(m => m.key)).toEqual(['fleet', 'academy', 'finances']);
    });

    it('People Ops for hr, the `does` copy verbatim, an icon on every row', () => {
        expect(moduleSpec('hr')?.name).toBe('People Ops');
        expect(moduleSpec('operations')?.does).toBe('Plan an operation, fill its seats, run it, debrief it, pay it out.');
        expect(moduleSpec('finances')?.does).toBe('Hold a treasury, record deposits, settle payouts.');
        expect(moduleSpec('intel')?.does).toBe('Keep a record of who is dangerous, and share it with allies.');
        for (const m of MODULES) {
            expect(m.icon, m.key).toMatch(/^fa-[a-z-]+$/);
            expect(m.does.trim().length, m.key).toBeGreaterThan(20);
            // Described by its work, never its tier.
            expect(`${m.name} ${m.does}`.toLowerCase()).not.toMatch(/\b(pro|premium|tier|upgrade|locked?|unlock)\b/);
        }
    });

    it('Government is the ONLY settings-sourced module; every other key lives in features', () => {
        expect(MODULES.filter(m => m.source === 'government').map(m => m.key)).toEqual(['government']);
        expect(FEATURE_MODULE_KEYS).not.toContain('government');
        expect([...FEATURE_MODULE_KEYS].sort()).toEqual([...MODULES.filter(m => m.source === 'features').map(m => m.key)].sort());
    });

    it('the six NEW_FEATURE_KEYS are all features-sourced and DEFAULT-ON (no existing org goes dark)', () => {
        expect([...NEW_FEATURE_KEYS]).toEqual(['operations', 'hr', 'wiki', 'alliances', 'fleet', 'intel']);
        for (const k of NEW_FEATURE_KEYS) {
            const m = moduleSpec(k);
            expect(m, k).toBeDefined();
            expect(m?.source, k).toBe('features');
            expect(m?.defaultOn, `${k} must be default-ON`).toBe(true);
        }
        // The pre-existing keys keep the semantic they always had.
        for (const k of ['marketplace', 'academy', 'finances', 'warehouse', 'quartermaster', 'blueprints', 'starcomms', 'government']) {
            expect(moduleSpec(k)?.defaultOn, `${k} stays default-OFF`).toBe(false);
        }
        expect(moduleSpec('externalTools')?.defaultOn).toBe(true);
    });

    it('is frozen — a consumer cannot reorder or mutate the vocabulary', () => {
        expect(Object.isFrozen(MODULES)).toBe(true);
        for (const m of MODULES) expect(Object.isFrozen(m), m.key).toBe(true);
        expect(Object.isFrozen(FEATURE_MODULE_KEYS)).toBe(true);
    });
});

describe('moduleOn(features, key) — `defaultOn ? enabled !== false : enabled === true`', () => {
    it('a default-ON key is on when absent, on the empty object, on `{ enabled: true }`, and off ONLY on `enabled: false`', () => {
        expect(moduleOn(undefined, 'operations')).toBe(true);
        expect(moduleOn({}, 'operations')).toBe(true);
        expect(moduleOn({ operations: {} }, 'operations')).toBe(true);
        expect(moduleOn({ operations: { enabled: true } }, 'operations')).toBe(true);
        expect(moduleOn({ operations: { enabled: false } }, 'operations')).toBe(false);
        // Another key's OFF never leaks across.
        expect(moduleOn({ hr: { enabled: false } }, 'operations')).toBe(true);
    });

    it('a default-OFF key is off when absent and on ONLY on `enabled: true`', () => {
        expect(moduleOn(undefined, 'marketplace')).toBe(false);
        expect(moduleOn({}, 'marketplace')).toBe(false);
        expect(moduleOn({ marketplace: {} }, 'marketplace')).toBe(false);
        expect(moduleOn({ marketplace: { enabled: false } }, 'marketplace')).toBe(false);
        expect(moduleOn({ marketplace: { enabled: true } }, 'marketplace')).toBe(true);
    });

    it('a key the registry does not know reads absent-means-off (hasFeature\'s rule)', () => {
        expect(moduleOn({}, 'not-a-module')).toBe(false);
        expect(moduleOn({ 'not-a-module': { enabled: true } }, 'not-a-module')).toBe(true);
    });

    it('Government is not read from features — moduleOn says off whatever the blob claims', () => {
        expect(moduleOn({ government: { enabled: true } }, 'government')).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// 2. Parity with the server consumers
// ---------------------------------------------------------------------------
describe('registry ⇄ gate maps ⇄ export header', () => {
    const namespaceFeatures = Object.values(OPTIONAL_FEATURE_NAMESPACES).filter(g => g.source === 'features').map(g => g.feature);

    it('every features-sourced MODULES key has a write-path namespace, except the two nav-only keys', () => {
        // externalTools has no action namespace of its own (it gates a view, not a write) — the ONLY
        // features key allowed to be absent from the dispatcher map.
        const navOnly = ['externalTools'];
        const missing = FEATURE_MODULE_KEYS.filter(k => !namespaceFeatures.includes(k) && !navOnly.includes(k));
        expect(missing, `features keys with no OPTIONAL_FEATURE_NAMESPACES entry: ${missing.join(', ')}`).toEqual([]);
    });

    it('every write-path feature is a registry key, and its label is the registry\'s name (one vocabulary)', () => {
        for (const [prefix, gate] of Object.entries(OPTIONAL_FEATURE_NAMESPACES)) {
            const m = moduleSpec(gate.feature);
            expect(m, `${prefix} gates '${gate.feature}', which lib/modules.ts does not know`).toBeDefined();
            expect(gate.source, prefix).toBe(m?.source);
            expect(gate.label, `${prefix} label must be the registry's name`).toBe(m?.name);
        }
    });

    it('the read map gates EXACTLY the enumerated subsets of each new module (handleState case names)', () => {
        const bySubset = (feature: string) => Object.entries(SUBSET_REQUIRED_FEATURE).filter(([, f]) => f === feature).map(([s]) => s).sort();
        // v16 Events EA: the Events tab and an event's page ride Operations' switch.
        expect(bySubset('operations')).toEqual(['event_detail', 'events', 'link_operation', 'link_operations', 'operation_detail', 'operations', 'operations_past', 'ops_awards_pending', 'ops_my_commends']);
        // The People Ops reads join the v15 HR reads the mounted screens still read (the application's by-id detail
        // retired with its id-ful signal).
        expect(bySubset('hr')).toEqual([
            'hr', 'hr_job_detail', 'hr_position_detail', 'hr_template_detail', 'hr_transfer_detail',
            'member_casework', 'people_case', 'people_casework', 'people_interviews', 'people_my_requests', 'people_needs_you', 'people_onboarding',
            'people_openings', 'people_ops_search', 'people_ops_setup', 'people_recruitment',
        ]);
        // The page, the picker's other kinds and the two previews join the tree; Linked from, the home, search, Wanted; a partner's
        // shared pages read behind OUR Wiki (wiki:view's module; Help's house rules are pages of the Wiki (the Wiki off, none).
        expect(bySubset('wiki')).toEqual([
            'help_house_rules', 'wiki', 'wiki_backlinks', 'wiki_classify_preview', 'wiki_delete_preview', 'wiki_drafts', 'wiki_home', 'wiki_link_targets', 'wiki_page', 'wiki_reading_check', 'wiki_search', 'wiki_wanted',
        ]);
        // Our face and the directory; a partner's kit on offer; the board, the records, sharing and its ledger CSV, the
        // inbox, a conversation and the strip; the term's page picker.
        expect(bySubset('alliances')).toEqual([
            'alliance_partners', 'link_partner_shares', 'link_partner_talk', 'link_partners',
        ]);
        expect(bySubset('fleet')).toEqual([
            'fleet', 'fleet_berth_diagram', 'fleet_berths', 'fleet_calendar', 'fleet_catalog', 'fleet_command_diagram', 'fleet_diagram', 'fleet_diagram_reading', 'fleet_diagrams', 'fleet_group_detail', 'fleet_groups', 'fleet_hangar', 'fleet_hull',
            'fleet_loans', 'fleet_maintenance', 'fleet_op_orbat', 'fleet_readiness', 'fleet_register', 'fleet_repairs', 'user_ship_detail',
        ]);
        // Every Intelligence read, advisories included; the v15 `intel` / `bulletin_detail` are retired.
        expect(bySubset('intel')).toEqual([
            'intel_advisories', 'intel_advisory_notes', 'intel_bulletin_key', 'intel_bulletins', 'intel_client_words', 'intel_eyes', 'intel_feeds', 'intel_index', 'intel_my_questions', 'intel_my_reports', 'intel_peek', 'intel_places', 'intel_queue',
            'intel_queue_count', 'intel_record', 'intel_sources', 'intel_subject', 'intel_subject_associates', 'intel_subject_records', 'intel_tasks', 'intel_watch_board',
        ]);
    });

    it('requests, dispatch and warrants are NOT behind any module switch', () => {
        for (const s of ['requests', 'requests_page', 'request_detail', 'main', 'duty', 'warrants', 'warrant_detail', 'notifications', 'user_detail']) {
            expect(SUBSET_REQUIRED_FEATURE[s], `${s} must stay ungated`).toBeUndefined();
        }
        expect(Object.keys(OPTIONAL_FEATURE_NAMESPACES)).not.toContain('request:');
        expect(Object.keys(OPTIONAL_FEATURE_NAMESPACES)).not.toContain('warrant:');
        expect(Object.keys(OPTIONAL_FEATURE_NAMESPACES)).not.toContain('duty:');
    });

    it('FEATURE_BUNDLE_SLICES narrows, never widens: every key is permission-gated too, every feature is a gated module', () => {
        const permGatedKeys = new Set(GATED_BUNDLE_SLICES.flatMap(s => s.keys));
        const readFeatures = new Set(Object.values(SUBSET_REQUIRED_FEATURE));
        expect(FEATURE_BUNDLE_SLICES.length).toBeGreaterThan(0);
        for (const slice of FEATURE_BUNDLE_SLICES) {
            expect(readFeatures.has(slice.feature), `${slice.feature} has no read gate`).toBe(true);
            expect(moduleSpec(slice.feature)?.source, slice.feature).toBe('features');
            for (const k of slice.keys) expect(permGatedKeys.has(k), `${k} is feature-stripped but not permission-gated`).toBe(true);
        }
        // The boot bundle's module slices are all covered (lib/db.ts getState spreads these).
        const stripped = new Set(FEATURE_BUNDLE_SLICES.flatMap(s => s.keys));
        // Intelligence rides no bundle (its v15 keys are retired; its reads are lazy subsets).
        for (const k of ['operations', 'operationTemplates', 'hr', 'hrConfig', 'wikiHomeConfig']) {
            expect(stripped.has(k), k).toBe(true);
        }
    });
});

// ---------------------------------------------------------------------------
// 3. The write allowlist
// ---------------------------------------------------------------------------
describe('assertFeaturesPatch — the allowlist rebuild behind admin:update_features', () => {
    const denial = (patch: unknown) => {
        try { assertFeaturesPatch(patch, ORG); } catch (e) { return e; }
        return null;
    };

    it('accepts `{ key: { enabled } }` for every features-sourced registry key (the claim seed included)', () => {
        expect(assertFeaturesPatch({ fleet: { enabled: false }, intel: { enabled: false } }, ORG)).toEqual({ fleet: { enabled: false }, intel: { enabled: false } });
        for (const k of FEATURE_MODULE_KEYS) {
            expect(assertFeaturesPatch({ [k]: { enabled: true } }, ORG)).toEqual({ [k]: { enabled: true } });
        }
    });

    it('accepts the known sub-flags and Star Comms\' provider word', () => {
        expect(assertFeaturesPatch({ marketplace: { client_visible: false, barter_enabled: true } }, ORG))
            .toEqual({ marketplace: { client_visible: false, barter_enabled: true } });
        expect(assertFeaturesPatch({ blueprints: { enabled: true, client_visible: true } }, ORG)).toEqual({ blueprints: { enabled: true, client_visible: true } });
        expect(assertFeaturesPatch({ starcomms: { provider: 'starcomms' } }, ORG)).toEqual({ starcomms: { provider: 'starcomms' } });
        expect(assertFeaturesPatch({ starcomms: { enabled: true, provider: 'livekit' } }, ORG)).toEqual({ starcomms: { enabled: true, provider: 'livekit' } });
    });

    it("takes Intelligence's landing word: 'index' or 'watch', on Intelligence alone", () => {
        expect(assertFeaturesPatch({ intel: { defaultView: 'watch' } }, ORG)).toEqual({ intel: { defaultView: 'watch' } });
        expect(assertFeaturesPatch({ intel: { enabled: true, defaultView: 'index' } }, ORG)).toEqual({ intel: { enabled: true, defaultView: 'index' } });
        for (const patch of [{ intel: { defaultView: 'map' } }, { intel: { defaultView: true } }, { fleet: { defaultView: 'watch' } }]) {
            expect(denial(patch), JSON.stringify(patch)).toBeInstanceOf(SecurityDenial);
        }
    });

    it('refuses an unknown key — Government included (its switch is gov:update_feature_config)', () => {
        for (const patch of [{ government: { enabled: true } }, { evil: { enabled: true } }, { Operations: { enabled: true } }]) {
            const e = denial(patch);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect((e as InstanceType<typeof SecurityDenial>).message).toBe('Unknown module.');
            expect((e as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.features.unknown_key');
        }
    });

    it('refuses a malformed value: a bare boolean, an array, a nested blob, a non-boolean flag, a stowaway key', () => {
        for (const patch of [
            { marketplace: true },
            { marketplace: [true] },
            { marketplace: null },
            { marketplace: { enabled: 'yes' } },
            { marketplace: { enabled: 1 } },
            { marketplace: { secret_beta_key: 'sk-live' } },
            { marketplace: { enabled: true, nested: { deeper: true } } },
            { starcomms: { provider: 'discord' } },
            { marketplace: { provider: 'livekit' } },   // provider is Star Comms' word only
            'marketplace',
            [{ marketplace: { enabled: true } }],
            null,
        ]) {
            expect(denial(patch), JSON.stringify(patch)).toBeInstanceOf(SecurityDenial);
        }
    });

    it('never echoes the client-supplied key into the audit fields (data minimisation)', () => {
        const e = denial({ 'sk-live-should-not-travel': { enabled: true } }) as InstanceType<typeof SecurityDenial>;
        expect(Object.keys(e.auditFields)).toEqual(['organizationId']);
        expect(JSON.stringify(e.auditFields)).not.toContain('sk-live');
    });

    it('refuses the WHOLE patch when one key is bad — a valid sibling does not slip through', () => {
        expect(denial({ fleet: { enabled: false }, evil: { enabled: true } })).toBeInstanceOf(SecurityDenial);
    });
});

describe('updateOrgFeatures — nothing is written or broadcast for a refused patch', () => {
    it('refuses before the read: no UPDATE, no features_update', async () => {
        h.orgRows[ORG] = { features: { marketplace: { enabled: true } } };
        await expect(updateOrgFeatures({ evil: { enabled: true } }, ORG)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.updates).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('merges a valid patch one level deep, writes it org-scoped, and emits the id-less features_update', async () => {
        h.orgRows[ORG] = { features: { marketplace: { enabled: true, client_visible: true } } };
        const answer = await updateOrgFeatures({ marketplace: { barter_enabled: true }, fleet: { enabled: false } }, ORG);
        expect(h.updates).toHaveLength(1);
        // The answer is the tree as stored, which the console draws its switch from.
        expect({ features: answer }).toEqual(h.updates[0].row);
        expect(h.updates[0].table).toBe('organizations');
        // Org-scoped, and only onto the switches as read.
        expect(h.updates[0].filters).toEqual([['id', ORG], ['features.eq', JSON.stringify({ marketplace: { enabled: true, client_visible: true } })]]);
        expect(h.updates[0].row).toEqual({ features: { marketplace: { enabled: true, client_visible: true, barter_enabled: true }, fleet: { enabled: false } } });
        expect(h.broadcasts).toEqual([{ orgId: ORG, event: 'features_update', payload: { flagsUpdated: true } }]);
    });

    it('an empty patch is a no-op (no write, no broadcast) and a missing org fails closed', async () => {
        expect(await updateOrgFeatures({}, ORG)).toBeUndefined();
        expect(h.updates).toEqual([]);
        expect(h.broadcasts).toEqual([]);
        await expect(updateOrgFeatures({ fleet: { enabled: true } }, undefined)).rejects.toThrow(/organizationId is required/);
    });
});

// ---------------------------------------------------------------------------
// 4. The server primitive
// ---------------------------------------------------------------------------
describe('isModuleOn — the registry default against the org row', () => {
    it('an org at `features = {}` has every default-ON module on and every default-OFF module off', async () => {
        h.orgRows[ORG] = { features: {} };
        for (const k of NEW_FEATURE_KEYS) expect(await isModuleOn(ORG, k), k).toBe(true);
        expect(await isModuleOn(ORG, 'externalTools')).toBe(true);
        for (const k of ['marketplace', 'academy', 'finances', 'warehouse', 'quartermaster', 'blueprints', 'starcomms']) {
            expect(await isModuleOn(ORG, k), k).toBe(false);
        }
    });

    it('`enabled: false` switches a default-ON module off; `enabled: true` switches a default-OFF one on', async () => {
        h.orgRows[ORG] = { features: { operations: { enabled: false }, finances: { enabled: true } } };
        expect(await isModuleOn(ORG, 'operations')).toBe(false);
        expect(await isModuleOn(ORG, 'hr')).toBe(true);
        expect(await isModuleOn(ORG, 'finances')).toBe(true);
    });

    it('fails CLOSED: no org, no row, or a transient read error → false', async () => {
        expect(await isModuleOn(undefined, 'operations')).toBe(false);
        expect(await isModuleOn(ORG, 'operations')).toBe(false); // no row
        invalidateFeatureCache(ORG);
        h.orgRows[ORG] = { features: {} };
        h.readError = { code: 'PGRST000', message: 'pool exhausted' };
        expect(await isModuleOn(ORG, 'operations')).toBe(false);
        // …and nothing was cached, so the next call sees the recovered row.
        h.readError = null;
        expect(await isModuleOn(ORG, 'operations')).toBe(true);
    });

    it('delegates Government to its settings row rather than reading features', async () => {
        h.orgRows[ORG] = { features: { government: { enabled: true } } };
        h.govRows[ORG] = null;
        expect(await isModuleOn(ORG, 'government')).toBe(false);
        invalidateGovernmentEnabledCache(ORG);
        h.govRows[ORG] = { value: { enabled: true } };
        expect(await isModuleOn(ORG, 'government')).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// The READER's switch, which never says "off" for "could not tell"
// ---------------------------------------------------------------------------
describe('moduleSwitchOf — on, off, or null when the switch could not be read', () => {
    const { moduleSwitchOf } = common;

    it('the same registry rule as isModuleOn when the row reads', async () => {
        h.orgRows[ORG] = { features: { operations: { enabled: false }, finances: { enabled: true } } };
        expect(await moduleSwitchOf(ORG, 'operations')).toBe(false);
        expect(await moduleSwitchOf(ORG, 'hr')).toBe(true);
        expect(await moduleSwitchOf(ORG, 'finances')).toBe(true);
        expect(await moduleSwitchOf(ORG, 'marketplace')).toBe(false);
    });

    it('a failed features read is NULL (isModuleOn folds it to off), and is not cached', async () => {
        h.orgRows[ORG] = { features: {} };
        h.readError = { code: 'PGRST000', message: 'pool exhausted' };
        expect(await moduleSwitchOf(ORG, 'operations')).toBeNull();
        expect(await isModuleOn(ORG, 'operations')).toBe(false);
        h.readError = null;
        expect(await moduleSwitchOf(ORG, 'operations')).toBe(true);
    });

    it('Government: its settings row decides; a failed read is NULL, never "off"; isGovernmentEnabled still fails closed', async () => {
        h.govRows[ORG] = { value: { enabled: true } };
        expect(await moduleSwitchOf(ORG, 'government')).toBe(true);
        invalidateGovernmentEnabledCache(ORG);
        h.govRows[ORG] = null;
        expect(await moduleSwitchOf(ORG, 'government')).toBe(false);
        invalidateGovernmentEnabledCache(ORG);
        h.readError = { code: 'PGRST000', message: 'pool exhausted' };
        expect(await moduleSwitchOf(ORG, 'government')).toBeNull();
        expect(await common.isGovernmentEnabled(ORG)).toBe(false);
        h.readError = null;
        h.govRows[ORG] = { value: { enabled: true } };
        expect(await moduleSwitchOf(ORG, 'government')).toBe(true);
    });

    it('no org is off', async () => {
        expect(await moduleSwitchOf(undefined, 'operations')).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// 5. The switches inside Marketplace's row, and the org selling save
// ---------------------------------------------------------------------------
describe('MODULE_SWITCHES: the two switches beside "Marketplace on"', () => {
    it('are part-trade and the org trading as itself (Finances needed), both inside a registry module', () => {
        expect(moduleSwitches('marketplace').map(s => [s.flag, s.name, s.needs ?? []])).toEqual([
            ['barter_enabled', 'Part-trade in goods', []],
            ['org_selling', 'The org trades as itself', ['finances']],
        ]);
        for (const s of MODULE_SWITCHES) {
            expect(moduleSpec(s.module)?.source, s.flag).toBe('features');
            for (const n of s.needs ?? []) expect(moduleSpec(n), n).toBeTruthy();
        }
        expect(Object.isFrozen(MODULE_SWITCHES)).toBe(true);
    });

    it('switchOn: its module on, its own flag true, and every module it needs on; the flag is kept, never cleared', () => {
        const on = { marketplace: { enabled: true, org_selling: true }, finances: { enabled: true } };
        expect(switchOn(on, 'marketplace', 'org_selling')).toBe(true);
        expect(switchOn({ ...on, finances: { enabled: false } }, 'marketplace', 'org_selling')).toBe(false);
        expect(switchOn({ marketplace: { enabled: true, org_selling: true } } as never, 'marketplace', 'org_selling')).toBe(false);
        expect(switchOn({ ...on, marketplace: { enabled: false, org_selling: true } } as never, 'marketplace', 'org_selling')).toBe(false);
        expect(switchOn({ ...on, marketplace: { enabled: true } }, 'marketplace', 'org_selling')).toBe(false);
        expect(switchOn({ ...on, marketplace: { enabled: true, org_selling: 'yes' } } as never, 'marketplace', 'org_selling')).toBe(false);
        // A flag the registry never declared reads off.
        expect(switchOn({ marketplace: { enabled: true, stowaway: true } } as never, 'marketplace', 'stowaway')).toBe(false);
        // Trading beyond the org, saved on by an older version, reads off too.
        expect(switchOn({ marketplace: { enabled: true, cross_org_visible: true } } as never, 'marketplace', 'cross_org_visible')).toBe(false);
    });

    it('isModuleSwitchOn reads the org row the same way, and a missing org throws', async () => {
        h.orgRows[ORG] = { features: { marketplace: { enabled: true, org_selling: true }, finances: { enabled: true } } };
        expect(await isModuleSwitchOn(ORG, 'marketplace', 'org_selling')).toBe(true);
        invalidateFeatureCache(ORG);
        h.orgRows[ORG] = { features: { marketplace: { enabled: true, org_selling: true } } };
        expect(await isModuleSwitchOn(ORG, 'marketplace', 'org_selling')).toBe(false);
        await expect(isModuleSwitchOn(undefined, 'marketplace', 'org_selling')).rejects.toThrow(/organizationId is required/);
    });
});

describe('assertFeaturesPatch: org selling and the default account, on Marketplace alone', () => {
    const denial = (patch: unknown) => { try { assertFeaturesPatch(patch, ORG); } catch (e) { return e; } return null; };

    it('takes org_selling (a boolean) and default_account_id (an id or null) on Marketplace', () => {
        expect(assertFeaturesPatch({ marketplace: { org_selling: true, default_account_id: 12 } }, ORG)).toEqual({ marketplace: { org_selling: true, default_account_id: 12 } });
        expect(assertFeaturesPatch({ marketplace: { org_selling: false, default_account_id: null } }, ORG)).toEqual({ marketplace: { org_selling: false, default_account_id: null } });
    });

    it('refuses them anywhere else, and any other value', () => {
        for (const patch of [
            { blueprints: { org_selling: true } }, { finances: { default_account_id: 12 } },
            { marketplace: { org_selling: 'on' } }, { marketplace: { org_selling: 1 } },
            { marketplace: { default_account_id: '12' } }, { marketplace: { default_account_id: 0 } },
            { marketplace: { default_account_id: 1.5 } }, { marketplace: { default_account_id: -3 } },
        ]) {
            expect(denial(patch), JSON.stringify(patch)).toBeInstanceOf(SecurityDenial);
        }
    });
});

describe('updateOrgFeatures: org selling on needs Finances on and an active default account of the org', () => {
    const OTHER = '22222222-2222-4222-8222-222222222222';
    const refusalOf = async (patch: Record<string, unknown>) => {
        try { await updateOrgFeatures(patch, ORG); } catch (e) { return e as InstanceType<typeof RenderableDenial>; }
        return null;
    };
    beforeEach(() => {
        h.accounts = [
            { id: 12, organization_id: ORG, is_active: true },
            { id: 13, organization_id: ORG, is_active: false },
            { id: 99, organization_id: OTHER, is_active: true },
        ];
    });

    it('turns on with Finances on and an active account of the org, in one save or two', async () => {
        h.orgRows[ORG] = { features: { marketplace: { enabled: true } } };
        await updateOrgFeatures({ marketplace: { org_selling: true, default_account_id: 12 }, finances: { enabled: true } }, ORG);
        expect(h.updates[0].row).toEqual({ features: { marketplace: { enabled: true, org_selling: true, default_account_id: 12 }, finances: { enabled: true } } });

        h.updates = [];
        invalidateFeatureCache(ORG);
        h.orgRows[ORG] = { features: { marketplace: { enabled: true, default_account_id: 12 }, finances: { enabled: true } } };
        await updateOrgFeatures({ marketplace: { org_selling: true } }, ORG);
        expect(h.updates).toHaveLength(1);
    });

    it('is refused in words without Finances on, and nothing is written', async () => {
        h.orgRows[ORG] = { features: { marketplace: { enabled: true } } };
        const e = await refusalOf({ marketplace: { org_selling: true, default_account_id: 12 } });
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'SELLING_NEEDS_FINANCES', httpStatus: 409, message: MARKETPLACE_WORDS.SELLING_NEEDS_FINANCES.words });
        expect(h.updates).toEqual([]);
    });

    it('is refused in words without a default account, or with an archived one, and nothing is written', async () => {
        h.orgRows[ORG] = { features: { marketplace: { enabled: true }, finances: { enabled: true } } };
        expect(await refusalOf({ marketplace: { org_selling: true } })).toMatchObject({ clientCode: 'SELLING_NEEDS_ACCOUNT', httpStatus: 409, message: MARKETPLACE_WORDS.SELLING_NEEDS_ACCOUNT.words });
        expect(await refusalOf({ marketplace: { org_selling: true, default_account_id: 13 } })).toMatchObject({ clientCode: 'SELLING_NEEDS_ACCOUNT' });
        // Clearing the account while the org sells is the same save.
        invalidateFeatureCache(ORG);
        h.orgRows[ORG] = { features: { marketplace: { enabled: true, org_selling: true, default_account_id: 12 }, finances: { enabled: true } } };
        expect(await refusalOf({ marketplace: { default_account_id: null } })).toMatchObject({ clientCode: 'SELLING_NEEDS_ACCOUNT' });
        // An account stored before it was archived is re-read when org selling is turned on.
        invalidateFeatureCache(ORG);
        h.orgRows[ORG] = { features: { marketplace: { enabled: true, default_account_id: 13 }, finances: { enabled: true } } };
        expect(await refusalOf({ marketplace: { org_selling: true } })).toMatchObject({ clientCode: 'SELLING_NEEDS_ACCOUNT' });
        expect(h.updates).toEqual([]);
    });

    it("another org's account is a cross-org denial, whether or not the org sells", async () => {
        h.orgRows[ORG] = { features: { marketplace: { enabled: true }, finances: { enabled: true } } };
        for (const patch of [{ marketplace: { default_account_id: 99 } }, { marketplace: { org_selling: true, default_account_id: 99 } }]) {
            const e = await refusalOf(patch);
            expect(e).toBeInstanceOf(SecurityDenial);
            expect((e as unknown as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
        }
        expect(h.updates).toEqual([]);
    });

    it('turning Finances off is never refused for it: org selling then reads off and its flag is kept', async () => {
        h.orgRows[ORG] = { features: { marketplace: { enabled: true, org_selling: true, default_account_id: 12 }, finances: { enabled: true } } };
        await updateOrgFeatures({ finances: { enabled: false } }, ORG);
        const written = (h.updates[0].row as { features: Record<string, unknown> }).features;
        expect(written.marketplace).toEqual({ enabled: true, org_selling: true, default_account_id: 12 });
        expect(switchOn(written as never, 'marketplace', 'org_selling')).toBe(false);
    });

    it('turning org selling off, or naming a live account while off, needs nothing else', async () => {
        h.orgRows[ORG] = { features: { marketplace: { enabled: true, org_selling: true } } };
        await updateOrgFeatures({ marketplace: { org_selling: false } }, ORG);
        invalidateFeatureCache(ORG);
        h.orgRows[ORG] = { features: { marketplace: { enabled: true, org_selling: false } } };
        await updateOrgFeatures({ marketplace: { default_account_id: 12 } }, ORG);
        expect(h.updates).toHaveLength(2);
    });
});
