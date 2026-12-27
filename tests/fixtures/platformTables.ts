// The v16 tables that have no organization_id because they are not a tenant's. support_threads groups reports across orgs and is read only through
// /api/portal, assertPlatformAdmin. They hang on a platform account, never on an org, and a row gives no right over one. The named exemptions to "a
// v16 table carries organization_id NOT NULL REFERENCES organizations(id)", and they cover that clause ALONE: RLS, the deny policy, the REVOKE, the
// to_regclass back-port and every absence check still bind. Any other table listed here goes red.
const OUTSIDE = /^\d{3}-outside-allies\.sql$/;
/** Each table and the one v16 file that may create it, by its name after the number. */
const PLATFORM_TABLE_FILES = {
    support_threads: /^\d{3}-help-and-feedback\.sql$/,
    outside_orgs: OUTSIDE, outside_asks: OUTSIDE, outside_waiting: OUTSIDE,
} as const;

export const PLATFORM_TABLES = Object.keys(PLATFORM_TABLE_FILES) as Array<keyof typeof PLATFORM_TABLE_FILES>;

export const isPlatformTable = (file: string, table: string): boolean =>
    Object.hasOwn(PLATFORM_TABLE_FILES, table) && PLATFORM_TABLE_FILES[table as keyof typeof PLATFORM_TABLE_FILES].test(file);
