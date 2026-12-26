import { withJsonPathItems } from '../helpers/fakePostgrest';

/**
 * A small in-memory stand-in for the service client, for lib/db/notificationRooms.ts's reads: `from(table).select(…)
 * .eq(…)….maybeSingle()` over seeded rows, applying every `eq` as a filter (so a dropped org filter reads another
 * org's row, or two rows, and the test sees it), a read error per table, and a log of the filters asked for.
 */
export interface RoomsDbState {
    tables: Map<string, Array<Record<string, unknown>>>;
    errors: Set<string>;
    filters: Array<{ table: string; col: string; val: unknown }>;
}

export const roomsDbState = (): RoomsDbState => ({ tables: new Map(), errors: new Set(), filters: [] });

export function fakeRoomsSupabase(state: RoomsDbState) {
    return {
        from(table: string) {
            const eqs: Array<[string, unknown]> = [];
            let cols = '';
            const q = {
                select: (c?: string) => { cols = c ?? ''; return q; },
                eq: (col: string, val: unknown) => {
                    eqs.push([col, val]);
                    state.filters.push({ table, col, val });
                    return q;
                },
                maybeSingle: async () => {
                    if (state.errors.has(table)) return { data: null, error: { code: 'XX000', message: 'read failed' } };
                    const rows = (state.tables.get(table) ?? []).filter((r) => eqs.every(([c, v]) => r[c] === v));
                    if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'more than one row' } };
                    // A JSON path item of the select (`alias:value->field`) answers beside the row, as PostgREST names it.
                    return { data: rows[0] ? withJsonPathItems(rows[0], cols) : null, error: null };
                },
            };
            return q;
        },
    };
}

/** Seed one org: its settings blobs and its slug. */
export function seedOrg(state: RoomsDbState, org: { id: string; slug?: string | null; discordConfig?: Record<string, unknown>; systemConfig?: Record<string, unknown> }) {
    const settings = state.tables.get('settings') ?? [];
    if (org.discordConfig) settings.push({ organization_id: org.id, key: 'discordConfig', value: org.discordConfig });
    if (org.systemConfig) settings.push({ organization_id: org.id, key: 'systemConfig', value: org.systemConfig });
    state.tables.set('settings', settings);
    const orgs = state.tables.get('organizations') ?? [];
    orgs.push({ id: org.id, slug: org.slug ?? null });
    state.tables.set('organizations', orgs);
}

/** Store (or remove, with null) the bot token in an org's seeded discordConfig: the row says whether the org has a bot. */
export function setBotToken(state: RoomsDbState, organizationId: string, token: string | null) {
    const row = (state.tables.get('settings') ?? []).find((r) => r.organization_id === organizationId && r.key === 'discordConfig');
    if (!row) throw new Error(`setBotToken: no discordConfig seeded for ${organizationId}`);
    const value = { ...(row.value as Record<string, unknown>) };
    if (token === null) delete value.botToken;
    else value.botToken = token;
    row.value = value;
}
