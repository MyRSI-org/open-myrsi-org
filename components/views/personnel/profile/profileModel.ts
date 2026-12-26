/**
 * The Profile tab's pure model.
 *
 * The person the profile is about, built from whichever source the tab was handed: the record
 * payload (the server's projection for this viewer) or, when the tab stands alone, the roster row /
 * the signed-in member. Both builders rebuild LITERALLY, key by key: nothing the profile does not
 * draw (reputation, notes, clearance, conduct, the Discord id, the derived tier) can ride through.
 *
 * The profile's law is enforced by `viewOf`: what the viewer page draws is ONLY the view keys the server projects for someone
 * other than the member. The member's own switches and stored words (`raw`) never reach the viewer, so the editor's "See it
 * as others do" and a peer's view are the same bytes.
 */
import type {
    MemberChipData,
    MemberProfilePatch,
    MemberProfileView,
    OwnMemberProfile,
    PersonnelRecord,
    SpecializationTag,
    User,
    WeekDayState,
} from '../../../../types';
import { toChipData, positionNamesOf } from '../../../../lib/memberChip';
import {
    LANGUAGE_MAX, LANGUAGES_MAX, LANGUAGE_REPEATED_PROBLEM, LANGUAGE_TOO_LONG_PROBLEM, LANGUAGES_TOO_MANY_PROBLEM,
    decodeWeek, projectProfile, type MemberProfileRow,
} from '../../../../lib/memberProfile';

/** A certification as the profile draws it. */
export interface ProfileAward {
    id: number;
    name: string;
    icon?: string;
    imageUrl?: string;
    awardedAt: string | null;
}

/** A commendation: the award, its citation and who wrote it. */
export interface ProfileCommendation extends ProfileAward {
    citation: string | null;
    awardedBy: MemberChipData | null;
}

/** Everything the profile draws that the member did NOT write: the issued half (pass [#1c]). */
export interface ProfilePerson {
    chip: MemberChipData;
    rsiHandle: string | null;
    /** Primary first, then secondary. */
    positions: string[];
    specialisations: SpecializationTag[];
    certifications: ProfileAward[];
    commendations: ProfileCommendation[];
}

/** The slices of the record payload the profile reads. */
export type ProfileRecordSlice = Pick<PersonnelRecord, 'subject' | 'specialisations' | 'certifications' | 'commendations'>;

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const optText = (v: unknown): string | undefined => text(v) ?? undefined;

/** A chip rebuilt from anything that carries the chip's keys: the eight keys, nothing else. */
function chipOf(c: MemberChipData): MemberChipData {
    return {
        id: c.id,
        name: c.name,
        avatarUrl: text(c.avatarUrl),
        callsign: text(c.callsign),
        rank: c.rank && text(c.rank.name) !== null ? { name: c.rank.name, iconUrl: text(c.rank.iconUrl) } : null,
        unit: c.unit && typeof c.unit.id === 'number' && text(c.unit.name) !== null ? { id: c.unit.id, name: c.unit.name } : null,
        position: c.position && text(c.position.name) !== null ? { name: c.position.name } : null,
        tenureSince: text(c.tenureSince),
    };
}

function specialisationsOf(list: readonly SpecializationTag[] | undefined): SpecializationTag[] {
    if (!Array.isArray(list)) return [];
    return list
        .filter((s) => s && typeof s.id === 'number' && text(s.name) !== null)
        .map((s) => ({ id: s.id, name: s.name, icon: optText(s.icon), imageUrl: optText(s.imageUrl) }));
}

/** The person, from the record the server projected for this viewer. */
export function personFromRecord(r: ProfileRecordSlice): ProfilePerson {
    const s = r.subject;
    return {
        chip: chipOf(s),
        rsiHandle: text(s.rsiHandle),
        positions: (Array.isArray(s.positions) ? s.positions : []).map((p) => text(p?.name)).filter((n): n is string => n !== null),
        specialisations: specialisationsOf(r.specialisations),
        certifications: (Array.isArray(r.certifications) ? r.certifications : []).map((c) => ({
            id: c.id, name: c.name, icon: optText(c.icon), imageUrl: optText(c.imageUrl), awardedAt: text(c.awardedAt),
        })),
        commendations: (Array.isArray(r.commendations) ? r.commendations : []).map((c) => ({
            id: c.id,
            name: c.name,
            icon: optText(c.icon),
            imageUrl: optText(c.imageUrl),
            awardedAt: text(c.awardedAt),
            citation: text(c.citation),
            awardedBy: c.awardedBy ? chipOf(c.awardedBy) : null,
        })),
    };
}

