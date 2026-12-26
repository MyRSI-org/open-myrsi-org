/**
 * Foundation 03 — duty as a shift: the ONE state machine.
 *
 * A member's availability is a `duty_shifts` row, not a flag. This module is the single place
 * that turns a row, a clock, a heartbeat age and "are they on a job" into the words every
 * surface renders — the header's own control, the roster, the dispatch board and the client
 * reading all call these and never re-derive a state from a timestamp themselves.
 *
 * The words: available — live, the clock has not run out, nobody has tasked them. "On duty"
 * in any copy
 *                means exactly this. tasked — live and a responder on an open request. Send
 *                somebody else. lapsed — the end time passed and nobody decided (the kit's
 *                word: "the clock did it"). Dispatch still sees it for LAPSED_VISIBLE_MS
 *                with the reason; it is NOT on duty and never counts ("the roster's list of
 *                who is on duty contains nobody whose shift has ended"). (off) — no row.
 *                Off is the absence of a lease (Lease.tsx), never a chip.
 *
 * Orthogonal, and about the heartbeat rather than the shift: the presence bucket `fresh | quiet`
 * on a LIVE row. Quiet = the member has not touched the app for the org's `dutyTimeoutMinutes`.
 * It switches nobody off, it is read only by dispatch-class viewers, it is never a timestamp on
 * the wire, and it is suppressed while tasked (no auto top-up, suppress lapse while tasked).
 *
 * Plain module: no React, no DB, no imports beyond types — compiles under both tsconfigs so the
 * server computes the same words the client renders.
 */

import type { DutyMode, DutyPresence, DutyShiftState } from '../types.js';

/** A shift is three hours, fixed. Not a setting; topping up adds another three from now. */
export const DEFAULT_SHIFT_MS = 3 * 60 * 60 * 1000;

/** How long after the clock ended a shift Dispatch still sees it as Lapsed, with the reason. */
export const LAPSED_VISIBLE_MS = 60 * 60 * 1000;

/** The kit's lapsing window (Lease.tsx DEFAULT_LAPSING_WITHIN_MS) restated here for the server. */
export const EXPIRING_WITHIN_MS = 15 * 60 * 1000;

export const CAPABILITY_MAX = 80;

/** The org's inactivity threshold when the setting is absent (lib/db/seeder.ts seeds 30). */
export const DEFAULT_DUTY_TIMEOUT_MINUTES = 30;
export const MIN_DUTY_TIMEOUT_MINUTES = 5;
export const MAX_DUTY_TIMEOUT_MINUTES = 720;

/**
 * The four modes, in order: each is a superset of the one before (10a's table). The order is the
 * ladder `modeAtLeast` reads, so it is never re-sorted.
 */
export const DUTY_MODES: readonly DutyMode[] = ['off', 'availability', 'elements', 'watches'];

/** What a mode turns on. */
export type DutySurface = 'toggle' | 'roster' | 'board' | 'crews' | 'rota' | 'cover';

const SURFACES_ADDED: Readonly<Record<DutyMode, readonly DutySurface[]>> = {
    off: [],
    availability: ['toggle', 'roster', 'board'],
    elements: ['crews'],
    watches: ['rota', 'cover'],
};

/** The surfaces a mode shows: its own and every lower mode's, so a mode can only add. */
export function dutySurfaces(mode: DutyMode): ReadonlySet<DutySurface> {
    const out = new Set<DutySurface>();
    if (!DUTY_MODES.includes(mode)) return out;
    for (const m of DUTY_MODES) {
        for (const s of SURFACES_ADDED[m]) out.add(s);
        if (m === mode) break;
    }
    return out;
}

/**
 * The tone of what a mode demands of the org (10a: Off "Nothing.", Availability "Nothing ongoing",
 * Elements "Somebody has to form them", Watches "Real work"), climbing with the ladder. The words are
 * the setting's; the tone is the rule, Watches' in the bad tone.
 */
