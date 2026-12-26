/**
 * Web-push helpers — five thin wrappers over `notify()`.
 *
 * It resolved recipients itself and dialled their subscriptions, and a push that left no row
 * behind was gone the moment the device dismissed it. Now every helper here maps its call onto
 * ONE `notify()` call, which writes a row per recipient, emits the id-only realtime signal, and
 * hands the web-push leg to `lib/pushTransport.ts`. No transport code remains in this file.
 *
 * Names and arity are unchanged for the five helpers except `sendPushToUsers`, which now takes the
 * `organizationId` every other helper already took.
 *
 * Its two callers were the emergency message, which now speaks through `notify()` from
 * lib/db/eam.ts to a recipient snapshot that leaves Clients out, and the system broadcast, which
 * left the emergency floor for an `org_business` notice to the receive set. A wrapper never
 * carries the emergency message's transport (TTL, urgency, its own device words): `notify()` sets
 * those for the org voice alone.
 *
 * Audience resolution lives in `lib/db/notificationAudience.ts` `resolveAudience`, which
 * `notify()` calls; a `{permission}` audience is `usersHoldingPermission`. The wrapper only
 * names the audience shape: `{users}`, `{roles}`, `{staff}`, `{command}`, `{permission}`.
 *
 * A call site attaches the spine fields on `payload.notice` (`PushNotice`): kind / category /
 * source + sourceId / link / voice / metadata / excludeUserIds / room. The wrapper lifts them into the
 * row and STRIPS `notice` — nothing under it is forwarded on `push`, so a device never sees it.
 */

import { notify } from './db/notifications.js';
import type { NotifyAudience } from './db/notifications.js';
import type { PushPayload, PushPayloadBuilder, RecipientProfile } from './pushTransport.js';
import type { PushNotice } from './notificationSpine.js';
import { log as baseLog } from './log.js';

export type { PushPayload, RecipientProfile, PushPayloadBuilder } from './pushTransport.js';
export type { PushNotice } from './notificationSpine.js';

const log = baseLog.child({ module: 'lib.push' });

/**
 * A builder is called ONCE with this null profile ONLY to read its static fields (title, tag,
 * icon, data, notice). Its per-recipient rendering happens inside `notify()` through
 * `perRecipient`, with the real profile.
 */
const NULL_PROFILE: RecipientProfile = { userId: 0, timezone: null, dateFormat: null };

/**
 * The one mapping every wrapper shares: probe the payload, lift `notice`, call `notify()`. The
 * org check is in each wrapper (so the error names it) and the org arrives here already proven.
 */
async function fanOut(to: NotifyAudience, payload: PushPayload | PushPayloadBuilder, organizationId: string): Promise<void> {
    const builder: PushPayloadBuilder | null = typeof payload === 'function' ? payload : null;
    const probe: PushPayload = builder ? builder(NULL_PROFILE) : (payload as PushPayload);
    const notice: PushNotice = probe.notice ?? {};

    // The bell's icon key (legacy `type`): the push tag, else the `data.type` the service worker
    // already reads, else a generic word.
    const dataType: unknown = probe.data?.type;
    const type = probe.tag ?? (typeof dataType === 'string' && dataType ? dataType : undefined) ?? 'push';

    // Every live site is being edited to carry a category, so a payload without one is a
    // regression alarm, not an expected path. The row still writes — as `about_me`.
    if (!notice.category) log.warn('push without notice.category', { type });

    await notify({
        organizationId,
        to,
        kind: notice.kind ?? 'fyi',
        category: notice.category ?? 'about_me',
        source: notice.source,
        sourceId: notice.sourceId,
        type,
        title: probe.title,
        body: probe.body,
        link: notice.link ?? null,
        metadata: notice.metadata ?? {},
        voice: notice.voice,
        excludeUserIds: notice.excludeUserIds,
        // A declared post rides through (notify() refuses it with a builder: words per recipient never post).
        room: notice.room,
        // A builder renders per recipient (timezone-dependent bodies); a static payload does not.
        perRecipient: builder
            ? (profile: RecipientProfile) => {
                const rendered = builder(profile);
                return { title: rendered.title, body: rendered.body };
            }
            : undefined,
        // Only the transport fields cross to `push`. `notice` is deliberately NOT among them.
        push: {
            tag: probe.tag,
            icon: probe.icon,
            requireInteraction: probe.requireInteraction,
            renotify: probe.renotify,
            data: probe.data,
        },
    });
}

