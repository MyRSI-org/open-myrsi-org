// The org settings keys (the `settings` table, one row per org and key), placed: each key a member's answer may carry, and
// each the server keeps to itself. Import-free, so a test or any server module can read it.
//
// getAllSettings overlays EVERY stored row onto the blob, and the boot bundle, `main` and `subset=settings` used to spread
// that blob whole, so a key nobody had placed (a new writer, a v15 row, a hand-edited row) reached every member, Clients
// included. memberSettingsOf rebuilds the blob from MEMBER_VISIBLE_SETTING_KEYS instead: an unplaced key drops by default.
// Each kept key is still rebuilt field by field by stripSecrets and gated by GATED_BUNDLE_SLICES (api/query.ts).
// tests/settingsKeyWriters.test.ts holds every writer of the table to its reviewed keys and every key to one of the lists.

/** The keys a member's answer may carry (the boot, the no-subset bundle, `main`, `subset=settings`): what the screens read. */
export const MEMBER_VISIBLE_SETTING_KEYS: readonly string[] = Object.freeze([
    'brandingConfig', 'themeConfig', 'discordConfig', 'heroCardConfig', 'openGraphConfig', 'publicPageConfig',
    'radioConfig', 'starCommsConfig', 'aiConfig', 'wikiHomeConfig', 'fleetConfig',
    'governmentsConfig', 'operationsConfig', 'setupState',
    // Gated to their readers (GATED_BUNDLE_SLICES: hr:view, finance:manage) and refused a Client by role id.
    'hrConfig', 'financesConfig',
]);

/**
 * The keys only the server reads: secrets, the setup code, the server's own config, the outbound sharing ceiling, the
 * broadcast text (read through its own action), `active_eam`, a v15 row nothing writes any more, `brandingMove`, the
 * record of what the move from Our face changed (read only through `branding_face`, lib/db/brandIdentity.ts), and
 * `peopleOpsRecusal`, People Ops' chain scope (read by the recusal reads and, for hr:admin, `people_ops_setup`).
 */
export const SERVER_ONLY_SETTING_KEYS: readonly string[] = Object.freeze([
    // The partner link: our card and its pace
    'allianceSelfProfile', 'allianceSyncConfig',
    'admin_setup_code', 'geminiKey', 'uexKey', 'systemConfig', 'intelSharingConfig', 'system_broadcast', 'active_eam', 'brandingMove',
    'peopleOpsRecusal',
    // This edition's own: the database's version and what its upgrade said, the first-start work, and who agreed to the licence.
    'schema_version', 'upgraded_from', 'upgrade_notes', 'first_start', 'licence_accepted', 'upgrade_notes_seen', 'open_secret_motions', 'allianceLocalPairingCode',
    // The connection to myrsi.org: its key, and how it stands
    'myrsiLinkKey', 'myrsiLink',
    // Where the org came from: written by the import's own transaction (import.sql).
    'imported_org',
]);

const MEMBER_VISIBLE = new Set(MEMBER_VISIBLE_SETTING_KEYS);

/** The settings blob as a member may receive it: the placed keys alone, an unplaced key dropped. */
export function memberSettingsOf(blob: unknown): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!blob || typeof blob !== 'object') return out;
    for (const [key, value] of Object.entries(blob as Record<string, unknown>)) {
        if (MEMBER_VISIBLE.has(key)) out[key] = value;
    }
    return out;
}
