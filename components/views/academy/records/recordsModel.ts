import { ACADEMY_DUE_STATES, type AcademyBlock, type AcademyDueState, type AcademyIntake, type AcademyRecords, type AcademyRecordsSide } from '../../../../lib/academyReads';
import { isRemedy } from '../course/coursePageModel';
import { band, isPerson } from '../learning/learningModel';

/**
 * Records, the pure half: `academy_records` landed band by band, the query each list pages on, and the words the three
 * bands draw. Every figure is the reader's exact count or the difference of two of them; no member is ever given a rate:
 * the show rate is the org's, over runs, never a person's. No React.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isCert = (v: unknown): v is { id: number; name: string } => isObj(v) && isId(v.id) && isStr(v.name);
const isIdOrNull = (v: unknown): v is number | null => v === null || isId(v);

type Ok<B> = B extends { state: 'ok'; data: infer D } ? D : never;
export type HoldersBand = Ok<AcademyRecords['holders']>;
export type LackingBand = Ok<NonNullable<AcademyRecords['lacking']>>;
export type CurrencyBand = Ok<AcademyRecords['currency']>;
export type DueBand = Ok<NonNullable<AcademyRecords['due']>>;
export type WorkingBand = Ok<AcademyRecords['working']>;
export type LackingRow = LackingBand['rows'][number];
export type HoldingBand = Ok<NonNullable<AcademyRecords['holding']>>;
export type HoldingRow = HoldingBand['rows'][number];
export type RemediesBand = Ok<NonNullable<AcademyRecords['remedies']>>;
export type DueRow = DueBand['rows'][number];
export type CurrencyRow = CurrencyBand[number];

const isHolders = (v: unknown): v is HoldersBand => isObj(v) && isCount(v.of) && Array.isArray(v.rows)
    && v.rows.every((r) => isObj(r) && isCert(r.certificate) && isCount(r.holders));
const isMeets = (v: unknown): boolean => v === undefined || (isObj(v) && isCount(v.met) && isCount(v.of));
const isLacking = (v: unknown): v is LackingBand => isObj(v) && isId(v.certificationId) && Array.isArray(v.rows) && isStrOrNull(v.next ?? null)
    && v.rows.every((r) => isObj(r) && isPerson(r.member) && isIdOrNull(r.unitId ?? null) && isMeets(r.meets) && typeof r.asksPosition === 'boolean');
const isHolding = (v: unknown): v is HoldingBand => isObj(v) && isId(v.certificationId) && Array.isArray(v.rows) && isStrOrNull(v.next ?? null)
    && v.rows.every((r) => isObj(r) && isPerson(r.member) && isIdOrNull(r.unitId ?? null) && isStrOrNull(r.awardedAt ?? null)
        && (r.awardedBy === null || isPerson(r.awardedBy)));
const isRemedies = (v: unknown): v is RemediesBand => isObj(v) && Object.entries(v).every(([k, r]) => isRemedy(r) && String(r.certificationId) === k);
const isCurrency = (v: unknown): v is CurrencyBand => Array.isArray(v) && v.every((r) => isObj(r) && isCert(r.certificate) && isId(r.refreshMonths)
    && isCount(r.holders) && isCount(r.dueSoon) && isCount(r.lapsed) && isStrOrNull(r.earliestDue ?? null));
const isDue = (v: unknown): v is DueBand => isObj(v) && isId(v.certificationId) && (ACADEMY_DUE_STATES as readonly unknown[]).includes(v.state)
    && isStrOrNull(v.next ?? null) && Array.isArray(v.rows)
    && v.rows.every((r) => isObj(r) && isPerson(r.member) && isStr(r.awardedAt) && isStrOrNull(r.reviewedAt ?? null) && isStr(r.dueAt) && typeof r.lapsed === 'boolean');
const isWorking = (v: unknown): v is WorkingBand => isObj(v) && isCount(v.completedLast90) && isCount(v.completedPrior90)
    && isCount(v.finishedNotSignedOff) && isStrOrNull(v.finishedOldestAt ?? null) && isCount(v.showMarked) && isCount(v.showPresentOrLate)
    && isCount(v.quietCourses) && v.showPresentOrLate <= v.showMarked;

/** `academy_records`' answer, each band landed on its own; null when the answer is not the read at all. */
export function landRecords(raw: unknown): AcademyRecords | null {
    const r = isObj(raw) ? raw.academyRecords : null;
    if (!isObj(r)) return null;
    const out: AcademyRecords = {
        holders: band(r.holders, isHolders),
        currency: band(r.currency, isCurrency),
        working: band(r.working, isWorking),
    };
    if (r.lacking !== undefined) out.lacking = band(r.lacking, isLacking);
    if (r.holding !== undefined) out.holding = band(r.holding, isHolding);
    if (r.remedies !== undefined) out.remedies = band(r.remedies, isRemedies);
    if (r.due !== undefined) out.due = band(r.due, isDue);
    return out;
}

/** One band's data, or a throw for a list that pages on it (the pager says Unavailable, never an empty page). */
export function okOrThrow<T>(b: AcademyBlock<T> | undefined, what: string): T {
    if (!b || b.state !== 'ok') throw new Error(`academy_records: ${what} could not be read`);
    return b.data;
}