/**
 * Send to specific user IDs within ONE organization.
 *
 * Pass a static `PushPayload` for plain notifications, OR a builder function for notifications
 * whose body depends on the recipient (e.g. timestamps that should render in the recipient's
 * timezone). The builder receives the user's `timezone` and `dateFormat` preferences pre-loaded.
 *
 * `organizationId` is REQUIRED: ids outside the org are dropped by `resolveAudience` (logged),
 * never written — an id list is not proof of tenancy.
 */
export async function sendPushToUsers(userIds: number[], payload: PushPayload | PushPayloadBuilder, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('sendPushToUsers: organizationId is required (refusing an unscoped cross-tenant fan-out)');
    if (userIds.length === 0) return;
    await fanOut({ users: userIds }, payload, organizationId);
}

/**
 * Send to all users with specific Role IDs within ONE organization.
 *
 * `organizationId` is REQUIRED: an unscoped role-id fan-out would match same-id rows across
 * tenants. `resolveAudience` always constrains the recipient query by org.
 */
export async function sendPushToRoles(roleIds: number[], payload: PushPayload | PushPayloadBuilder, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('sendPushToRoles: organizationId is required (refusing an unscoped cross-tenant fan-out)');
    if (roleIds.length === 0) return;
    await fanOut({ roles: roleIds }, payload, organizationId);
}

/**
 * Send to "Staff" (Members, Dispatchers, Admins) within ONE organization.
 *
 * `resolveAudience` resolves the staff roles via the `is_system` flag (getSystemRoles — the
 * single source of truth), NEVER by hardcoded role NAMES. Name matching was unscoped by default
 * and could fan a push across every tenant with same-named roles. `organizationId` is required.
 */
export async function sendPushToStaff(payload: PushPayload | PushPayloadBuilder, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('sendPushToStaff: organizationId is required (refusing an unscoped cross-tenant fan-out)');
    await fanOut({ staff: true }, payload, organizationId);
}

/**
 * Send to "Command" (Dispatchers, Admins) within ONE organization. `resolveAudience` resolves the
 * roles via the `is_system` flag, never by name; `organizationId` is required.
 */
export async function sendPushToCommand(payload: PushPayload | PushPayloadBuilder, organizationId: string): Promise<void> {
    if (!organizationId) throw new Error('sendPushToCommand: organizationId is required (refusing an unscoped cross-tenant fan-out)');
    await fanOut({ command: true }, payload, organizationId);
}

/**
 * Send to everyone in an org who holds a given permission. Preferred over sendPushToRoles when a
 * notification is about a capability, not a specific role — e.g. "someone who can
 * `finance:approve`" should get a deposit-verification ping regardless of how permissions are
 * remapped.
 *
 * `resolveAudience` answers with lib/db/permissionHolders.ts `usersHoldingPermission`: the live,
 * non-Client members the gate would let do it, through the implication ladder, with no
 * system-Admin top-up — so a misspelt permission reaches nobody, and
 * tests/notifyPermissionLiterals.test.ts holds every literal passed here to the catalogue.
 */
export async function sendPushToPermission(
    permissionName: string,
    payload: PushPayload | PushPayloadBuilder,
    organizationId: string,
): Promise<void> {
    if (!organizationId) throw new Error('sendPushToPermission: organizationId is required (refusing an unscoped cross-tenant fan-out)');
    await fanOut({ permission: permissionName }, payload, organizationId);
}
