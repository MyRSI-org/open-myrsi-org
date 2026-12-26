/**
 * The modules registry — the ONE vocabulary for what an org runs.
 *
 * Every other place that asks "is this module on?" reads THIS table:
 *   - the dispatcher's write gate (api/services.ts OPTIONAL_FEATURE_NAMESPACES → db.isModuleOn),
 *   - the query read gate + the boot-bundle strip (api/query.ts SUBSET_REQUIRED_FEATURE → db.isModuleOn),
 *   - the write allowlist (lib/db/organizations.ts updateOrgFeatures — a key not here is refused),
 *   - the export header.
 *   - the sidebar / ⌘K / deep-link gate (lib/navManifest.ts → moduleOn),
 *   - the admin console's Modules page (components/views/admin/console/modules/) and the setup wizard's
 *     features step, which draw their rows from MODULES in this order.
 *
 * Dependency-free on purpose: it is imported by BOTH programs (the Node16 server and the Vite
 * client), so it must never pull React, Supabase or a node built-in.
 *
 * THE DEFAULT: an org's truth is `organizations.features`, a JSONB that nothing seeds — every org
 * that exists today sits at `{}`. The six keys this registry adds (NEW_FEATURE_KEYS) are therefore
 * `defaultOn: true`: absent means ON, so no existing org goes dark on deploy. The fundamentals arrive
 * on and can be switched off in the same breath. The pre-existing keys keep the semantic they always
 * had — `enabled === true` for the seven that were off until asked, absent-means-on for
 * externalTools.
 *
 * Government is the one module whose switch is NOT in `features`: it lives in
 * `settings.governmentsConfig` (lib/db/common.ts isGovernmentEnabled, written by
 * `gov:update_feature_config`). 'government'` tells every consumer to read it from its own
 * place; `moduleOn()` below is for `source.
 *
 * Described by its work, never its tier: `does` is what the org would DO with the module, and
 * nothing here is a plan, a badge or a lock. The six pre-existing keys the canvas does not draw
 * carry a `does` written in the same register (flagged to the owner as builder copy).
 */

export type ModuleKind = 'fundamental' | 'recommended' | 'later';

export interface ModuleSpec {
    /** The `organizations.features` key (or 'government' for the settings-sourced outlier). */
    key: string;
    /** The word the org sees. */
    name: string;
    /** What the org does with it — a sentence, never a tier. */
    does: string;
    /** fa- class without the `fa-solid` family prefix. */
    icon: string;
    kind: ModuleKind;
    /** Where the switch lives: the features JSONB, or settings.governmentsConfig. */
    source: 'features' | 'government';
    /**
     * Absent-means-on when true; absent-means-off when false. A PARENT's absent value is the OR of its children's own
     * switches instead (see `moduleOn`), whatever this says.
     */
    defaultOn: boolean;
    /** The DashboardApp view key the module owns in the sidebar, when it has one. */
    nav?: string;
    /**
     * The parent switch this module sits under: the module is on only while its parent is on too. Logistics is the
     * one parent (Quartermaster, Warehouse, Blueprints).
     */
    parent?: string;
}

const spec = (m: ModuleSpec): ModuleSpec => Object.freeze({ ...m });

/**
 * Canon order: the four fundamentals, the three recommended, the three "in Admin when you
 * want it"; then the pre-existing keys the canvas does not draw.
 */
