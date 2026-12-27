// The org's audit log: its closed vocabulary, shared by the server and the console page. IMPORT-FREE on purpose: the
// browser program compiles it alone (tests/clientProgramBoundary.test.ts).
//
// A line is who, what (one key below), to what (a target kind and id) and when, with at most a short detail the server
// composes from its own facts. Never a reason, a token, an email, a Discord id, a name typed by a client or a raw body.

/** Reading the audit log: Admin's (the seeder and Repair), every role holding admin:config:roles on 058, never a Client's. */
export const AUDIT_LOG_PERMISSION = 'admin:audit:view' as const;

/** Lines a page (the kit Pager, newest first). */
export const AUDIT_PAGE = 50;

/** The longest detail a line carries (058's CHECK). */
export const AUDIT_DETAIL_MAX = 200;

/** The console's areas, and the portal for the account owner's acts. A key's first segment is its area. */
export const AUDIT_AREAS = ['people', 'structure', 'modules', 'connections', 'public_face', 'platform', 'portal'] as const;
export type AuditArea = typeof AUDIT_AREAS[number];

export const AUDIT_AREA_WORDS: Readonly<Record<AuditArea, string>> = Object.freeze({
    people: 'People',
    structure: 'Structure',
    modules: 'Modules',
    connections: 'Connections',
    public_face: 'Branding',
    platform: 'Server',
    portal: 'Outside the console',
});

/** What a line's target is (058's CHECK holds the same list). */
export const AUDIT_TARGET_KINDS = [
    'member', 'unit', 'rank', 'permission_set', 'position', 'certification', 'commendation', 'specialisation', 'clearance',
    'marker', 'service_type', 'link', 'api_key', 'ban', 'appeal', 'protocol',
] as const;
export type AuditTargetKind = typeof AUDIT_TARGET_KINDS[number];

/**
 * Every act the log records, in words that follow the actor ("Jim Halloran changed a unit"; the account owner is "The account
 * owner"). A purge's words are its detail, which the server writes (the count only where every reader may know it).
 */
