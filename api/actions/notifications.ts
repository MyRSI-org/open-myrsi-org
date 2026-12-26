// Notification Center actions — self-scoped mutations on the caller's OWN inbox.
//
// Dispatched through POST /api/services: by the time a handler runs the
// dispatcher has verified the JWT, forced payload.organizationId to the caller's
// org, and injected the authed `user`. userId is therefore ALWAYS server-derived
// (user.id) — never taken from the client. The notification ids the client
// supplies are TARGET ids; the db layer asserts each belongs to (org, user)
// before mutating (BOLA) and throws SecurityDenial on a foreign id.
//
// Reads are NOT here — the inbox is fetched via the self-scoped
// GET /api/query?target=state&subset=notifications path (server-derived userId).

import * as db from '../../lib/db.js';
// The member's own settings, imported directly (lib/db/notificationPrefs.ts sits under notify(), never the barrel).
import { setOwnPrefs, setQuietHours, preferencePatchProblem, quietWindowProblem } from '../../lib/db/notificationPrefs.js';
import { clearReadNotifications } from '../../lib/db/notifications.js';
import { BadRequest } from './badRequest.js';
import type { User } from '../../types.js';

interface MarkReadPayload { organizationId?: string; user?: User; notificationIds?: number[] }
interface MarkAllReadPayload { organizationId?: string; user?: User }
interface DeletePayload { organizationId?: string; user?: User; notificationId?: number }
/** Both are the dispatcher's (ACTOR_ID_FIELDS): no payload names another member or org. */
interface ClearReadPayload { organizationId?: string; userId?: number }
/** `userId` and `organizationId` are the dispatcher's (ACTOR_ID_FIELDS); every other key is the member's own words. */
interface SetPreferencesPayload { organizationId?: string; userId?: number; preferences?: unknown }
interface SetQuietHoursPayload { organizationId?: string; userId?: number; window?: unknown; browserTimeZone?: unknown }

export const notificationActions = {
    'notifications:mark_read': async ({ organizationId, user, notificationIds }: MarkReadPayload) => {
        const updated = await db.markNotificationsRead(
            organizationId as string,
            user?.id as number,
            Array.isArray(notificationIds) ? notificationIds : [],
        );
        return { success: true, updated };
    },

    'notifications:mark_all_read': async ({ organizationId, user }: MarkAllReadPayload) => {
        const updated = await db.markAllNotificationsRead(organizationId as string, user?.id as number);
        return { success: true, updated };
    },

    'notifications:delete': async ({ organizationId, user, notificationId }: DeletePayload) => {
        await db.deleteNotification(organizationId as string, user?.id as number, Number(notificationId));
        return { success: true };
    },

    // The caller's own READ notices in the caller's org, both ids the dispatcher's (ACTOR_ID_FIELDS); owed work and done
    // rows stay (lib/db/notifications.ts clearReadNotifications).
    'notifications:clear_read': async ({ organizationId, userId }: ClearReadPayload) => {
        const cleared = await clearReadNotifications(organizationId as string, userId as number);
        return { success: true, cleared };
    },

    // The caller's own choices, self only. `userId` is forced to the session's member and `organizationId` to
    // the session's org by the dispatcher, so no payload names another member's settings. Mapped to
    // user:manage:self (any member, a Client too: a member's own record).
    'notifications:set_preferences': async ({ organizationId, userId, preferences }: SetPreferencesPayload) => {
        const problem = preferencePatchProblem(preferences);
        if (problem !== null) throw new BadRequest(problem);
        const { updated } = await setOwnPrefs(organizationId as string, userId as number, preferences);
        return { success: true, updated };
    },

    'notifications:set_quiet_hours': async ({ organizationId, userId, window, browserTimeZone }: SetQuietHoursPayload) => {
        const problem = quietWindowProblem(window);
        if (problem !== null) throw new BadRequest(problem);
        const result = await setQuietHours(organizationId as string, userId as number, window, browserTimeZone);
        return { success: true, ...result };
    },
};