export const MODULES: readonly ModuleSpec[] = Object.freeze([
    // --- THE FUNDAMENTALS · on, and you can turn them off ---------------------------------
    spec({ key: 'operations', name: 'Operations', does: 'Plan an operation, fill its seats, run it, debrief it, pay it out.', icon: 'fa-crosshairs', kind: 'fundamental', source: 'features', defaultOn: true, nav: 'operations' }),
    spec({ key: 'hr', name: 'People Ops', does: 'Recruit, onboard and look after your people, and keep their casework.', icon: 'fa-user-plus', kind: 'fundamental', source: 'features', defaultOn: true, nav: 'hr' }),
    spec({ key: 'wiki', name: 'Wiki', does: 'Write down how your org does things, so it survives people leaving.', icon: 'fa-book', kind: 'fundamental', source: 'features', defaultOn: true, nav: 'wiki' }),
    spec({ key: 'alliances', name: 'Alliances', does: 'Pair with other orgs on their own servers, and choose what they may see.', icon: 'fa-handshake', kind: 'fundamental', source: 'features', defaultOn: true, nav: 'alliances' }),
    // --- SUGGESTED · off until you say -------------------------------------------------------
    // Fleet is default-ON here (an existing org's fleet must not vanish on deploy).
    spec({ key: 'fleet', name: 'Fleet', does: 'Track the ships your org and its members actually have.', icon: 'fa-rocket', kind: 'recommended', source: 'features', defaultOn: true, nav: 'fleet' }),
    spec({ key: 'academy', name: 'Academy', does: 'Run courses, sign people off, keep certifications current.', icon: 'fa-graduation-cap', kind: 'recommended', source: 'features', defaultOn: false, nav: 'academy' }),
    spec({ key: 'finances', name: 'Finances', does: 'Hold a treasury, record deposits, settle payouts.', icon: 'fa-coins', kind: 'recommended', source: 'features', defaultOn: false, nav: 'finances' }),
    // --- IN ADMIN WHEN YOU WANT IT -----------------------------------------------------------
    spec({ key: 'marketplace', name: 'Marketplace', does: 'List what you have and what you want.', icon: 'fa-store', kind: 'later', source: 'features', defaultOn: false, nav: 'marketplace' }),
    spec({ key: 'government', name: 'Government', does: 'Elections, offices, legislation, and a tribunal if you want one.', icon: 'fa-landmark', kind: 'later', source: 'government', defaultOn: false, nav: 'government' }),
    // Intelligence is default-ON for the same reason as Fleet: every existing org has it today.
    spec({ key: 'intel', name: 'Intelligence', does: 'Keep a record of who is dangerous, and share it with allies.', icon: 'fa-eye', kind: 'later', source: 'features', defaultOn: true, nav: 'intel' }),
    // --- The keys that existed before the canvas (not drawn on 17f; Logistics is a STORED parent switch over the three
    // stores features. Its absent value is the OR of its children's own switches, so no org's mix changes on deploy; a
    // child is on only while Logistics is on too. `does` is 1m's words for each.
    spec({ key: 'logistics', name: 'Logistics', does: 'The hub, the shared place list and the movement ledger.', icon: 'fa-truck-ramp-box', kind: 'later', source: 'features', defaultOn: false, nav: 'logistics' }),
    // Each store's glyph is lib/navManifest.ts STORE_ICON (this file is dependency-free, so it is restated; tests/logisticsStores.test.ts holds them equal).
    spec({ key: 'quartermaster', name: 'Quartermaster', does: 'Kit issued to people, with a Q-Record each.', icon: 'fa-shield-halved', kind: 'later', source: 'features', defaultOn: false, nav: 'quartermaster', parent: 'logistics' }),
    spec({ key: 'warehouse', name: 'Warehouse', does: 'Bulk commodities in SCU, over the game catalogue.', icon: 'fa-boxes-stacked', kind: 'later', source: 'features', defaultOn: false, nav: 'warehouse', parent: 'logistics' }),
    spec({ key: 'blueprints', name: 'Blueprints', does: 'Crafting requests and a registry of who can craft what.', icon: 'fa-scroll', kind: 'later', source: 'features', defaultOn: false, nav: 'blueprints', parent: 'logistics' }),
    spec({ key: 'starcomms', name: 'Star Comms', does: 'Connect an external Star Comms shard for live net status and the operator roster.', icon: 'fa-satellite-dish', kind: 'later', source: 'features', defaultOn: false }),
    spec({ key: 'externalTools', name: 'External Tools', does: 'Keep a launcher of the third-party tools your members actually use.', icon: 'fa-toolbox', kind: 'later', source: 'features', defaultOn: true, nav: 'external-tools' }),
]);

/**
 * The six `features` keys this turn adds for modules that were permission-only before. ALL
 * default-ON: every existing org sits at `features = {}` and must not go dark on deploy.
 */
export const NEW_FEATURE_KEYS = ['operations', 'hr', 'wiki', 'alliances', 'fleet', 'intel'] as const;

/** Every key whose switch lives in the `organizations.features` JSONB — the write allowlist. */
export const FEATURE_MODULE_KEYS: readonly string[] = Object.freeze(
    MODULES.filter(m => m.source === 'features').map(m => m.key),
);

/** `features` keys whose module was removed. */
export const RETIRED_FEATURE_KEYS: readonly string[] = Object.freeze(['leaderboard']);

