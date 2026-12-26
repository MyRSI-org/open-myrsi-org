import { WEEK_KIND_SPECS, WEEK_KINDS, type WeekKind, type WeekScope, type WeekZoneSource } from '../../../lib/week/kinds';
import { GROUP_WORDS, listWords } from '../search/searchWords';
import type { SearchGroup } from '../../../lib/search/kinds';
import { moduleOn } from '../../../lib/modules';
import type { ViewGateContext } from '../../../lib/viewGates';

// =============================================================================
// A row's chip wears its module's glyph and hue from Search's map (a row belongs to the module that wrote it and says so),
// with the week's own word for the module (lib/week/kinds.ts). Pure.
// =============================================================================

/** Each kind's module as Search draws it (its glyph and hue): Duty sits under Personnel. */
const KIND_GROUP: Readonly<Record<WeekKind, SearchGroup>> = Object.freeze({
    operation: 'operations', event: 'events', watch: 'people', shift: 'people', government: 'legislation', era: 'stock',
    booking: 'ships', loan: 'ships', run: 'courses', interview: 'cases', onboarding: 'cases', milestone: 'contracts',
});

/** The row's module chip: the module's word, its glyph and its hue. */
export function moduleChipOf(kind: WeekKind): { word: string; icon: string; tone: string } {
    const g = GROUP_WORDS[KIND_GROUP[kind]];
    return { word: WEEK_KIND_SPECS[kind].word, icon: g.icon, tone: g.tone };
}

/** A strip cell's fill in its first row's module hue (literal classes, so the build keeps them). */
const FILL: Readonly<Record<string, string>> = Object.freeze({
    'text-ok': 'bg-ok/40', 'text-info': 'bg-info/40', 'text-warn': 'bg-warn/45', 'text-alert': 'bg-alert/40', 'text-accent': 'bg-accent/40',
});
export const cellFillOf = (kind: WeekKind): string => FILL[moduleChipOf(kind).tone] ?? 'bg-info/40';

/** What a kind's rows are called in a sentence ("Bookings and Academy runs couldn't be read.") and on the Kinds facet. */
const KIND_NOUN: Readonly<Record<WeekKind, string>> = Object.freeze({
    operation: 'operations', event: 'events', watch: 'watches', shift: 'shifts', government: 'Government', era: 'eras',
    booking: 'bookings', loan: 'loans', run: 'Academy runs', interview: 'interviews', onboarding: 'onboarding reviews',
    milestone: 'contract milestones',
});
export const kindNounOf = (kind: WeekKind): string => KIND_NOUN[kind];
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
export const kindLabelOf = (kind: WeekKind): string => capital(KIND_NOUN[kind]);

/** The banner over the rows that came: the kinds that did not answer, by name; a first read's failed band as part of the week. */
export function failedWords(kinds: readonly WeekKind[], unnamed: boolean): string | null {
    const names = kinds.map(kindNounOf);
    if (unnamed) names.push(names.length > 0 ? 'the rest of the week' : 'part of the week');
    return names.length === 0 ? null : `${capital(listWords(names))} couldn't be read.`;
}

/** The day's foot while a kind is partial: a floor, never a count. */
export function partialWords(kinds: readonly WeekKind[]): string | null {
    return kinds.length === 0 ? null : `More ${listWords(kinds.map(kindNounOf))} this week than shown.`;
}

/**
 * Where a kind's rows live, for the partial foot line (drawn only where it opens for this viewer). Each is an address, never a
 * bare view key: the foot asks Search's recordLinkOpens, which reads the view from the address, so a bare key never opens.
 */