export const AUDIT_ACTIONS = Object.freeze({
    // People: members, clients, permission sets, bans, People Ops setup.
    'people.member.updated': 'changed a member',
    'people.members.updated': 'changed members',
    'people.member.promoted': 'promoted a client to member',
    'people.members.promoted': 'promoted clients to members',
    'people.members.made_clients': 'made members clients',
    'people.members.permission_set_changed': 'moved members to another permission set',
    'people.member.clearance_changed': 'changed a member\'s clearance',
    'people.members.clearance_changed': 'changed members\' clearance',
    'people.member.signed_out': 'signed a member out everywhere',
    'people.member.credential_awarded': 'awarded a credential',
    'people.members.credential_awarded': 'awarded a credential to members',
    'people.member.credential_revoked': 'revoked a credential',
    'people.client.lock_lifted': 'lifted a client\'s request lock',
    'people.member.banned': 'banned a member',
    'people.ban.lifted': 'lifted a ban',
    'people.permission_set.added': 'added a permission set',
    'people.permission_set.changed': 'renamed a permission set',
    'people.permission_set.deleted': 'deleted a permission set',
    'people.permission_set.permissions_changed': 'changed a permission set\'s permissions',
    'people.permission_sets.repaired': 'restored the permission sets',
    'people.permission_sets.repair_failed': 'tried to restore the permission sets; it did not finish',
    'people.people_ops.settings_changed': 'changed People Ops settings',
    'people.people_ops.checklist_changed': 'changed the onboarding checklist',
    'people.people_ops.pipeline_changed': 'changed the recruiting stages',
    'people.protocol.added': 'added an interview protocol',
    'people.protocol.changed': 'changed an interview protocol',
    'people.protocol.deleted': 'deleted an interview protocol',
    // Structure: units, ranks, positions, credentials, clearance, what offices carry.
    'structure.unit.added': 'added a unit',
    'structure.unit.changed': 'changed a unit',
    'structure.unit.deleted': 'deleted a unit',
    'structure.units.reordered': 'reordered units',
    'structure.rank.added': 'added a rank',
    'structure.rank.changed': 'changed a rank',
    'structure.rank.deleted': 'deleted a rank',
    'structure.ranks.reordered': 'reordered the ranks',
    'structure.position.added': 'added a position',
    'structure.position.changed': 'changed a position',
    'structure.position.deleted': 'deleted a position',
    'structure.credential.added': 'added a credential',
    'structure.credential.changed': 'changed a credential',
    'structure.credential.deleted': 'deleted a credential',
    'structure.credentials.imported': 'imported credentials',
    'structure.clearance.changed': 'changed a clearance level',
    'structure.marker.added': 'added a caveat',
    'structure.marker.changed': 'changed a caveat',
    'structure.marker.deleted': 'deleted a caveat',
    'structure.office_grants.changed': 'changed what offices carry',
    // Modules.
    'modules.switches.changed': 'changed the modules',
    'modules.operations.changed': 'changed the operations settings',
    'modules.alliances.changed': 'changed the alliances settings',
    'modules.government.changed': 'changed the Government settings',
    'modules.justice_mode.changed': 'changed the Justice mode',
    'modules.duty.changed': 'changed the duty shifts settings',
    'modules.setup.completed': 'finished the set-up',
    // Connections.
    'connections.discord.changed': 'changed the Discord settings',
    'connections.discord_invite.changed': 'changed the invite for clients',
    'connections.myrsi.connected': 'connected this server to myrsi.org',
    'connections.myrsi.changed': 'changed what myrsi.org is told',
    'connections.myrsi.disconnected': 'disconnected this server from myrsi.org',
    // Written by the import's own transaction (import.sql).
    'org.imported': 'imported the org',
    'connections.keys.changed': 'changed the keys',
    'connections.keys.removed': 'removed the keys',
    'connections.bot.turned_on': 'turned the bot on',
    'connections.bot.turned_off': 'turned the bot off',
    'connections.bot.changed': 'changed the bot settings',
    'connections.ai.changed': 'changed the AI settings',
    'connections.intel_sharing.changed': 'changed the intelligence sharing settings',
    'connections.radio.changed': 'changed the radio settings',
    'connections.feed.added': 'added a partner feed',
    'connections.feed.changed': 'changed a partner feed',
    'connections.feed.deleted': 'deleted a partner feed',
    'connections.link.added': 'added a link',
    'connections.link.changed': 'changed a link',
    'connections.link.deleted': 'deleted a link',
    'connections.links.reordered': 'reordered the links',
    'connections.api_key.created': 'created an API key',
    'connections.api_key.revoked': 'revoked an API key',
    // Branding (the key stays public_face: stored rows name it).
    'public_face.branding.changed': 'changed the name, logo or sounds',
    'public_face.identity.changed': 'changed the identity',
    'public_face.identity.restored': 'put back a value from before the move',
    'public_face.move.closed': 'closed the move notice',
    'public_face.colour.changed': 'changed the colour',
    'public_face.public_page.changed': 'changed the public page',
    'public_face.system.changed': 'changed the system settings',
    'public_face.link_preview.changed': 'changed the link preview',
    'public_face.legal.changed': 'changed the terms of service',
    // Platform.
    'platform.service_type.added': 'added a service type',
    'platform.service_type.changed': 'changed a service type',
    'platform.service_type.deleted': 'deleted a service type',
    'platform.data.purged': 'deleted old records',
    'platform.list_entry.changed': 'changed a game data entry',
    'platform.list_entry.deleted': 'deleted a game data entry',
    'platform.list_entry.merged': 'merged two game data entries',
    'platform.list_entry.repaired': 'merged duplicate ships',
    'platform.list_entry.restored': 'restored the default marketplace categories',
    'platform.site.closed': 'closed the site for maintenance',
    'platform.site.opened': 'opened the site again',
    'platform.everyone.signed_out': 'signed everyone out',
    'platform.balance.repaired': 'set a balance to the sum of its ledger',
    // The account owner, from the server settings (a break-glass act, recorded, never silent).
    'portal.ban.lifted': 'lifted a ban outside the console',
    'portal.member.role_set': 'set a member\'s permission set outside the console',
    'portal.structure.repaired': 'restored the permission sets outside the console',
    'portal.structure.repair_failed': 'tried to restore the permission sets outside the console; it did not finish',
    'portal.admin_role.restored': 'restored the Admin permission set outside the console',
} as const);
export type AuditActionKey = keyof typeof AUDIT_ACTIONS;

export const isAuditActionKey = (v: unknown): v is AuditActionKey =>
    typeof v === 'string' && Object.hasOwn(AUDIT_ACTIONS, v);

export const isAuditArea = (v: unknown): v is AuditArea =>
    typeof v === 'string' && (AUDIT_AREAS as readonly string[]).includes(v);

export const isAuditTargetKind = (v: unknown): v is AuditTargetKind =>
    typeof v === 'string' && (AUDIT_TARGET_KINDS as readonly string[]).includes(v);

/** A key's area: its first segment. */
export const auditAreaOf = (key: AuditActionKey): AuditArea => key.slice(0, key.indexOf('.')) as AuditArea;

/**
 * Who signed a line: a member by their numeric id, the account owner, or the platform (MyRSI's operator acting on the
 * org from the portal, which is never recorded as the account owner).
 */
export type AuditActor = { kind: 'member'; memberId: number } | { kind: 'account_owner' } | { kind: 'platform' };

/** Who signed, in words, where the signer is not a member (a member is their MemberChip). The account owner is never named. */
export const AUDIT_SIGNER_WORDS = Object.freeze({
    account_owner: 'Whoever runs this server',
    platform: 'Whoever runs this server',
} as const);

/** One line as the read answers it. */
export interface AuditLine {
    id: string;
    at: string;
    actor: AuditActor;
    action: AuditActionKey;
    area: AuditArea;
    target: { kind: AuditTargetKind; id: string } | null;
    detail: string | null;
}

/** The read's filters (each runs in SQL): an area, and who signed (a member's id or the account owner). */
export interface AuditLogFilter {
    area?: AuditArea;
    actor?: number | 'account_owner';
}
