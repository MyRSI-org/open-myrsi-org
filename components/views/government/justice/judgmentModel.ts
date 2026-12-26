import { CONDUCT_SANCTION_TYPES, SUSPENSION_MAX_DAYS, SUSPENSION_MIN_DAYS, isSuspendablePrivilege, type SanctionKind, type SuspendablePrivilege } from '../../../../lib/sanctions';
import { JUDGMENT_FINDINGS, JUSTICE_WORDS, type AppealOutcome, type HearingMode, type JudgmentFinding, type JusticeCaseKind } from '../../../../lib/justice';
import { JUDGMENT_LIST_FINDINGS, type GovJudgmentAction, type GovJudgmentRecord, type JudgmentListFinding } from '../../../../lib/justiceReads';
import type { ChipTone } from '../../../shared/ui';

/**
 * What Enter judgment, the judgment record and Judgments read and say. Pure: no React. The preview (`gov:preview_judgment`)
 * lands only in the shape the dialog reads, anything else is a read that failed; the court's picks become the writer's own
 * input shape (lib/db/government/justice/actions.ts RemedyInput), and a line that is not complete is never sent as if it
 * were.
 */

// ── The preview ──────────────────────────────────────────────────────────────────

/**
 * One line of a judgment as the server words it: what it does, and the desk it goes to (null: the app does it). A stored
 * draft line a switch now refuses carries the server's refusal code (FINE_OFF, MODULE_OFF): that version can't be signed.
 */
export interface PreviewLine { kind: string; words: string; desk: string | null; refused?: 'FINE_OFF' | 'MODULE_OFF' }

export interface JudgmentDraftView {
    version: number;
    finding: JudgmentFinding;
    appealOutcome: AppealOutcome | null;
    body: string;
    signed: number[];
    dissented: number[];
    lines: PreviewLine[];
}