export interface RecordsQuery {
    cert?: number | null;
    unit?: number | null;
    lackingAfter?: string | null;
    /** Band 1's page for `cert`: who lacks it (absent) or who holds it. */
    side?: AcademyRecordsSide;
    holdersAfter?: string | null;
    due?: AcademyDueState | null;
    dueAfter?: string | null;
}

/** The subset string for a read: the three bands, and with `cert` a page of who lacks it (or holds it) or (with `due`) who falls due. */
export function recordsQuery(q: RecordsQuery = {}): string {
    const parts = ['academy_records'];
    if (q.cert != null) parts.push(`cert=${q.cert}`);
    if (q.cert != null && q.side === 'holds') parts.push('side=holds');
    if (q.cert != null && q.unit != null) parts.push(`unit=${q.unit}`);
    if (q.cert != null && q.lackingAfter) parts.push(`lacking_after=${encodeURIComponent(q.lackingAfter)}`);
    if (q.cert != null && q.side === 'holds' && q.holdersAfter) parts.push(`holders_after=${encodeURIComponent(q.holdersAfter)}`);
    if (q.cert != null && q.due) parts.push(`due=${q.due}`);
    if (q.cert != null && q.due && q.dueAfter) parts.push(`due_after=${encodeURIComponent(q.dueAfter)}`);
    return parts.join('&');
}

const DAY = 86_400_000;
const n = (v: number) => v.toLocaleString('en-GB');

/** "41 of 412 hold it". */
export const holdsWords = (holders: number, of: number): string => `${n(holders)} of ${n(of)} hold it`;

/** An intake a member can still be added to: no cap, or a seat left (the server decides; this only spares a sure refusal). */
export const hasSeat = (i: AcademyIntake): boolean => i.seatsLeft === null || i.seatsLeft > 0;

/** A certificate's currency tile: Lapsed while anyone has lapsed, else how soon the first holder falls due. */
export function dueTile(row: Pick<CurrencyRow, 'lapsed' | 'earliestDue'>, now: number): { words: string; tone: 'risk' | 'warn' | 'mute' } {
    if (row.lapsed > 0) return { words: 'Lapsed', tone: 'risk' };
    const t = row.earliestDue ? Date.parse(row.earliestDue) : NaN;
    if (!Number.isFinite(t)) return { words: 'None due', tone: 'mute' };
    const days = Math.max(0, Math.ceil((t - now) / DAY));
    if (days < 60) return { words: `In ${days}d`, tone: 'warn' };
    return { words: `In ${Math.round(days / 30)}m`, tone: 'mute' };
}

/** A currency row's line: the certificate, who is due and lapsed, its interval. */
export function currencyWords(row: CurrencyRow): string {
    const parts: string[] = [];
    if (row.dueSoon > 0 || row.lapsed === 0) parts.push(`${n(row.dueSoon)} ${row.dueSoon === 1 ? 'holder' : 'holders'} due`);
    if (row.lapsed > 0) parts.push(`${n(row.lapsed)} lapsed`);
    parts.push(`${n(row.holders)} held`);
    parts.push(row.refreshMonths === 1 ? 'every month' : `every ${n(row.refreshMonths)} months`);
    return parts.join(' · ');
}

export const DUE_STATE_WORDS: Readonly<Record<AcademyDueState, string>> = Object.freeze({ due: 'Due soon', lapsed: 'Lapsed', all: 'Every holder' });
export const isDueState = (v: unknown): v is AcademyDueState => (ACADEMY_DUE_STATES as readonly unknown[]).includes(v);
/** Review opens on whoever has lapsed when anyone has, else on who is due. */
export const reviewState = (row: Pick<CurrencyRow, 'lapsed'>): AcademyDueState => (row.lapsed > 0 ? 'lapsed' : 'due');

/** Band 3's "Certified" sub line: this 90 days against the 90 before (two exact counts). */
export function certifiedDeltaWords(w: Pick<WorkingBand, 'completedLast90' | 'completedPrior90'>): { words: string; tone: 'ok' | 'warn' | 'mute' } {
    const d = w.completedLast90 - w.completedPrior90;
    if (d === 0) return { words: 'Same as the 90 days before', tone: 'mute' };
    return d > 0 ? { words: `+${n(d)} on the 90 days before`, tone: 'ok' } : { words: `${n(d)} on the 90 days before`, tone: 'warn' };
}

/** How long the oldest finished, not signed off, has waited ("oldest 31 days"); none when the reader sent no date. */
export function oldestWords(at: string | null, now: number): string | null {
    const t = at ? Date.parse(at) : NaN;
    if (!Number.isFinite(t)) return null;
    const days = Math.max(0, Math.floor((now - t) / DAY));
    return days === 1 ? 'oldest 1 day' : `oldest ${n(days)} days`;
}

/** The org's show rate over finished runs (present or late, of those marked); null when no one was marked. */
export function showRate(w: Pick<WorkingBand, 'showMarked' | 'showPresentOrLate'>): number | null {
    if (w.showMarked === 0) return null;
    return Math.round((100 * w.showPresentOrLate) / w.showMarked);
}
