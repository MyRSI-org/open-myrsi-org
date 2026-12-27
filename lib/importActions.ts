// The actions whose body is a whole file. The browser names one of these in a header (services/apiService.ts rpc), so the
// server can decide what it will hold before it holds any of it (api/importBody.ts). Shared with the browser: imports nothing.

/** The header a file import names its action in. A page cannot send it across origins without a preflight we never grant. */
export const IMPORT_ACTION_HEADER = 'X-MyRSI-Action';

/** Every action that sends a whole file: the wiki's bundle, the warehouse catalogue, the three achievement lists. */
export const IMPORT_ACTIONS = [
    'wiki:import_pages',
    'warehouse:preview_import_catalog',
    'warehouse:import_catalog',
    'admin:preview_specializations_import',
    'admin:bulk_import_specializations',
    'admin:preview_certifications_import',
    'admin:bulk_import_certifications',
    'admin:preview_commendations_import',
    'admin:bulk_import_commendations',
    'admin:import_part',
] as const;
export type ImportAction = typeof IMPORT_ACTIONS[number];

export const isImportAction = (action: unknown): action is ImportAction =>
    typeof action === 'string' && (IMPORT_ACTIONS as readonly string[]).includes(action);