/** The registry row for `key`, or undefined for a key this registry does not know. */
export function moduleSpec(key: string): ModuleSpec | undefined {
    return MODULES.find(m => m.key === key);
}

/** The modules that sit under `parent`, in registry order. */
export function childModules(parent: string): readonly ModuleSpec[] {
    return MODULES.filter(m => m.parent === parent);
}

/**
 * A switch that sits INSIDE a module's `features` row: a boolean flag beside `enabled`, on only while its module is
 * on, its own flag is on, and every module it `needs` is on. The flag is kept as stored when a module it needs goes
 * off; it simply reads off until that module is back (each requirement sits on the switch that needs it, never on the
 * other switch). Marketplace's three beside "Marketplace on": part-trade in goods, the org trades as itself, trade
 * beyond this org. The Client sub-toggle (`client_visible`) is not one of these: it decides who reaches the namespace
 * (api/services.ts CLIENT_VISIBILITY_SUBTOGGLE), not what the org does.
 */
export interface ModuleSwitchSpec {
    /** The module whose `features` row holds the flag. */
    module: string;
    /** The flag's key in that row. */
    flag: string;
    /** The word the org sees on Admin › Modules. */
    name: string;
    /** Modules that must be on for the switch to read on. */
    needs?: readonly string[];
}

export const MODULE_SWITCHES: readonly ModuleSwitchSpec[] = Object.freeze([
    Object.freeze({ module: 'marketplace', flag: 'barter_enabled', name: 'Part-trade in goods' }),
    // Org selling: Finances on, and a default account (the account is checked where it is saved,
    // lib/db/organizations.ts updateOrgFeatures; it is a row, not a module).
    Object.freeze({ module: 'marketplace', flag: 'org_selling', name: 'The org trades as itself', needs: Object.freeze(['finances']) }),
]);

/** The switches inside `module`'s row, in registry order. */
export function moduleSwitches(module: string): readonly ModuleSwitchSpec[] {
    return MODULE_SWITCHES.filter(s => s.module === module);
}

type FeaturesBlob = Record<string, { enabled?: boolean } | undefined> | undefined;

/** A module's OWN switch, its parent aside: `defaultOn ? enabled !== false : enabled === true`. */
function ownSwitch(features: FeaturesBlob, key: string, found: ModuleSpec | undefined): boolean {
    const enabled = features?.[key]?.enabled;
    return found?.defaultOn === true ? enabled !== false : enabled === true;
}

/**
 * Is a `features`-sourced module on, given the org's `features` blob as the boot bundle carries
 * it (`orgMeta.features`)?  `defaultOn ? enabled !== false : enabled === true` — a key the
 * registry does not know is read absent-means-off, which is what `hasFeature` always did.
 * NOT for Government: its switch is `settings.governmentsConfig.enabled`, read from there — a
 * settings-sourced key answers `false` here whatever the blob claims, so a `features` row can
 * never switch on a module whose switch lives elsewhere.
 *
 * A PARENT: its stored switch when it has one (`enabled` true or false); absent, it is on when any child's OWN switch
 * is, so an org that never touched it keeps exactly the stores it ran. A CHILD is on only when its own switch AND its
 * parent are — the ONE rule the dispatcher, the read gate, the boot strip, the nav and the client all read through
 * here.
 */
export function moduleOn(
    features: FeaturesBlob,
    key: string,
): boolean {
    const found = moduleSpec(key);
    if (found?.source === 'government') return false;
    const children = childModules(key);
    if (children.length > 0) {
        const stored = features?.[key]?.enabled;
        if (typeof stored === 'boolean') return stored;
        return children.some(c => ownSwitch(features, c.key, c));
    }
    if (!ownSwitch(features, key, found)) return false;
    return found?.parent ? moduleOn(features, found.parent) : true;
}

/**
 * Is a switch inside a module on (MODULE_SWITCHES)? Its module on, its own flag `true` (absent is off), and every
 * module it needs on. A flag the registry does not list reads off, so nothing reads a switch it never declared.
 */
export function switchOn(features: FeaturesBlob, module: string, flag: string): boolean {
    const found = MODULE_SWITCHES.find(s => s.module === module && s.flag === flag);
    if (!found || !moduleOn(features, module)) return false;
    const own = (features?.[module] as Record<string, unknown> | undefined)?.[flag];
    if (own !== true) return false;
    return (found.needs ?? []).every(n => moduleOn(features, n));
}
