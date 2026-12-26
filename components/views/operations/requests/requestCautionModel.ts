import type { RequestAssessment, RequestRiskVerdict } from '../../../../types';
import type { IntelAdvisorySeverity, IntelReviewState } from '../../../../lib/intelVocab';
import { CONFIDENCE_WORDS, STANDING_WORDS } from '../../../shared/ui/surface/intelMeasure';
import { SEVERITY_WORD } from '../../intel/intelScreensModel';

/**
 * The words and hues of the request rail's verdict, from the server's verdict and the peek read alone. Nothing here
 * weighs anything: the word is the server's, the evidence is what the reader clears.
 */

export type VerdictWord = Exclude<RequestAssessment, 'not_checked'>;
type Confidence = Extract<RequestRiskVerdict, { state: 'checked' }>['confidence'];
/** How sure a verdict's file is (null: withheld from this reader). */
export type VerdictConfidence = Confidence;

/** The head's second half, per word (12d draws WATCH: "PROCEED WITH CARE"). */
const HEAD: Readonly<Record<VerdictWord, string>> = Object.freeze({
    hostile: 'High risk',
    caution: 'Take precautions',
    watch: 'Proceed with care',
    unknown: 'Not enough on file',
    clear: 'Nothing against them',
    trusted: 'A trusted client',
});

export const verdictHead = (word: VerdictWord): string => `Risk verdict · ${HEAD[word]}`;

/**
 * Is this viewer the request's requester? The client's mirror of the server's `isRequester` (lib/db/requestCaution.ts),
 * which withholds the verdict from them: their own request by id, or the request's handle is their own. The handle is
 * read as `readRequestClient` reads it: the member's, else the one the walk-in gave (a deleted member's is blank).
 */
export function viewerIsRequester(
    viewer: { id?: number | null; rsiHandle?: string | null } | null | undefined,
    request: { clientId?: number | null; client?: { rsiHandle?: string | null } | null; unregisteredClientRsiHandle?: string | null },
): boolean {
    if (!viewer) return false;
    if (typeof viewer.id === 'number' && typeof request.clientId === 'number' && viewer.id === request.clientId) return true;
    const own = (viewer.rsiHandle ?? '').trim().toLowerCase();
    if (own === '') return false;
    const handle = ((request.client?.rsiHandle ?? '').trim() || (request.unregisteredClientRsiHandle ?? '').trim()).toLowerCase();
    return handle === own;
}

const NUMBER = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const counted = (n: number): string => (n >= 0 && n < NUMBER.length ? NUMBER[n] : n.toLocaleString('en-GB'));

/** How sure the file is, in a sentence (null: withheld from this reader, so nothing is said). */
const SURE: Readonly<Record<NonNullable<Confidence>, (n: number) => string>> = Object.freeze({
    unconfirmed: (n: number) => (n === 1 ? 'It is not confirmed.' : n === 2 ? 'Neither is confirmed.' : 'None of it is confirmed.'),
    single_source: () => 'One source so far.',
    corroborated: () => 'More than one source agrees.',
    confirmed: () => 'It is confirmed.',
});

/** The summary line: what is on file for this reader and how sure it is ("Two records on this handle. Neither is confirmed."). */
export function verdictSummary(records: number, confidence: Confidence): string {
    const head = records === 0 ? 'No records on this handle.' : `${counted(records)} ${records === 1 ? 'record' : 'records'} on this handle.`;
    return confidence && records > 0 ? `${head} ${SURE[confidence](records)}` : head;
}

/** An evidence row's review state after its age (12d: "8 days ago, accepted" / "3 days ago, awaiting an officer"). */
const EVIDENCE_STATE: Readonly<Record<IntelReviewState, string>> = Object.freeze({
    accepted: 'accepted', unverified: 'unverified, awaiting an officer', rejected: 'rejected', withdrawn: 'withdrawn by its filer',
});