export type DutyDemandTone = 'mute' | 'ok' | 'info' | 'bad';
export const DUTY_DEMAND_TONES: readonly DutyDemandTone[] = ['mute', 'ok', 'info', 'bad'];
export const DUTY_MODE_DEMAND: Readonly<Record<DutyMode, DutyDemandTone>> = {
    off: 'mute',
    availability: 'ok',
    elements: 'info',
    watches: 'bad',
};

/** Is `mode` at or above `floor` on the ladder. A value off the ladder is below every floor. */
export function modeAtLeast(mode: DutyMode, floor: DutyMode): boolean {
    const at = DUTY_MODES.indexOf(mode);
    const min = DUTY_MODES.indexOf(floor);
    return at >= 0 && min >= 0 && at >= min;
}

/**
 * The org's duty mode from its branding blob. A missing or unknown value reads as 'availability'
 * (a new org starts there; an existing org that ignores the upgrade prompt lands there too), so an
 * org that never chose and an org that chose the default are indistinguishable — on purpose.
 */
export function dutyModeOf(brandingConfig: { dutyMode?: unknown } | null | undefined): DutyMode {
    const raw = brandingConfig?.dutyMode;
    return typeof raw === 'string' && (DUTY_MODES as readonly string[]).includes(raw) ? raw as DutyMode : 'availability';
}

/** The inactivity threshold in minutes, clamped to the same band the server persists. */
export function dutyTimeoutMinutesOf(brandingConfig: { dutyTimeoutMinutes?: unknown } | null | undefined): number {
    const raw = brandingConfig?.dutyTimeoutMinutes;
    const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : DEFAULT_DUTY_TIMEOUT_MINUTES;
    return Math.min(Math.max(n, MIN_DUTY_TIMEOUT_MINUTES), MAX_DUTY_TIMEOUT_MINUTES);
}

/** The org's duty settings off its brandingConfig blob, wherever the caller read it (lib/db/duty.ts readDutySettings, the boot). */
export function dutySettingsOf(brandingConfig: unknown): { mode: DutyMode; timeoutMinutes: number } {
    const blob = brandingConfig !== null && typeof brandingConfig === 'object' ? brandingConfig : null;
    return { mode: dutyModeOf(blob), timeoutMinutes: dutyTimeoutMinutesOf(blob) };
}

/** The subset of a shift row the state machine reads. Both the DB row and the wire row satisfy it. */
export interface ShiftClock {
    endsAt: string | number | Date;
    endedAt?: string | number | Date | null;
}

const toMs = (v: string | number | Date | null | undefined): number | null => {
    if (v === null || v === undefined) return null;
    const ms = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
};

/** A row is live while it has no end and its clock has not run out. An unreadable clock is not live. */
export function isLive(row: ShiftClock, now: number): boolean {
    if (row.endedAt !== null && row.endedAt !== undefined) return false;
    const ends = toMs(row.endsAt);
    return ends !== null && now < ends;
}

/**
 * Lapsed: the clock ended it. A row a person ended ('off', 'cleared') is never lapsed — somebody
 * decided.
 */
export function isLapsedVisible(
    row: ShiftClock & { endedReason?: string | null },
    now: number,
    visibleMs: number = LAPSED_VISIBLE_MS,
): boolean {
    const ends = toMs(row.endsAt);
    if (ends === null) return false;
    if (row.endedAt === null || row.endedAt === undefined) return now >= ends;
    if (row.endedReason !== 'expired') return false;
    const ended = toMs(row.endedAt) ?? ends;
    return now - ended < visibleMs;
}

/**
 * The shift's word. `tasked` is the caller's fact (a responder on an open request) — this module
 * never looks requests up itself. Returns null for a row that is neither live nor visibly lapsed:
 * such a row is history and renders nothing (Off is the absence of a lease).
 */
export function shiftState(
    row: ShiftClock & { endedReason?: string | null },
    now: number,
    tasked: boolean,
): DutyShiftState | null {
    if (isLive(row, now)) return tasked ? 'tasked' : 'available';
    if (isLapsedVisible(row, now)) return 'lapsed';
    return null;
}