/** The person, from a roster row or the signed-in member (the tab standing alone). */
export function personFromUser(u: User): ProfilePerson {
    const positions = positionNamesOf(u);
    return {
        chip: toChipData(u),
        rsiHandle: text(u.rsiHandle),
        positions,
        specialisations: specialisationsOf(u.specializations),
        certifications: (Array.isArray(u.certifications) ? u.certifications : []).map((c) => ({
            id: c.id, name: c.name, icon: optText(c.icon), imageUrl: optText(c.imageUrl), awardedAt: text(c.awardedAt),
        })),
        commendations: (Array.isArray(u.commendations) ? u.commendations : []).map((c) => ({
            id: c.id,
            name: c.name,
            icon: optText(c.icon),
            imageUrl: optText(c.imageUrl),
            awardedAt: text(c.awardedAt),
            citation: text(c.reason),
            awardedBy: c.awardedBy ? toChipData(c.awardedBy) : null,
        })),
    };
}

/** The member's own profile (the record's `profile` key when the viewer IS the member). */
export function isOwnProfile(p: unknown): p is OwnMemberProfile {
    if (!p || typeof p !== 'object') return false;
    const o = p as Partial<OwnMemberProfile>;
    return typeof o.introShown === 'boolean'
        && typeof o.weekShown === 'boolean'
        && typeof o.tzShown === 'boolean'
        && typeof o.hasTimezone === 'boolean'
        && !!o.raw && typeof o.raw === 'object';
}

const isDayState = (d: unknown): d is WeekDayState => d === 0 || d === 1 || d === 2;

/**
 * What a viewer other than the member may see: the view keys, picked literally, or null when
 * there are none — the server's own answer for "hidden" and "empty" alike. Handed the member's
 * OwnMemberProfile it returns the same keys a peer receives, never a switch or `raw`.
 */
export function viewOf(p: MemberProfileView | OwnMemberProfile | null | undefined): MemberProfileView | null {
    if (!p || typeof p !== 'object') return null;
    const view: MemberProfileView = {};
    const callsign = text(p.callsign);
    if (callsign !== null) view.callsign = callsign;
    const intro = text(p.intro);
    if (intro !== null) view.intro = intro;
    if (p.week && Array.isArray(p.week.days)) {
        const given: readonly unknown[] = p.week.days;
        const days = Array.from({ length: 7 }, (_, i): WeekDayState => {
            const d = given[i];
            return isDayState(d) ? d : 0;
        });
        const note = text(p.week.note);
        if (note !== null) view.week = { days, note };
        else if (days.some((d) => d !== 0)) view.week = { days };
    }
    const offset = text(p.utcOffset);
    if (offset !== null) view.utcOffset = offset;
    // The languages and the craft, only as the server projected them (shown, and not empty).
    if (Array.isArray(p.languages)) {
        const languages = p.languages.map(text).filter((l): l is string => l !== null);
        if (languages.length > 0) view.languages = languages;
    }
    const craft = text(p.craft);
    if (craft !== null) view.craft = craft;
    return Object.keys(view).length === 0 ? null : view;
}

/** The stored row an OwnMemberProfile describes (the inverse of the server's projection). */
export function rowOfOwn(own: OwnMemberProfile): MemberProfileRow {
    return {
        callsign: text(own.callsign),
        intro: own.raw.intro,
        intro_shown: own.introShown,
        week_days: own.raw.weekDays,
        week_note: own.raw.weekNote,
        week_shown: own.weekShown,
        tz_shown: own.tzShown,
        languages: own.raw.languages.length > 0 ? [...own.raw.languages] : null,
        languages_shown: own.languagesShown,
        craft: own.raw.craft,
        craft_shown: own.craftShown,
    };
}

/**
 * The member's profile after a save the server accepted, re-projected here with the one projection
 * the server uses (lib/memberProfile.ts) — so the editor shows the saved state at once, before the
 * record's refetch lands. Only the keys the patch carries move.
 */
export function ownAfterPatch(own: OwnMemberProfile, patch: MemberProfilePatch, timezone: string | null, now: Date): OwnMemberProfile {
    const row = rowOfOwn(own);
    const has = (k: keyof MemberProfilePatch) => Object.prototype.hasOwnProperty.call(patch, k);
    if (has('callsign')) row.callsign = patch.callsign ?? null;
    if (has('intro')) row.intro = patch.intro ?? null;
    if (has('introShown')) row.intro_shown = patch.introShown === true;
    if (has('weekDays')) row.week_days = patch.weekDays ?? null;
    if (has('weekNote')) row.week_note = patch.weekNote ?? null;
    if (has('weekShown')) row.week_shown = patch.weekShown === true;
    if (has('tzShown')) row.tz_shown = patch.tzShown === true;
    if (has('languages')) row.languages = patch.languages && patch.languages.length > 0 ? patch.languages : null;
    if (has('languagesShown')) row.languages_shown = patch.languagesShown === true;
    if (has('craft')) row.craft = patch.craft ?? null;
    if (has('craftShown')) row.craft_shown = patch.craftShown === true;
    return projectProfile(row, { self: true, timezone, now });
}

