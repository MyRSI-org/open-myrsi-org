// The three privileges a private join on the org's two live-update channels reads with, each granted to anon only where anon
// lacks it. Supabase's own realtime schema, not a v16 table. Each string is the statement exactly as the grant scanners read
// it (spaces collapsed): anything wider, another role, another privilege or another realtime object, is not one of these.
export const REALTIME_JOIN_GRANTS = [
    'GRANT USAGE ON SCHEMA realtime TO anon',
    'GRANT SELECT ON realtime.messages TO anon',
    'GRANT EXECUTE ON FUNCTION realtime.topic() TO anon',
] as const;

/** The v16 file that may carry them, by its name after the number (042 may be renumbered at merge). */
export const REALTIME_JOIN_GRANT_FILE = /^\d{3}-realtime-private-channels\.sql$/;

export const isRealtimeJoinGrant = (statement: string): boolean =>
    (REALTIME_JOIN_GRANTS as readonly string[]).includes(statement.replace(/\s+/g, ' ').trim());
