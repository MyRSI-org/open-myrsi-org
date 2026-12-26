import type { PersonnelRecord } from '../../../../types';
import { dayMonthYear, monthYear } from './recordFormat';

/**
 * The service line's model. Tenure drawn to scale from the join date (`subject.memberSince`) to today, and every
 * commendation, certification, posting and rank change at its date, as a share of that span. Built only from the record
 * the server sent this viewer: what it withheld is not on the line, and a part it could not read (the postings, the rank
 * changes) draws nothing rather than a guess.
 */
export type ServiceMarkKind = 'commendation' | 'certification' | 'posting' | 'rank';

export interface ServiceMark {
    key: string;
    kind: ServiceMarkKind;
    at: string;
    /** Where on the line, 0 to 100 (a date before the join date sits at its start). */
    pct: number;
    /** What the mark says to assistive tech and on hover ("Commended: Valour in rescue, 3 Oct 2026"). */
    label: string;
    /** A commendation's name (its ribbon is drawn from the name). */
    name?: string;
}

export interface RankSegment {
    key: string;
    name: string | null;
    from: number;
    to: number;
    /** The rank held today. */
    current: boolean;
}

export interface ServiceLineModel {
    startLabel: string;
    sinceWords: string;
    /** Year ticks inside the span. */
    years: { year: number; pct: number }[];
    /** Every mark, in date order (the order they land in). */
    marks: ServiceMark[];
    /**
     * The rank lane from the day the record holds rank history; empty when it is not known. `fromWords` on a file wide enough
     * to hold them beside the rank's name (the boards), `fromShortWords` below it; neither is ever cut.
     */
    rank: { from: number; fromWords: string | null; fromShortWords: string | null; segments: RankSegment[]; currentName: string | null; sinceWords?: string } | null;
}

const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : Number.NaN);

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The phone's one control over the line: what it holds in a sentence, then where it goes. */
export function serviceLineSummary(model: ServiceLineModel, isSelf: boolean): string {
    const of = (kind: ServiceMarkKind) => model.marks.filter((m) => m.kind === kind && !m.key.endsWith('-end')).length;
    const rank = model.rank?.currentName && model.rank.sinceWords ? `, ${model.rank.currentName} ${model.rank.sinceWords}` : '';
    return `${isSelf ? 'Your service line' : 'Service line'}, ${model.sinceWords.replace(/^Since /, '')} to today: ${count(of('commendation'), 'commendation', 'commendations')}, ${count(of('certification'), 'certification', 'certifications')}, ${count(of('posting'), 'posting', 'postings')}${rank}. Open Service.`;
}

/** The axis's words are 12px: a glyph is at most 7.2px wide (the mono's 0.6em advance, wider than the sans), 6px apart. */
export const AXIS_GLYPH_PX = 7.2;
const AXIS_GAP_PX = 6;
/** The axis's end, and its start on a narrow file (the phone board): the month and year would crowd the first year. */
export const AXIS_END_LABEL = 'Today';
export const AXIS_JOINED_LABEL = 'Joined';

/**
 * The year labels drawn under a line `widthPx` wide whose start reads `startLabel`: each only where it clears the start
 * label, the year drawn before it and Today (its tick stays either way). Not measured yet (0): those from 8% to 92%.
 */
export function axisYears(years: ServiceLineModel['years'], widthPx: number, startLabel: string): ServiceLineModel['years'] {
    if (!(widthPx > 0)) return years.filter((y) => y.pct > 8 && y.pct < 92);
    const endLeft = widthPx - AXIS_END_LABEL.length * AXIS_GLYPH_PX - AXIS_GAP_PX;
    let clearFrom = startLabel.length * AXIS_GLYPH_PX + AXIS_GAP_PX;
    const drawn: ServiceLineModel['years'] = [];
    for (const y of years) {
        const half = (String(y.year).length * AXIS_GLYPH_PX) / 2;
        const centre = (y.pct / 100) * widthPx;
        if (centre - half >= clearFrom && centre + half <= endLeft) {
            drawn.push(y);
            clearFrom = centre + half + AXIS_GAP_PX;
        }
    }
    return drawn;
}

/** A date's place on a span, clamped to its ends. */
export function linePct(at: number, start: number, end: number): number {
    if (!(end > start) || Number.isNaN(at)) return 0;
    const p = ((at - start) / (end - start)) * 100;
    return Math.min(100, Math.max(0, Math.round(p * 10) / 10));
}

