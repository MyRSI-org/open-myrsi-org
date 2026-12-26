import { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import { useData } from '../../../../contexts/DataContext';
import type { MutableCategory, NotificationSettings, QuietWindow } from '../../../../lib/notificationPrefs';
import { KIND_SWITCH, landQuietSaved, landSettings, quietNotSaved, switchNotSaved, type KindChannel } from './whatReachesMeModel';

/**
 * The member's own notification settings, read and changed by What reaches me alone: no context, no realtime (a member's
 * settings are theirs; the card reads its own answer after a save). Read once when the card mounts, which is only while
 * the Settings tab is open, and again on Try again.
 *
 *   loading      nothing has arrived: quiet lines, never a switch;
 *   ok           the read as `landSettings` keeps it (a part it left out is could-not-tell);
 *   unavailable  the read failed or answered a shape refused: Unavailable in words, never the defaults.
 *
 * A switch saves on change: it moves at once, and a save that fails puts it back and says why (`problems`).
 *
 * `sessionZone` is the session member's stored zone (`currentUser.timezone`), the same column the quiet-hours hold reads.
 * When it moves after the read, the landed zone follows it, so the quiet-hours sentence never names a zone the server no
 * longer holds pushes on.
 */
export type NotificationSettingsState =
    | { status: 'loading' }
    | { status: 'ok'; data: NotificationSettings }
    | { status: 'unavailable' };

/** What a save is about: one kind's switch on one channel ("push:trade"), or the quiet window. */
export type SaveTarget = `${KindChannel}:${MutableCategory}` | 'quiet';
export const switchTarget = (channel: KindChannel, category: MutableCategory): SaveTarget => `${channel}:${category}`;

export interface NotificationSettingsApi {
    state: NotificationSettingsState;
    reload: () => void;
    /** The targets with a save in flight (their controls wait). */
    saving: ReadonlySet<SaveTarget>;
    /** The last failed save's words, by target; cleared when that target saves again. */
    problems: Readonly<Partial<Record<SaveTarget, string>>>;
    /** One kind's push or Discord switch (notifications:set_preferences, that one column). */
    setSwitch: (category: MutableCategory, channel: KindChannel, next: boolean) => Promise<void>;
    /** A window, or null for off. `browserTimeZone` is stored only when the member has no zone stored. */
    setQuietHours: (window: QuietWindow | null, browserTimeZone: string) => Promise<void>;
}

export function useNotificationSettings(sessionZone?: string | null): NotificationSettingsApi {
    const { rpcAction } = useData();
    const [state, setState] = useState<NotificationSettingsState>({ status: 'loading' });
    const [tick, setTick] = useState(0);
    const [saving, setSaving] = useState<ReadonlySet<SaveTarget>>(() => new Set());
    const [problems, setProblems] = useState<Partial<Record<SaveTarget, string>>>({});
    const seqRef = useRef(0);

    useEffect(() => {
        let cancelled = false;
        const seq = ++seqRef.current;
        void (async () => {
            let next: NotificationSettingsState;
            try {
                const data = landSettings(await apiService.getStateSubset('notification_settings'));
                next = data === null ? { status: 'unavailable' } : { status: 'ok', data };
            } catch {
                next = { status: 'unavailable' };
            }
            if (!cancelled && seq === seqRef.current) setState(next);
        })();
        return () => { cancelled = true; };
    }, [tick]);

    const reload = useCallback(() => {
        setProblems({});
        setState({ status: 'loading' });
        setTick((t) => t + 1);
    }, []);

    const mark = useCallback((target: SaveTarget, on: boolean) => {
        setSaving((prev) => {
            const out = new Set(prev);
            if (on) out.add(target); else out.delete(target);
            return out;
        });
    }, []);

    const say = useCallback((target: SaveTarget, words: string | null) => {
        setProblems((prev) => {
            const out = { ...prev };
            if (words === null) delete out[target]; else out[target] = words;
            return out;
        });
    }, []);

    /** Change the landed read in place (the switch moves now; a failure calls this again with the old value). */
    const patch = useCallback((fn: (d: NotificationSettings) => NotificationSettings) => {
        setState((prev) => (prev.status === 'ok' ? { status: 'ok', data: fn(prev.data) } : prev));
    }, []);

    // Only a move counts: the zone the session carried when the card mounted is the one the read answered. A session that
    // carries no zone field (undefined) says nothing, so the read's answer stands; null is "none stored", as the read says it.
    // Adjusted while rendering (React's "state from a changed prop"), so the sentence never paints the old zone first.
    const [seenZone, setSeenZone] = useState(sessionZone);
    if (sessionZone !== seenZone) {
        setSeenZone(sessionZone);
        if (sessionZone !== undefined) {
            const zone = sessionZone === null || sessionZone.trim() === '' ? null : sessionZone;
            setState((prev) => (prev.status === 'ok' ? { status: 'ok', data: { ...prev.data, timezone: zone } } : prev));
        }
    }

    const setSwitch = useCallback(async (category: MutableCategory, channel: KindChannel, next: boolean) => {
        const target = switchTarget(channel, category);
        const withValue = (value: boolean, isDefault: boolean) => (d: NotificationSettings): NotificationSettings => (d.kinds
            ? {
                ...d,
                kinds: d.kinds.map((k) => (k.category !== category ? k : channel === 'push'
                    ? { ...k, push: value, pushIsDefault: isDefault }
                    : { ...k, discord: value, discordIsDefault: isDefault })),
            }
            : d);
        const before = state.status === 'ok' ? state.data.kinds?.find((k) => k.category === category) : undefined;
        if (!before) return;
        const was = channel === 'push' ? { value: before.push, isDefault: before.pushIsDefault } : { value: before.discord, isDefault: before.discordIsDefault };
        say(target, null);
        mark(target, true);
        patch(withValue(next, false));
        try {
            await rpcAction('notifications:set_preferences', { preferences: { [KIND_SWITCH[channel][category]]: next } });
        } catch (e) {
            patch(withValue(was.value, was.isDefault));
            say(target, switchNotSaved(category, channel, e));
        } finally {
            mark(target, false);
        }
    }, [state, rpcAction, patch, mark, say]);

    const setQuietHours = useCallback(async (window: QuietWindow | null, browserTimeZone: string) => {
        if (state.status !== 'ok' || state.data.quietHours === undefined) return;
        const before = state.data.quietHours;
        say('quiet', null);
        mark('quiet', true);
        patch((d) => ({ ...d, quietHours: window }));
        try {
            const saved = landQuietSaved(await rpcAction('notifications:set_quiet_hours', { window, browserTimeZone }));
            // Turning quiet hours off reads no zone, so only a window's answer says which zone it runs on.
            if (saved && saved.quietHours !== null) patch((d) => ({ ...d, quietHours: saved.quietHours, timezone: saved.timezone }));
        } catch (e) {
            patch((d) => ({ ...d, quietHours: before }));
            say('quiet', quietNotSaved(e));
        } finally {
            mark('quiet', false);
        }
    }, [state, rpcAction, patch, mark, say]);

    return { state, reload, saving, problems, setSwitch, setQuietHours };
}
