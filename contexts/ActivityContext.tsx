// Activity context — owns the user's idle/heartbeat lifecycle.
//
// Two intervals run on a 60s tick:
//   - HEARTBEAT: posts user:heartbeat to the server if the user has interacted
//     within the last 5 minutes AND it's been ≥4.5 minutes since the last
//     heartbeat. The server returns force_logout_timestamp; if it's newer than
//     this session started, we log out (platform-admin kill switch). It also
//     returns platform_notices_stamp: a process-cached stamp of the live
//     platform notices. When it moves, this tab re-reads its OWN notices
//     projection (the `platform_notices` subset), so an incident or its
//     RESOLVED reaches a tab that stays open within one heartbeat — no
//     realtime, no fan-out.
//   - IDLE: increments idleTime by 1 every minute; reset to 0 on any of
//     mousemove/keydown/click/touchstart.
//
// Carved out of AuthContext in Phase 2 because its lifecycle (mount-time
// interval + window listeners) is independent of OAuth/permissions. The
// heartbeat needs Session's `logout` for the force-logout path, so this
// provider must mount INSIDE SessionProvider. Force-logout used to be
// duplicated at two sites (heartbeat path + refreshUser path on init); the
// helper now lives in SessionContext so both sites share it.

import React, { createContext, use, useEffect, useMemo, useRef, useState } from 'react';
import apiService from '../services/apiService';
import { PLATFORM_NOTICES_STAMP_KEY } from '../lib/platformNotices';
import { useSession } from './SessionContext';
import { useMaintenanceStampNote, usePlatformNoticesFeed } from './ConfigContext';

/**
 * What a heartbeat's notices stamp asks of this tab: a re-read of its own notices projection, or nothing. `seen` is the
 * stamp this tab last acted on — `undefined` before its first answer — and `next` the answer's: a fingerprint of the
 * live set (an empty set has one too), or null while the server has none to give (it has not read the set yet —
 * lib/db/tenantNotices.ts getPlatformNoticesStamp). The FIRST answer re-reads, because nothing ties the boot's
 * projection to a stamp: an incident published between the boot and this answer would otherwise wait for the next
 * change. The one exception is a null answer while this tab shows nothing: nothing to compare and nothing to bring up to
 * date. After that, only a change re-reads.
 */
export function noticesStampAsks(seen: string | null | undefined, next: string | null, showing: boolean): boolean {
    if (seen === undefined) return next !== null || showing;
    return seen !== next;
}

/**
 * The heartbeat's own answer (types.ts HeartbeatAnswer) inside the dispatcher's envelope. Every authenticated action is
 * answered `{ success: true, data: <answer> }` (api/services.ts), and apiService.rpc hands back that envelope WHOLE: the
 * answer's keys sit under `data`, never at the top. Read at the top level, both keys were always undefined, so neither
 * the force-logout check nor the notices re-read ever ran. Anything that is not an envelope around an object is no
 * answer.
 */
export function heartbeatAnswerOf(envelope: unknown): Record<string, unknown> | null {
    if (envelope === null || typeof envelope !== 'object') return null;
    const data: unknown = (envelope as { data?: unknown }).data;
    return data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : null;
}

export interface ActivityContextValue {
    /** Minutes since the user's last keyboard/mouse/touch input. Consumed by
     *  presence indicators (e.g. Sidebar's "you've been idle" hint) and the
     *  HID PTT context's auto-release. */
    idleTime: number;
}

const ActivityContext = createContext<ActivityContextValue | null>(null);

// Idle auto-logout threshold. Generous by design: it should only catch a
// genuinely abandoned or shared/kiosk session, never an active user or a brief
// step-away. logout() now revokes the session SERVER-side, so reaching this
// actually kills the session, not just the local tab. Tunable.
export const IDLE_LOGOUT_MS = 8 * 60 * 60 * 1000; // 8 hours