const KIND_PLACE: Readonly<Partial<Record<WeekKind, { to: string; label: string }>>> = Object.freeze({
    operation: { to: '?view=operations', label: 'Open Operations' },
    event: { to: '?view=operations&tab=events', label: 'Open Events' },
    watch: { to: '?view=roster&tab=cover', label: 'Open the cover' },
    government: { to: '?view=government', label: 'Open Government' },
    booking: { to: '?view=fleet', label: 'Open Fleet' },
    loan: { to: '?view=fleet', label: 'Open Fleet' },
    run: { to: '?view=academy', label: 'Open the Academy' },
    interview: { to: '?view=people-ops', label: 'Open People Ops' },
    onboarding: { to: '?view=people-ops', label: 'Open People Ops' },
    milestone: { to: '?view=marketplace', label: 'Open the Marketplace' },
});
/** The places the partial kinds' rows live, one each. */
export function partialPlacesOf(kinds: readonly WeekKind[]): Array<{ to: string; label: string }> {
    const seen = new Set<string>();
    const out: Array<{ to: string; label: string }> = [];
    for (const k of kinds) {
        const p = KIND_PLACE[k];
        if (p && !seen.has(p.to)) { seen.add(p.to); out.push(p); }
    }
    return out;
}

/** Nothing that day, every kind whole. */
export const DAY_EMPTY = 'Nothing on.';
/** Nothing all week, every kind whole. */
export function weekEmptyWords(scope: WeekScope, unitName: string | null): string {
    if (scope === 'mine') return 'Nothing on your week.';
    if (scope === 'unit' && unitName) return `Nothing for ${unitName} this week.`;
    return 'Nothing on this week.';
}
/** A day holding no row while a kind is partial or failed: never said empty. */
export const DAY_NOT_KNOWN = 'Not known.';

/** My unit's one line: the kinds it does not sort by unit, of the modules this org has on. */
export function unitLeftOutWords(gate: Pick<ViewGateContext, 'features' | 'governmentsEnabled'>): string | null {
    const left = WEEK_KINDS.filter((k) => {
        const spec = WEEK_KIND_SPECS[k];
        if (spec.scopes.includes('unit')) return false;
        if (spec.module === null) return true;
        return spec.module === 'government' ? gate.governmentsEnabled : moduleOn(gate.features, spec.module);
    });
    return left.length === 0 ? null : `Not sorted by unit: ${listWords(left.map(kindNounOf))}.`;
}

/** The zone's offset from UTC at an instant, in minutes, or null when Intl cannot read the zone. */
export function utcOffsetMinutes(zone: string, atMs: number): number | null {
    try {
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).formatToParts(new Date(atMs));
        const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
        const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
        const whole = Math.floor(atMs / 1000) * 1000;
        const min = Math.round((wall - whole) / 60_000);
        return Number.isFinite(min) ? min : null;
    } catch {
        return null;
    }
}

/** "UTC+10", "UTC+5:30", "UTC-3", "UTC". */
export function offsetWords(min: number): string {
    if (min === 0) return 'UTC';
    const abs = Math.abs(min);
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    return `UTC${min > 0 ? '+' : '-'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/**
 * The header's zone in words: "Your time: Australia/Brisbane, UTC+10" from the profile; "This device's time: …" from the
 * device, with the way to set one's own; "Times in UTC" when neither.
 */
export function zoneWords(zone: string, source: WeekZoneSource, atMs: number): { words: string; setYours: boolean } {
    if (source === 'utc') return { words: 'Times in UTC', setYours: true };
    const min = utcOffsetMinutes(zone, atMs);
    const where = min === null ? zone : `${zone}, ${offsetWords(min)}`;
    return source === 'profile'
        ? { words: `Your time: ${where}`, setYours: false }
        : { words: `This device's time: ${where}`, setYours: true };
}

const fmt = (zone: string, o: Intl.DateTimeFormatOptions) => {
    try { return new Intl.DateTimeFormat('en-GB', { ...o, timeZone: zone }); } catch { return new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' }); }
};

/** "Saturday 28 November": the chosen day's heading, on the zone's calendar. */
export const dayHeadingOf = (startsMs: number, zone: string): string =>
    fmt(zone, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(startsMs));

/** A strip cell's words: "Mon" and "23". */
export function cellWordsOf(startsMs: number, zone: string): { weekday: string; date: string } {
    const d = new Date(startsMs);
    return { weekday: fmt(zone, { weekday: 'short' }).format(d), date: fmt(zone, { day: 'numeric' }).format(d) };
}

/** "Thu": a span's end weekday, for "until Thu 20:00". */
export const weekdayShortOf = (atMs: number, zone: string): string => fmt(zone, { weekday: 'short' }).format(new Date(atMs));