/** "Mar 2025" in the viewer's zone; null for a missing or unreadable date. */
export function monthYear(iso: string | null | undefined, timeZone?: string | null): string | null {
    if (typeof iso !== 'string' || iso.trim() === '') return null;
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return null;
    const opts: Intl.DateTimeFormatOptions = { month: 'short', year: 'numeric' };
    try {
        return new Intl.DateTimeFormat('en-US', timeZone ? { ...opts, timeZone } : opts).format(d);
    } catch {
        // An unreadable zone: the browser's own, never a throw.
        return new Intl.DateTimeFormat('en-US', opts).format(d);
    }
}

const timeOf = (iso: string | null): number => {
    const t = iso ? new Date(iso).getTime() : NaN;
    return Number.isFinite(t) ? t : NaN;
};

/** Newest first; an award with no readable date sorts last. */
export function newestFirst<T extends { awardedAt: string | null }>(list: readonly T[]): T[] {
    return [...list].sort((a, b) => {
        const ta = timeOf(a.awardedAt);
        const tb = timeOf(b.awardedAt);
        if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
        if (Number.isNaN(ta)) return 1;
        if (Number.isNaN(tb)) return -1;
        return tb - ta;
    });
}

/** The earliest readable award date, for "since {Mon YYYY}". */
export function earliestAward(list: readonly { awardedAt: string | null }[]): string | null {
    let best: { iso: string; t: number } | null = null;
    for (const a of list) {
        const t = timeOf(a.awardedAt);
        if (Number.isNaN(t) || a.awardedAt === null) continue;
        if (best === null || t < best.t) best = { iso: a.awardedAt, t };
    }
    return best?.iso ?? null;
}

// ── The usual week ───────────────────────────────────────────────────────────────────────────

export const WEEK_DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export const WEEK_DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;
export const WEEK_STATE_WORD: Readonly<Record<WeekDayState, string>> = { 0: 'not marked', 1: 'usually', 2: 'sometimes' };

/** The next state a tap gives: none → usually → sometimes → none. */
export const nextDayState = (s: WeekDayState): WeekDayState => (s === 0 ? 1 : s === 1 ? 2 : 0);

/** Exactly seven day states, Monday first; anything missing or unreadable is "none". */
export function sevenDays(days: readonly unknown[] | null | undefined): WeekDayState[] {
    return Array.from({ length: 7 }, (_, i): WeekDayState => {
        const d = Array.isArray(days) ? days[i] : 0;
        return d === 1 || d === 2 ? d : 0;
    });
}

// ── The new member's prompts (pass [#1c]) ────────────────────────────────────────────────────

export type ProfilePromptKey = 'callsign' | 'intro' | 'week';

/**
 * The prompts still open, in order: a callsign, a line about you, the usual days. A prompt is
 * answered by what the member has STORED (a draft answers nothing), so each goes once saved.
 */
export function unansweredPrompts(own: OwnMemberProfile): ProfilePromptKey[] {
    const open: ProfilePromptKey[] = [];
    if (text(own.callsign) === null) open.push('callsign');
    if (text(own.raw.intro) === null) open.push('intro');
    if (decodeWeek(own.raw.weekDays).every((d) => d === 0) && text(own.raw.weekNote) === null) open.push('week');
    return open;
}

// ── Languages ──────────────────────────────────────────────────────────────────────────

/**
 * The languages field as the member types it ("English, German") read into the list the server stores, and the first of
 * 027's refusals it would meet, in the server's own words (lib/db/memberProfiles.ts `languagesValue` is the rule: each
 * trimmed, a blank dropped, each once with case aside, 1 to 32 characters, at most 8). Never cut to fit.
 */
export function parseLanguages(typed: string): { list: string[]; problem: string | null } {
    const list = typed.split(',').map((t) => t.trim()).filter((t) => t !== '');
    const seen = new Set<string>();
    for (const l of list) {
        if (Array.from(l).length > LANGUAGE_MAX) return { list, problem: LANGUAGE_TOO_LONG_PROBLEM };
        const key = l.toLowerCase();
        if (seen.has(key)) return { list, problem: LANGUAGE_REPEATED_PROBLEM };
        seen.add(key);
    }
    if (list.length > LANGUAGES_MAX) return { list, problem: LANGUAGES_TOO_MANY_PROBLEM };
    return { list, problem: null };
}

/** "1 commendation" / "3 commendations". */
export const commendationCount = (n: number): string => `${n} ${n === 1 ? 'commendation' : 'commendations'}`;