export const ActivityProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { currentUser, sessionStartTime, logout } = useSession();
    const [idleTime, setIdleTime] = useState(0);

    // Baseline timestamp captured once at mount (stable, not tick-driven). Computed
    // via a lazy useState initializer so the impure Date.now() doesn't run on every
    // render; the refs below seed from it and are then mutated in handlers/effects.
    const [mountTime] = useState(() => Date.now());

    const lastHeartbeatRef = useRef<number>(mountTime);
    const lastInteractionRef = useRef<number>(mountTime);

    // The notices stamp this tab last acted on (undefined until the first heartbeat answers), and the feed the
    // heartbeat reads when one lands — kept in a ref so a new notice never restarts the heartbeat's interval.
    const noticesStampRef = useRef<string | null | undefined>(undefined);
    // The feed's landings count when that stamp was recorded. A later landing that changed what this tab shows (`main`,
    // the boot, `settings`: none carries a stamp) leaves the stamp describing a set the tab no longer shows, so it counts
    // as unknown and the next heartbeat reads again. Without this, a set that goes A → B → A on the server (or one
    // published and taken down) while a `main` showed this tab B comes back to the stamp the tab holds, and the tab keeps
    // B.
    const noticesLandingsRef = useRef<number | null>(null);
    const feed = usePlatformNoticesFeed();
    const feedRef = useRef(feed);
    useEffect(() => { feedRef.current = feed; }, [feed]);
    const noteMaintenance = useMaintenanceStampNote();
    const noteMaintenanceRef = useRef(noteMaintenance);
    useEffect(() => { noteMaintenanceRef.current = noteMaintenance; }, [noteMaintenance]);

    // Heartbeat loop — checks every minute whether a heartbeat is due.
    useEffect(() => {
        if (!currentUser) return;

        const heartbeatInterval = setInterval(() => {
            const now = Date.now();
            const timeSinceLastHeartbeat = now - lastHeartbeatRef.current;
            const timeSinceLastInteraction = now - lastInteractionRef.current;

            // Idle auto-logout — checked first. A session with no keyboard/ mouse/touch
            // input for IDLE_LOGOUT_MS is logged out, protecting shared/kiosk/abandoned
            // devices.
            if (timeSinceLastInteraction >= IDLE_LOGOUT_MS) {
                console.warn('[Auth] Idle timeout reached — logging out');
                logout();
                return;
            }

            // Send heartbeat if:
            // 1. It's been at least 4.5 minutes since the last one (buffer for 5m limit)
            // 2. The user has interacted recently (within last 5 minutes)
            if (timeSinceLastHeartbeat > 4.5 * 60 * 1000 && timeSinceLastInteraction < 5 * 60 * 1000) {
                lastHeartbeatRef.current = now;
                apiService.rpc('user:heartbeat', { userId: currentUser.id }).then((envelope: unknown) => {
                    // The answer sits under the dispatcher's `data` (heartbeatAnswerOf).
                    const answer = heartbeatAnswerOf(envelope);
                    // Force-logout enforcement. The check is duplicated in
                    // SessionContext.refreshUser for the page-load path; both
                    // sites compare against `sessionStartTime.current` (Session
                    // owns the ref so the two compare the same baseline).
                    const forceLogoutAt: unknown = answer?.force_logout_timestamp;
                    if (typeof forceLogoutAt === 'string' && forceLogoutAt && forceLogoutAt > sessionStartTime.current) {
                        console.warn('[Auth] Force logout triggered by platform admin');
                        logout();
                        return;
                    }
                    // The maintenance stamp: a change re-reads the window, so the heads-up, the paused strip and Running
                    // long follow the operator without a reload. Malformed is ignored.
                    const maintenanceStamp: unknown = answer?.maintenance_stamp;
                    if (maintenanceStamp === null || typeof maintenanceStamp === 'string') noteMaintenanceRef.current?.(maintenanceStamp);
                    // The live notices' stamp. An answer without the key (a server from before
                    // it) asks nothing; a malformed one is ignored rather than guessed at.
                    const stamp: unknown = answer?.[PLATFORM_NOTICES_STAMP_KEY];
                    if (stamp !== null && typeof stamp !== 'string') return;
                    const current = feedRef.current;
                    if (!current) return;
                    const landings = current.landings();
                    const seen = noticesLandingsRef.current === landings ? noticesStampRef.current : undefined;
                    if (!noticesStampAsks(seen, stamp, current.showing)) {
                        noticesStampRef.current = stamp;
                        noticesLandingsRef.current = landings;
                        return;
                    }
                    // A stamp is recorded only once the re-read has landed (a read that failed is asked for again
                    // on the next heartbeat, never marked done), and it is the stamp of what the re-read
                    // PROJECTED, not the heartbeat's: another process may answer the re-read from a set up to 30
                    // s older, and recording the heartbeat's stamp against that projection would mark it current
                    // for good. A server that sends no stamp with the subset leaves the heartbeat's. The landings
                    // count is read after the re-read has landed, so its own landing is part of what the recorded
                    // stamp describes.
                    current.refreshPlatformNotices().then((projected) => {
                        noticesStampRef.current = projected ?? stamp;
                        noticesLandingsRef.current = current.landings();
                    }).catch(err => {
                        console.warn('Platform notices re-read failed', err);
                    });
                }).catch(err => {
                    console.warn("Heartbeat failed", err);
                });
            }
        }, 60 * 1000); // Check every minute

        return () => clearInterval(heartbeatInterval);
    }, [currentUser, sessionStartTime, logout]);

    // Idle counter + interaction listeners.
    useEffect(() => {
        const timer = setInterval(() => setIdleTime(prev => prev + 1), 60000);

        const resetIdle = () => {
            setIdleTime(0);
            lastInteractionRef.current = Date.now();
        };

        window.addEventListener('mousemove', resetIdle);
        window.addEventListener('keydown', resetIdle);
        window.addEventListener('click', resetIdle);
        window.addEventListener('touchstart', resetIdle);
        return () => {
            clearInterval(timer);
            window.removeEventListener('mousemove', resetIdle);
            window.removeEventListener('keydown', resetIdle);
            window.removeEventListener('click', resetIdle);
            window.removeEventListener('touchstart', resetIdle);
        };
    }, []);

    // One value per idle minute, so a render of this provider for any other reason re-renders no reader.
    const value = useMemo<ActivityContextValue>(() => ({ idleTime }), [idleTime]);

    return <ActivityContext value={value}>{children}</ActivityContext>;
};

export const useActivity = (): ActivityContextValue => {
    const ctx = use(ActivityContext);
    if (!ctx) throw new Error('useActivity must be used within an ActivityProvider');
    return ctx;
};

/**
 * The member's idle minutes, for the header's Quiet line. Under no ActivityProvider (a screen test that stands the session
 * in; the real AuthProvider always mounts one) it is 0, as a member who has just moved is.
 */
export const useIdleMinutes = (): number => use(ActivityContext)?.idleTime ?? 0;