export interface JudgmentPreviewView {
    mode: HearingMode;
    offers: Array<{ kind: SanctionKind; preselected: boolean }>;
    privileges: SuspendablePrivilege[];
    accounts: Array<{ id: number; name: string }>;
    peopleOps: Array<{ sanctionId: string; kind: SanctionKind; state: string }>;
    lines: PreviewLine[];
    draft: JudgmentDraftView | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isLine = (v: unknown): v is PreviewLine => isObj(v) && isStr(v.kind) && isStr(v.words) && (v.desk === null || isStr(v.desk))
    && (v.refused === undefined || v.refused === 'FINE_OFF' || v.refused === 'MODULE_OFF');
const isFinding = (v: unknown): v is JudgmentFinding => isStr(v) && (JUDGMENT_FINDINGS as readonly string[]).includes(v);

/** `gov:preview_judgment`'s answer, or null when it does not have the shape the dialog reads. */
export function landJudgmentPreview(raw: unknown): JudgmentPreviewView | null {
    if (!isObj(raw) || (raw.mode !== 'tribunal' && raw.mode !== 'court')) return null;
    const { offers, privileges, accounts, peopleOps, lines, draft } = raw;
    if (!Array.isArray(offers) || !offers.every((o) => isObj(o) && isStr(o.kind) && typeof o.preselected === 'boolean')) return null;
    if (!Array.isArray(privileges) || !privileges.every(isSuspendablePrivilege)) return null;
    if (!Array.isArray(accounts) || !accounts.every((a) => isObj(a) && isId(a.id) && isStr(a.name))) return null;
    if (!Array.isArray(peopleOps) || !peopleOps.every((r) => isObj(r) && isStr(r.sanctionId) && isStr(r.kind) && isStr(r.state))) return null;
    if (!Array.isArray(lines) || !lines.every(isLine)) return null;
    let landedDraft: JudgmentDraftView | null = null;
    if (draft !== null && draft !== undefined) {
        if (!isObj(draft) || !isId(draft.version) || !isFinding(draft.finding) || !isStr(draft.body)) return null;
        if (!Array.isArray(draft.signed) || !draft.signed.every(isId) || !Array.isArray(draft.dissented) || !draft.dissented.every(isId)) return null;
        if (!Array.isArray(draft.lines) || !draft.lines.every(isLine)) return null;
        const outcome = draft.appealOutcome;
        if (outcome !== null && outcome !== undefined && outcome !== 'upheld' && outcome !== 'replaced') return null;
        landedDraft = {
            version: draft.version, finding: draft.finding, appealOutcome: (outcome ?? null) as AppealOutcome | null, body: draft.body,
            signed: draft.signed as number[], dissented: draft.dissented as number[], lines: draft.lines as PreviewLine[],
        };
    }
    return {
        mode: raw.mode,
        offers: offers as JudgmentPreviewView['offers'],
        privileges: privileges as JudgmentPreviewView['privileges'],
        accounts: accounts as JudgmentPreviewView['accounts'],
        peopleOps: peopleOps as JudgmentPreviewView['peopleOps'],
        lines: lines as PreviewLine[],
        draft: landedDraft,
    };
}

// ── The finding, in words ────────────────────────────────────────────────────────

export const FINDING_CHOICES = [
    { value: 'not_proven', label: 'Not proven' },
    { value: 'proven', label: 'Proven' },
    { value: 'proven_no_sanction', label: 'Proven, no sanction' },
] as const;

/** What each finding means, said under the choice (the third is 24t's "no sanction" sentence). */
export const FINDING_SENTENCE: Readonly<Record<JudgmentFinding, string>> = Object.freeze({
    not_proven: 'The case is not made out. Nothing follows from it.',
    proven: 'The case is made out. Choose what follows from it below.',
    proven_no_sanction: 'The rule was broken and the reason was good. Saying so publicly is the whole remedy.',
});

export const APPEAL_CHOICES = [
    { value: 'upheld', label: 'Uphold the judgment' },
    { value: 'replaced', label: 'Replace it' },
] as const;

export const APPEAL_SENTENCE: Readonly<Record<AppealOutcome, string>> = Object.freeze({
    upheld: 'The first judgment stands, with everything it did.',
    replaced: 'The first judgment is replaced, never deleted. What it did is put right, then this finding takes its place.',
});

// ── A judgment's lines ───────────────────────────────────────────────────────────

/** Each kind's name on a line (the court's own kinds and the put-right kinds included). */
export const SANCTION_LABEL: Readonly<Record<SanctionKind, string>> = Object.freeze({
    conduct: 'An entry on the conduct record',
    fine: 'A sum owed to the treasury',
    suspension: 'Suspension of a privilege',
    seat_removal: 'Removal from an office',
    order_revoke: 'Revoke the order',
    election_void: 'Void the election',
    org_removal: 'Removal from the org',
    rank_demotion: 'Demotion in rank',
    unit_transfer: 'Transfer out of a unit',
    reseat: 'A seat given back',
    ban_review: 'A removal reviewed',
    rank_restore: 'A rank given back',
    fine_refund: 'A fine paid back',
});
export const labelOf = (kind: string): string => (SANCTION_LABEL as Readonly<Record<string, string>>)[kind] ?? 'A line of the judgment';

/** The court's own lines (a challenge's revoke or void), in the recommendations column. */
export const COURT_LINE: Readonly<Record<'order_revoke' | 'election_void', { icon: string; consequence: string }>> = Object.freeze({
    order_revoke: { icon: 'fa-file-circle-xmark', consequence: 'Sent to the government administrator to revoke.' },
    election_void: { icon: 'fa-box-archive', consequence: 'Sent to the electoral officers to void.' },
});

/** Who answers a desk's line, in words (a permission is never shown). */
export const DESK_WORDS: Readonly<Record<string, string>> = Object.freeze({
    'gov:admin': 'The government administrator',
    'gov:manage': 'Whoever manages the government',
    'gov:electoral_officer': 'The electoral officers',
    'admin:user:ban': 'Whoever can ban members',
    'admin:user:update': 'Whoever can change ranks',
});
export const deskWords = (desk: string | null): string => (desk ? DESK_WORDS[desk] ?? 'Its desk' : "The unit's leads");

/** A line goes to somebody who must act: it has a desk, or it is a transfer. */
export const goesToDesk = (l: { kind: string; desk: string | null; mode?: string }): boolean =>
    l.desk !== null || l.mode === 'owes' || l.kind === 'unit_transfer';

/** The commit band's summary: what the app will do now, and what goes to which desk. */
export function lineSummary(lines: readonly PreviewLine[]): { now: PreviewLine[]; desks: PreviewLine[] } {
    return { now: lines.filter((l) => !goesToDesk(l)), desks: lines.filter((l) => goesToDesk(l)) };
}

/**
 * A draft whose stored lines a switch now refuses, in the server's words: each refusal once, then that the version can't
 * be signed. Null when every line can be carried out.
 */
export function draftRefusalWords(lines: readonly PreviewLine[]): string | null {
    const codes = [...new Set(lines.flatMap((l) => (l.refused ? [l.refused] : [])))];
    if (codes.length === 0) return null;
    return `${codes.map((c) => JUSTICE_WORDS[c].words).join(' ')} This version can't be signed. Write a new version.`;
}

// ── The court's picks, as the writer reads them ──────────────────────────────────

export interface RemedyParams {
    type: string; amount: string; accountId: string; privilege: string; days: string; holderId: string; toRankId: string; toUnitId: string;
}
export const NO_REMEDY_PARAMS: RemedyParams = Object.freeze({
    type: 'Warning', amount: '', accountId: '', privilege: '', days: '7', holderId: '', toRankId: '', toUnitId: '',
});

const wholeOf = (s: string): number | null => (/^[1-9][0-9]{0,9}$/.test(s.trim()) ? Number(s.trim()) : null);

/**
 * One picked line as the writer's input (`RemedyInput`), or null while it is not complete (an amount, an account, the days,
 * a seat, a rank, a unit still to choose). A removal's seat is the case's own: the server names it.
 */
export function remedyOf(kind: string, p: RemedyParams, caseKind: JusticeCaseKind): Record<string, unknown> | null {
    switch (kind) {
        case 'conduct': return (CONDUCT_SANCTION_TYPES as readonly string[]).includes(p.type) ? { kind, type: p.type } : null;
        case 'fine': { const amount = wholeOf(p.amount); const accountId = wholeOf(p.accountId); return amount && accountId ? { kind, amount, accountId } : null; }
        case 'suspension': {
            const days = wholeOf(p.days);
            return p.privilege && days && days >= SUSPENSION_MIN_DAYS && days <= SUSPENSION_MAX_DAYS ? { kind, privilege: p.privilege, days } : null;
        }
        case 'seat_removal': {
            if (caseKind === 'office_removal') return { kind };
            const holderId = wholeOf(p.holderId);
            return holderId ? { kind, holderId } : null;
        }
        case 'rank_demotion': { const toRankId = wholeOf(p.toRankId); return toRankId ? { kind, toRankId } : null; }
        case 'unit_transfer': { const toUnitId = wholeOf(p.toUnitId); return toUnitId ? { kind, toUnitId } : null; }
        case 'org_removal': case 'order_revoke': case 'election_void': return { kind };
        default: return null;
    }
}

export interface JudgmentPicks {
    /** An appeal's outcome; null for a first hearing (or not chosen yet). */
    outcome: AppealOutcome | null;
    finding: JudgmentFinding | null;
    /** The kinds picked, in the list's order. */
    chosen: readonly string[];
    params: RemedyParams;
    /** A Dispute found Proven: People Ops' sanctions unticked (each undone). */
    unticked: readonly string[];
}

/**
 * The input the preview and the entry take for these picks, from the case's basis: an appeal names its outcome (and, when
 * it replaces, the finding and the lines); a Dispute names the finding and, Proven, what it unticks; a first hearing names
 * the finding and, Proven, its lines. `complete` is false while a choice is missing or a picked line is incomplete: the
 * input then carries only the complete lines (for their words) and is never entered.
 */
export function judgmentInput(c: { id: string; basis: string; kind: JusticeCaseKind }, s: JudgmentPicks): { input: Record<string, unknown>; complete: boolean } {
    const input: Record<string, unknown> = { caseId: c.id };
    if (c.basis === 'appeal') {
        if (s.outcome === null) return { input, complete: false };
        input.appealOutcome = s.outcome;
        if (s.outcome === 'upheld') return { input, complete: true };
    }
    if (s.finding === null) return { input, complete: false };
    input.finding = s.finding;
    if (c.basis === 'subject') {
        if (s.finding === 'proven') input.unticked = [...s.unticked];
        return { input, complete: true };
    }
    if (s.finding !== 'proven') {
        input.sanctions = [];
        return { input, complete: true };
    }
    const remedies = s.chosen.map((k) => remedyOf(k, s.params, c.kind));
    input.sanctions = remedies.filter((r): r is Record<string, unknown> => r !== null);
    return { input, complete: remedies.every((r) => r !== null) };
}

// ── The judgment record's lines ──────────────────────────────────────────────────

/** A line's state on the record, in words, and its chip's hue. */
export function actionStateOf(a: Pick<GovJudgmentAction, 'state' | 'mode'>): { words: string; tone: ChipTone } {
    switch (a.state) {
        case 'done': return { words: 'Done', tone: 'ok' };
        case 'accepted': return { words: 'Accepted', tone: 'ok' };
        case 'refused': return { words: 'Refused', tone: 'risk' };
        case 'failed': return { words: 'Failed', tone: 'risk' };
        case 'withdrawn': return { words: 'Withdrawn', tone: 'neutral' };
        case 'undone': return { words: 'Undone', tone: 'neutral' };
        case 'owed': return { words: 'Owed', tone: 'warn' };
        case 'due': return { words: a.mode === 'owes' ? 'Owed' : 'Waiting to be carried out', tone: 'warn' };
        default: return { words: 'Planned', tone: 'neutral' };
    }
}

// ── Judgments: the list's filter ─────────────────────────────────────────────────

export const FINDING_QUICK_WORDS: Readonly<Record<JudgmentListFinding, string>> = Object.freeze({
    not_proven: 'Not proven', proven: 'Proven', proven_no_sanction: 'Proven, no sanction', lapsed: 'Lapsed',
});

export interface JudgmentsFilter { q: string; finding: JudgmentListFinding | 'all'; kind: JusticeCaseKind | null }
export const NO_JUDGMENTS_FILTER: JudgmentsFilter = Object.freeze({ q: '', finding: 'all', kind: null });
export const isJudgmentsFiltered = (f: JudgmentsFilter): boolean => f.q.trim() !== '' || f.finding !== 'all' || f.kind !== null;

/** `gov_judgments&limit=…&after=…&q=…&finding=…&kind=…`. */
export function judgmentsQuery(f: JudgmentsFilter, size: number, after: string | null): string {
    const p = new URLSearchParams();
    p.set('limit', String(size));
    if (after) p.set('after', after);
    const q = f.q.trim();
    if (q) p.set('q', q);
    if (f.finding !== 'all') p.set('finding', f.finding);
    if (f.kind) p.set('kind', f.kind);
    return `gov_judgments&${p.toString()}`;
}

/** The finding partition's exact counts (the search and kind applied), or null when the page did not carry them whole. */
export function landJudgmentCounts(raw: unknown): Record<JudgmentListFinding, number> | null {
    if (!isObj(raw) || !isObj(raw.govJudgmentsCounts)) return null;
    const c = raw.govJudgmentsCounts;
    const out = {} as Record<JudgmentListFinding, number>;
    for (const f of JUDGMENT_LIST_FINDINGS) {
        const n = c[f];
        if (!Number.isSafeInteger(n) || (n as number) < 0) return null;
        out[f] = n as number;
    }
    return out;
}

// ── Appeal (24t lower: the verb for whoever may, inside the window, hidden after) ─────────────────────────────

const DAY_MS = 86_400_000;

/**
 * Is Appeal offered on this record now? The read's `may.appeal` (the accused, the other side, whoever brought it; never
 * an appeal's own judgment, never twice; the writer decides again) AND the window still open by the clock, so the verb
 * goes when the window shuts while the page is open; never once an appeal is lodged or the judgment replaced.
 */
export function appealOpen(r: Pick<GovJudgmentRecord, 'may' | 'appeal'> & { judgment: Pick<GovJudgmentRecord['judgment'], 'appealDueAt'> }, nowMs: number): boolean {
    if (!r.may.appeal || r.appeal.lodged || r.appeal.replaced) return false;
    const due = r.judgment.appealDueAt ? Date.parse(r.judgment.appealDueAt) : NaN;
    return Number.isFinite(due) && due > nowMs;
}

/** "5 days left", "1 day left", "Closes today": the window as the verb's line says it. */
export function appealLeftWords(appealDueAt: string, nowMs: number): string {
    const left = Math.ceil((Date.parse(appealDueAt) - nowMs) / DAY_MS);
    return left <= 1 ? (left === 1 ? '1 day left' : 'Closes today') : `${left} days left`;
}

/** gov:appeal_judgment's answer: the appeal's case, or null (the writer's shape is the only one taken). */
export function landAppealResult(raw: unknown): { caseId: string; ref: string } | null {
    return isObj(raw) && typeof raw.caseId === 'string' && typeof raw.ref === 'string' ? { caseId: raw.caseId, ref: raw.ref } : null;
}
