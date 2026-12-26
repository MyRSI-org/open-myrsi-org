// The org's two live topics, `db-changes-<org id>` (every member) and `db-staff-<org id>` (the members the server judges
// staff): the names the hub (lib/live/hub.ts) keys its streams by and broadcastToOrg publishes on. Server names only:
// no browser joins a channel (the keyless browser).

/** The two org topics. */
export type OrgChannelKind = 'base' | 'staff';

/** A well-formed org topic, as a regex source that means the same in JavaScript and in Postgres (`~`). */
export const ORG_TOPIC_PATTERN =
    '^db-(changes|staff)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

const ORG_TOPIC_RE = new RegExp(ORG_TOPIC_PATTERN);
const PREFIX: Record<OrgChannelKind, string> = { base: 'db-changes-', staff: 'db-staff-' };

/**
 * The topic of an org, for any non-empty id (the test fixtures use ids such as 'org-1'). Null for an empty or missing id,
 * so no caller can build `db-changes-` or `db-changes-undefined`. Whether it is well formed is isWellFormedOrgTopic's
 * question, asked where it is published (lib/db/realtimePublish.ts).
 */
export function orgChannelTopic(kind: OrgChannelKind, orgId: string | null | undefined): string | null {
    if (typeof orgId !== 'string' || orgId.length === 0) return null;
    const prefix = PREFIX[kind];
    return prefix === undefined ? null : prefix + orgId;
}

/** True only for a well-formed org topic: an org prefix and a lowercase uuid, nothing before or after. */
export function isWellFormedOrgTopic(name: unknown): boolean {
    return typeof name === 'string' && ORG_TOPIC_RE.test(name);
}
