// This tab asks for its own inbox again.
//
// A vote's own resolve is written QUIETLY on the server (lib/db/government/notices.ts resolveOwnVote): the base channel's
// `notification_update` would tell every member's socket who just voted. So the tab that cast the vote asks its inbox
// (contexts/PersistentNotificationsContext.tsx) to read again instead of waiting for a signal that never comes. A local
// window event: nothing leaves the browser. Kept apart from the context so a screen can ask without importing it.

export const INBOX_REFRESH_EVENT = 'app:notifications:refresh';

export function requestInboxRefresh(): void {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(INBOX_REFRESH_EVENT));
}