export function serviceLineOf(record: PersonnelRecord, now: number, timeZone?: string | null): ServiceLineModel | null {
    const start = ms(record.subject.memberSince);
    if (Number.isNaN(start) || !(now > start)) return null;
    const pct = (iso: string) => linePct(ms(iso), start, now);
    const day = (iso: string) => dayMonthYear(iso, timeZone);
    const marks: ServiceMark[] = [];
    for (const c of record.commendations) {
        marks.push({ key: `c-${c.id}-${c.awardedAt}`, kind: 'commendation', at: c.awardedAt, pct: pct(c.awardedAt), label: `Commended: ${c.name}, ${day(c.awardedAt)}`, name: c.name });
    }
    for (const c of record.certifications) {
        marks.push({ key: `q-${c.id}-${c.awardedAt}`, kind: 'certification', at: c.awardedAt, pct: pct(c.awardedAt), label: `Certified: ${c.name}, ${day(c.awardedAt)}` });
    }
    if (record.positions.state === 'ok') {
        for (const p of record.positions.data) {
            const seat = p.kind === 'government';
            marks.push({ key: `p-${p.kind}-${p.id}`, kind: 'posting', at: p.startedAt, pct: pct(p.startedAt), label: seat ? `Took the ${p.positionName} seat, ${day(p.startedAt)}` : `Posted to ${p.positionName}, ${day(p.startedAt)}` });
            if (p.endedAt) {
                marks.push({ key: `p-${p.kind}-${p.id}-end`, kind: 'posting', at: p.endedAt, pct: pct(p.endedAt), label: seat ? `Left the ${p.positionName} seat, ${day(p.endedAt)}` : `Left ${p.positionName}, ${day(p.endedAt)}` });
            }
        }
    }
    // The rank lane: only from rank changes the server read (never a guessed history).
    let rank: ServiceLineModel['rank'] = null;
    const currentName = record.subject.rank?.name ?? null;
    if (record.events.state === 'ok') {
        const changes = record.events.data.filter((e) => e.kind === 'rank').sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
        for (const e of changes) {
            marks.push({ key: `r-${e.id}`, kind: 'rank', at: e.at, pct: pct(e.at), label: `Rank changed to ${e.toLabel ?? 'none'}, ${day(e.at)}` });
        }
        // Rank history begins where the org's history began, or at the first change when that day is not known. A cut window
        // (the newest RECORD_EVENTS_CAP lines, `eventsMeta.saturated`) knows rank only from its oldest line: a change before
        // it is not on the record sent, so the lane never claims a rank across days the window does not hold.
        const cut = record.eventsMeta?.saturated === true;
        const windowFrom = cut ? record.eventsMeta?.oldestIncludedAt ?? changes[0]?.at ?? null : null;
        const knownFrom = cut
            ? (windowFrom && record.historySince && ms(record.historySince) > ms(windowFrom) ? record.historySince : windowFrom)
            : record.historySince ?? changes[0]?.at ?? null;
        const fromPct = knownFrom ? pct(knownFrom) : null;
        if (fromPct !== null) {
            const segments: RankSegment[] = [];
            let cursor = fromPct;
            let held: string | null = changes.length > 0 ? changes[0].fromLabel : currentName;
            for (const e of changes) {
                const at = pct(e.at);
                if (at > cursor) segments.push({ key: `seg-${e.id}`, name: held, from: cursor, to: at, current: false });
                cursor = Math.max(cursor, at);
                held = e.toLabel;
            }
            if (cursor < 100) segments.push({ key: 'seg-now', name: held, from: cursor, to: 100, current: true });
            const latest = changes.length > 0 ? changes[changes.length - 1].at : null;
            rank = {
                from: fromPct,
                fromWords: fromPct > 0 && knownFrom ? `Rank on record from ${day(knownFrom)}` : null,
                fromShortWords: fromPct > 0 && knownFrom ? `Rank from ${day(knownFrom)}` : null,
                segments,
                currentName,
                ...(latest ? { sinceWords: `since ${day(latest)}` } : {}),
            };
        } else if (currentName) {
            rank = { from: 100, fromWords: null, fromShortWords: null, segments: [], currentName };
        }
    } else if (currentName) {
        rank = { from: 100, fromWords: null, fromShortWords: null, segments: [], currentName };
    }
    marks.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const years: { year: number; pct: number }[] = [];
    const first = new Date(start).getUTCFullYear() + 1;
    const last = new Date(now).getUTCFullYear();
    for (let y = first; y <= last; y += 1) {
        const t = Date.UTC(y, 0, 1);
        if (t > start && t < now) years.push({ year: y, pct: linePct(t, start, now) });
    }
    return { startLabel: monthYear(record.subject.memberSince, timeZone), sinceWords: `Since ${day(record.subject.memberSince)}`, years, marks, rank };
}