/** The tail of an evidence row: the kind, who it is from (when the reader's dossier names them), the age and the state. */
export function evidenceTail(r: { by?: string | null; at: string; state?: IntelReviewState | null }, kindWord: string, now: number): string {
    const parts = [kindWord, r.by && r.by.trim() !== '' ? r.by.trim() : null, `${evidenceAge(r.at, now)} ago`, r.state ? EVIDENCE_STATE[r.state] : null];
    return parts.filter((p): p is string => !!p).join(' · ');
}

/** A short age: minutes, hours within the day, else days (12d: "1D", "2H"; the foot is in capitals). */
export function evidenceAge(iso: string, now: number): string {
    const ms = Math.max(0, now - Date.parse(iso));
    if (!Number.isFinite(ms)) return '';
    const m = Math.floor(ms / 60_000);
    if (m < 60) return `${Math.max(m, 1)}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h`;
    return `${Math.floor(h / 24)}d`;
}

/**
 * "WATCH · SINGLE SOURCE · LAST CONTACT 1D": the word, how sure (left out when withheld), and the last contact once the
 * peek has said it (`undefined`: not read yet, so not said; null: nothing on file says when).
 */
export function verdictFoot(word: VerdictWord, confidence: Confidence, lastAt: string | null | undefined, now: number): string {
    const parts = [STANDING_WORDS[word], confidence ? CONFIDENCE_WORDS[confidence] : null];
    if (typeof lastAt === 'string') parts.push(`Last contact ${evidenceAge(lastAt, now)}`);
    return parts.filter((p): p is string => !!p).join(' · ');
}

/**
 * The advisory as the caution leads with it: what to do in its own words, then its severity, in Intelligence's caution hue (an
 * advisory is Intelligence's caution, never a scare in risk's rose).
 */
export function advisoryLead(a: { severity: IntelAdvisorySeverity; instruction: string | null }): { instruction: string; signed: string } {
    return { instruction: a.instruction ?? 'An advisory stands on this subject.', signed: `Advisory · ${SEVERITY_WORD[a.severity]}` };
}
export const ADVISORY_LEAD_TONE: Readonly<{ box: string; word: string }> = Object.freeze({ box: 'border-caution/35 bg-caution/5', word: 'text-caution' });

/**
 * Where a reason goes, in words. It names no handle: the reason box sits outside the classified panel, so a report's picture
 * keeps it, and a handle there would carry the subject out of Intelligence's block.
 */
export const REASON_FILES_ON = 'Your reason files on the client\'s file, with your name.';
/** No advisory this reader may read (said as theirs, never as the file's whole truth). */
export const NO_ADVISORY_LINE = 'No open advisory you can read.';

export interface VerdictTint { tinted: boolean; panel: string; line: string; box: string; text: string; icon: string }

const TINTED: Readonly<Partial<Record<VerdictWord, VerdictTint>>> = Object.freeze({
    hostile: { tinted: true, panel: 'border-risk/35 bg-risk/5', line: 'border-risk/20', box: 'border-risk/35 bg-risk/10', text: 'text-risk', icon: 'fa-triangle-exclamation' },
    caution: { tinted: true, panel: 'border-caution/35 bg-caution/5', line: 'border-caution/20', box: 'border-caution/35 bg-caution/10', text: 'text-caution', icon: 'fa-circle-exclamation' },
    watch: { tinted: true, panel: 'border-warn/35 bg-warn/5', line: 'border-warn/20', box: 'border-warn/35 bg-warn/10', text: 'text-warn', icon: 'fa-circle-exclamation' },
});
const QUIET_ICON: Readonly<Record<'unknown' | 'clear' | 'trusted', string>> = { unknown: 'fa-circle-question', clear: 'fa-circle-check', trusted: 'fa-circle-check' };

/** The panel's hue: the word's own from WATCH up (the StandingMark's hues), the quiet panel below it. */
export function verdictTint(word: VerdictWord): VerdictTint {
    const t = TINTED[word];
    if (t) return t;
    const quiet = word as 'unknown' | 'clear' | 'trusted';
    return { tinted: false, panel: 'border-line bg-ground', line: 'border-line-2', box: 'border-line bg-well', text: quiet === 'unknown' ? 'text-dim' : quiet === 'clear' ? 'text-info' : 'text-ok', icon: QUIET_ICON[quiet] };
}
