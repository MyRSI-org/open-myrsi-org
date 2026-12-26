import { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import { useAcademyMemberRelay } from '../../../../hooks/useAcademyMemberRelay';
import { ACADEMY_CATALOGUE_EVENT, ACADEMY_UPDATE_EVENT } from '../shell/academyShellModel';

/**
 * One Academy record (`academy_course?id=`, `academy_enrolment?id=`), read where it is shown and kept in the screen, never a
 * context. The server's ONE 404 is `gone` (its words, never a guess at why); any other failure with nothing on screen is
 * `error` (Unavailable, Try again), and one behind a record already shown keeps that record (never an empty record for
 * "could not tell"). A read again keeps what is on screen until its answer lands; a new Academy row in the member's inbox
 * reads it again (useAcademyMemberRelay, the member's relay: `academy_update` is staff-only), and the staff relay
 * (ACADEMY_UPDATE_EVENT, DataCore's cooled `academy_update`) reads it again too, so two instructors on one run or course see
 * each other's changes. A member off the staff stream never hears that event; the base catalogue relay
 * (ACADEMY_CATALOGUE_EVENT) reads it again for them when a course is published, archived or edited.
 */
export type AcademyRecordRead<T> =
    | { status: 'loading' }
    | { status: 'gone' }
    | { status: 'error' }
    | { status: 'ready'; record: T };

export type AcademyRecordSubset = 'academy_course' | 'academy_enrolment' | 'academy_run' | 'academy_transcript';
const keyOf = (subset: AcademyRecordSubset): string => (subset === 'academy_transcript' ? 'member' : 'id');

/** A staff relay event is read on once this long after it, every event inside the window joining that one read. */
export const ACADEMY_RECORD_RELAY_MS = 1000;

const tabVisible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';

/**
 * The relay: one read again per window, after the events in it (none lost: the read starts after the last one it takes). A
 * hidden tab reads nothing; an event heard while hidden is read on when the tab shows again. Nothing once unmounted. The
 * staff relay hears ACADEMY_UPDATE_EVENT, a member's screens ACADEMY_CATALOGUE_EVENT; a record hears both.
 */
export function useAcademyLiveRelay(reload: () => void, events: readonly string[]): void {
    // The newest reload, so a caller whose reload changes identity never drops a window already scheduled.
    const reloadRef = useRef(reload);
    useEffect(() => { reloadRef.current = reload; });
    const eventsKey = events.join('|');
    useEffect(() => {
        const names = eventsKey.split('|');
        let timer: ReturnType<typeof setTimeout> | null = null;
        let heardHidden = false;
        const schedule = () => {
            if (timer !== null) return;
            timer = setTimeout(() => { timer = null; reloadRef.current(); }, ACADEMY_RECORD_RELAY_MS);
        };
        const onUpdate = () => { if (tabVisible()) schedule(); else heardHidden = true; };
        const onVisibility = () => { if (heardHidden && tabVisible()) { heardHidden = false; schedule(); } };
        for (const name of names) window.addEventListener(name, onUpdate);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            if (timer !== null) clearTimeout(timer);
            for (const name of names) window.removeEventListener(name, onUpdate);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [eventsKey]);
}

const RECORD_RELAY_EVENTS = [ACADEMY_UPDATE_EVENT, ACADEMY_CATALOGUE_EVENT] as const;

const statusOf = (err: unknown): number | null =>
    err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number' ? (err as { status: number }).status : null;

/**
 * `onSettled` hears each read's answer for its `after`: landed, or failed (a record kept on screen is then another
 * page's, so the pager steps back and says so). It must be stable (a useCallback).
 */
export function useAcademyRecord<T>(
    subset: AcademyRecordSubset, id: string, land: (raw: unknown) => T | null, after: string | null = null,
    onSettled?: (after: string | null, ok: boolean) => void,
): { read: AcademyRecordRead<T>; reload: () => void; againFailed: boolean } {
    const [read, setRead] = useState<AcademyRecordRead<T>>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    // The record read again (not a next page, which its pager says itself) failed behind a shown page: said, never silent.
    const [againFailed, setAgainFailed] = useState(false);
    // The `after` of the page on screen. A read on that same cursor is a read again (a write, the relay), never a page move:
    // past the roster's page 1 every read carries that page's cursor. Any read that lands is fresh and takes the line away.
    const shownAfter = useRef<string | null>(null);
    // A read asked for again supersedes the one out from that moment, not from the next commit: an act's paint goes with the
    // first read that began after its answer.
    const askedRef = useRef(0);
    useEffect(() => {
        let gone = false;
        const mine = askedRef.current;
        const isLive = () => !gone && mine === askedRef.current;
        apiService.getStateSubset(`${subset}&${keyOf(subset)}=${encodeURIComponent(id)}${after ? `&after=${encodeURIComponent(after)}` : ''}`).then(
            (raw: unknown) => {
                if (!isLive()) return;
                const record = land(raw);
                setRead((r) => (record !== null ? { status: 'ready', record } : r.status === 'ready' ? r : { status: 'error' }));
                if (record !== null) { shownAfter.current = after; setAgainFailed(false); } else if (after === shownAfter.current) setAgainFailed(true);
                onSettled?.(after, record !== null);
            },
            (err: unknown) => {
                if (!isLive()) return;
                onSettled?.(after, false);
                if (statusOf(err) === 404) { setRead({ status: 'gone' }); return; }
                setRead((r) => (r.status === 'ready' ? r : { status: 'error' }));
                if (after === shownAfter.current) setAgainFailed(true);
            },
        );
        return () => { gone = true; };
    }, [subset, id, land, nonce, after, onSettled]);
    const reload = useCallback(() => { askedRef.current += 1; setNonce((n) => n + 1); }, []);
    useAcademyMemberRelay(reload);
    useAcademyLiveRelay(reload, RECORD_RELAY_EVENTS);
    return { read, reload, againFailed };
}