/**
 * The word a CLIENT renders for a wire row at `now`. The server computed `state` at fetch
 * time; the roster must never list somebody whose shift has ended, even on a tab that lost
 * its socket). A lapsed row stays lapsed.
 */
export function wireShiftState(shift: { state: DutyShiftState; endsAt: string | number | Date }, now: number): DutyShiftState {
    if (shift.state === 'lapsed') return 'lapsed';
    return isLive({ endsAt: shift.endsAt, endedAt: null }, now) ? shift.state : 'lapsed';
}

/** On duty right now, by the client's own clock: available or tasked, and the clock has not run out. */
export function isWireLive(shift: { state: DutyShiftState; endsAt: string | number | Date } | null | undefined, now: number): boolean {
    if (!shift) return false;
    return wireShiftState(shift, now) !== 'lapsed';
}

/** Live and inside the kit's lapsing window — the moment duty OFFERS a top-up. */
export function isExpiring(row: ShiftClock, now: number, withinMs: number = EXPIRING_WITHIN_MS): boolean {
    if (!isLive(row, now)) return false;
    const ends = toMs(row.endsAt);
    return ends !== null && ends - now <= withinMs;
}

/**
 * The presence bucket on a LIVE row. Suppressed (reads fresh) while tasked — a member on a job is
 * not nagged for not touching the app.
 */
export function presenceBucket(
    lastActiveAt: string | number | Date | null | undefined,
    timeoutMinutes: number,
    now: number,
    tasked: boolean,
): DutyPresence {
    if (tasked) return 'fresh';
    const last = toMs(lastActiveAt);
    if (last === null) return 'quiet';
    return now - last >= timeoutMinutes * 60 * 1000 ? 'quiet' : 'fresh';
}

/** The end time a fresh start or a top-up sets: three hours from now. */
export function shiftEndsAt(now: number, shiftMs: number = DEFAULT_SHIFT_MS): Date {
    return new Date(now + shiftMs);
}

/**
 * What a member can say they are up for (canvas 10a "What the capabilities are called"): the
 * org's own service types, in its own words; an org with none falls back to its specialisations;
 * an org with neither gets a plain on and off (an empty list — the picker does not render).
 */
export function capabilityOptions(
    serviceTypes: ReadonlyArray<{ name: string; isActive?: boolean }> | null | undefined,
    specialisations: ReadonlyArray<{ name: string }> | null | undefined,
): string[] {
    const active = (serviceTypes ?? []).filter((t) => t.isActive !== false).map((t) => t.name.trim()).filter(Boolean);
    if (active.length > 0) return dedupe(active);
    const specs = (specialisations ?? []).map((s) => s.name.trim()).filter(Boolean);
    return dedupe(specs);
}

const dedupe = (words: string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const w of words) {
        const key = w.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(w);
    }
    return out;
};

/**
 * Trim and bound a free-text shift field. Returns null for blank input, so an absent and an
 * empty field persist the same way. Throws on over-length: the caller (an action) reports it.
 */
export function boundShiftText(value: unknown, max: number, field: string): string | null {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') throw new Error(`${field} must be text`);
    const trimmed = value.replace(/\s+/g, ' ').trim();
    if (!trimmed) return null;
    if (trimmed.length > max) throw new Error(`${field} is longer than ${max} characters`);
    return trimmed;
}

/**
 * The dispatcher's bring-on, refused in words with nothing written. One word for a member who cannot be brought on
 * (a Client by the Client ROLE ID, departed, banned), so the refusal never tells the desk which of the three it was;
 * another org's id is a SecurityDenial (lib/db/duty.ts bringOnShift).
 */
export const BRING_ON_WORDS = Object.freeze({
    self: 'Use Go on duty to start your own shift.',
    off: 'This org does not run shifts.',
    notMember: 'Only a member of this org can be brought on duty.',
    away: 'They are away today.',
    alreadyOn: 'They are already on duty.',
    unplaced: "MyRSI couldn't check that member just now. Try again.",
});
