import { useEffect, useState } from 'react';
/**
 * Signature touch 07 — a certificate lands: the rule for when the member's own training record opens on the AwardSeal moment.
 * A certificate awarded to them within the last fortnight that this browser has not shown them before lands once, the newest
 * first; it is marked shown as it lands, so a reload, a return or a second tab draws the plain record. Each award is keyed by
 * its certificate and its award time, so a certificate withdrawn and awarded again lands again. The mark is a per-member
 * convenience in this browser's storage: storage that cannot be read or written lands nothing (never a moment on every load),
 * and nothing here is sent anywhere.
 */

/** How long after its award a certificate may still land. */
export const LANDING_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/** The marks kept per member, newest last. */
const KEPT = 50;
const KEY_PREFIX = 'award-landed-v1:';

export interface LandableAward {
    certificate: { id: number };
    awardedAt: string;
}

export const awardKey = (a: LandableAward): string => `${a.certificate.id}@${a.awardedAt}`;

/** The awards this browser has shown the member; null when storage cannot be read (nothing lands). */
export function readLanded(memberId: number): Set<string> | null {
    try {
        const raw = window.localStorage.getItem(`${KEY_PREFIX}${memberId}`);
        if (raw === null) return new Set();
        const parsed: unknown = JSON.parse(raw);
        return new Set(Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []);
    } catch {
        return null;
    }
}

/** Marks an award shown (best effort: a refused write only means it may land once more). */
export function markLanded(memberId: number, key: string): void {
    try {
        const seen = readLanded(memberId);
        if (seen === null) return;
        seen.delete(key);
        seen.add(key);
        window.localStorage.setItem(`${KEY_PREFIX}${memberId}`, JSON.stringify([...seen].slice(-KEPT)));
    } catch {
        // Storage refused the write: nothing else to do.
    }
}

/** The award that lands now: the newest awarded within the window and not yet shown; null when none (or no storage). */
export function landingAward<T extends LandableAward>(awards: readonly T[], landed: Set<string> | null, now: number): T | null {
    if (landed === null) return null;
    let best: T | null = null;
    let bestAt = -Infinity;
    for (const a of awards) {
        const at = Date.parse(a.awardedAt);
        if (!Number.isFinite(at) || now - at > LANDING_WINDOW_MS || landed.has(awardKey(a))) continue;
        if (at > bestAt) {
            best = a;
            bestAt = at;
        }
    }
    return best;
}

/**
 * Which certificate lands on this opening (its awardKey; null for none), decided once as the record first renders: a re-read
 * (after Announce it) keeps the moment; the next opening draws the plain record. Marked shown as it lands. Given no record
 * (not the member's own) it decides nothing. One screen decides it once, and passes it down.
 */
export function useLandingKey<T extends LandableAward>(record: { member: { id: number }; certificates: readonly T[] } | null): string | null {
    const [key] = useState<string | null>(() => {
        if (!record) return null;
        const landing = landingAward(record.certificates, readLanded(record.member.id), Date.now());
        return landing ? awardKey(landing) : null;
    });
    const memberId = record?.member.id;
    useEffect(() => {
        if (key !== null && memberId !== undefined) markLanded(memberId, key);
    }, [key, memberId]);
    return key;
}
