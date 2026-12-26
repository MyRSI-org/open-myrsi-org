// AuthContext — Phase 2 shim. The original 936-LOC monolith has been split
// into three narrow contexts:
//   - SessionContext      — currentUser, OAuth, refreshUser, realtime alert
//                           listeners, ~40 CRUD wrapper methods (those move
//                           to domain contexts in Phase 3)
//   - PushNotificationContext — isPushActive, subscribeToPush, checkPushSubscription
//   - ActivityContext     — idleTime, 60s heartbeat, idle/interaction listeners
//
// This file preserves the original public API:
//   - <AuthProvider> mounts the three new providers in dependency order
//     (Session outermost, Push, Activity innermost because Activity needs
//     Session's logout helper for force-logout enforcement).
//   - useAuth() returns the union of the session and push values. The
//     idle minute is not in it: it ticks every minute, and merged here
//     it re-rendered every useAuth() caller (the shell, so the open
//     page) on each tick. Its one reader, the header's Quiet line, reads
//     useActivity() itself.
//
// Also re-exports useFormatDate (which now lives in SessionContext) for
// consumers that import it directly from this module path.

import React, { useMemo } from 'react';
import { SessionProvider, useSession, useFormatDate, type SessionContextValue } from './SessionContext';
import { PushNotificationProvider, usePushNotification, type PushNotificationContextValue } from './PushNotificationContext';
import { ActivityProvider } from './ActivityContext';

/** Canonical shape returned by useAuth() — the merged surface of the session
 *  and push contexts the shim wraps (the idle minute is useActivity()'s alone). Exported so consumers can write
 *  `const auth: AuthContextType = useAuth()` and so TypeScript catches stale
 *  destructures of fields that have moved to domain contexts (e.g. former
 *  Operation / Member / Warrant / Intel / Request CRUD methods removed in
 *  Phase 4). */
export type AuthContextType = SessionContextValue & PushNotificationContextValue;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <SessionProvider>
        <PushNotificationProvider>
            <ActivityProvider>{children}</ActivityProvider>
        </PushNotificationProvider>
    </SessionProvider>
);

export const useAuth = (): AuthContextType => {
    const session = useSession();
    const push = usePushNotification();
    // Memoise the merge so consumers that destructure stable references
    // (e.g. callbacks passed into useEffect deps) don't re-run on unrelated
    // re-renders. The merge re-creates only when one of the two context
    // values themselves changes.
    return useMemo<AuthContextType>(() => ({ ...session, ...push }), [session, push]);
};

export { useFormatDate };
