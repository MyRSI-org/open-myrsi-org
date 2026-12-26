// The v16 tables that have no organization_id because they are not a tenant's. support_threads groups reports across orgs and is read
// only through /api/portal, assertPlatformAdmin. The ONE named exemption to "a v16 table carries organization_id NOT NULL REFERENCES
// organizations(id)", and it covers that clause ALONE: RLS, the deny policy, the REVOKE, the to_regclass back-port and every absence
// check still bind. Any other table listed here goes red.
export const PLATFORM_TABLES = ['support_threads'] as const;

/** The v16 file that may create one, by its name after the number (046 may be renumbered at merge). */
export const PLATFORM_TABLE_FILE = /^\d{3}-help-and-feedback\.sql$/;

export const isPlatformTable = (file: string, table: string): boolean =>
    PLATFORM_TABLE_FILE.test(file) && (PLATFORM_TABLES as readonly string[]).includes(table);
