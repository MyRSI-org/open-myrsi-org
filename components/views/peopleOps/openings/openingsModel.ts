import { pickListMeta } from '../../../../lib/listMeta';
import { SPONSORSHIP_MODES, type SponsorshipMode } from '../../../../lib/peopleOps';
import { NEEDS_REVIEW_WORDS } from '../../../../lib/certCurrency';
import type { AcademyRemedy } from '../../../../lib/academyReads';
import type { PositionBar, PositionRequirement, RequirementGap } from '../../../../lib/structure/requirements';
import type { JobPosting, ListMeta } from '../../../../types';

/**
 * Openings and what an applicant reads. Pure: the page draws what these return.
 *
 * A requirement is drawn by its name with its state: met, short (with its remedy, said before the click), or "Not
 * checked" for the vacancy's own free-text lines. "You meet 3 of 4" is the server's count, the same check the stored
 * score uses. A shortfall never refuses: Send it anyway is never disabled.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);
const DAY_MS = 86_400_000;

/**
 * Each vacancy's id, status and stamp, so a vacancy added, removed or saved reads the page again and an `hr` read that
 * answered the same vacancies reads nothing.
 */
export const openingsReadKey = (jobs: readonly Pick<JobPosting, 'id' | 'status' | 'updatedAt'>[]): string =>
    jobs.map((j) => `${j.id}:${j.status}:${j.updatedAt ?? ''}`).join('|');

/** What the apply form needs of the org's settings (people_openings' `peopleOpeningsPolicy`). */
export interface ApplyPolicyView { general: boolean; named: boolean; sponsorship: SponsorshipMode }

/** A Client's opening: the role and how to take it up, never its bar, seats or internal brief. */
export interface ClientOpeningView {
    id: string;
    title: string;
    department: string;
    description: string;
    closesAt: string | null;
    commitment: string | null;
    readerLabel: string | null;
}

/**
 * `peopleOpeningsRemedies`, per certificate gap the published course that awards it and its next open intake, by
 * certificate id. Sent only while the Academy is on and the member holds academy:view (else null: the v15 words stand);
 * its own band, so `unavailable` costs the openings nothing and says so on the gap.
 */
export type RemediesView = { state: 'ok'; byCert: ReadonlyMap<number, AcademyRemedy> } | { state: 'unavailable' } | null;

/**
 * `peopleOpeningsAdvertise`, sent only to a member who may set advertising while the org has positions advertised nowhere
 * and nobody has kept the set-up row: how many. Absent: no prompt.
 */
export interface AdvertisePromptView { unadvertised: number }

export type OpeningsRead =
    | { audience: 'member'; rows: JobPosting[]; meta: ListMeta | null; policy: ApplyPolicyView | null; remedies?: RemediesView; advertise?: AdvertisePromptView | null }
    | { audience: 'client'; rows: ClientOpeningView[]; meta: ListMeta | null; policy: ApplyPolicyView | null }
    | { audience: 'none'; rows: []; meta: null; policy: null };

function landPolicy(v: unknown): ApplyPolicyView | null {
    if (!isObj(v)) return null;
    const s = SPONSORSHIP_MODES.find((m) => m === v.sponsorship);
    return { general: v.general === true, named: v.named !== false, sponsorship: s ?? 'not_required' };
}

function landRequirement(v: unknown): PositionRequirement | null {
    if (!isObj(v)) return null;
    if (v.kind === 'certification' && int(v.certificationId) !== null) return { kind: 'certification', certificationId: v.certificationId as number };
    if (v.kind === 'specialisation' && int(v.specialisationId) !== null) return { kind: 'specialisation', specialisationId: v.specialisationId as number };
    if (v.kind === 'tenure_days' && int(v.days) !== null) return { kind: 'tenure_days', days: v.days as number };
    return null;
}

function landGap(v: unknown): RequirementGap | null {
    if (!isObj(v)) return null;
    if (v.kind === 'unit' && int(v.unitId) !== null) return { kind: 'unit', unitId: v.unitId as number };
    if (v.kind === 'rank' && int(v.minRankId) !== null) return { kind: 'rank', minRankId: v.minRankId as number, rankId: int(v.rankId) };
    if (v.kind === 'tenure_days' && int(v.days) !== null) return { kind: 'tenure_days', days: v.days as number, served: int(v.served) };
    const r = landRequirement(v);
    if (!r || r.kind === 'tenure_days') return null;
    // A certification held but past its refresh interval keeps its `stale` mark ("Needs review").
    return r.kind === 'certification' && v.stale === true ? { ...r, stale: true } : r;
}

/** One member-audience opening, rebuilt field by field (never a spread): a field the server did not mean is never drawn. */
function landMemberOpening(v: unknown): JobPosting | null {
    if (!isObj(v) || typeof v.id !== 'string' || typeof v.title !== 'string') return null;
    const inherited = isObj(v.inheritedRequirements) ? v.inheritedRequirements : null;
    let bar: JobPosting['inheritedRequirements'];
    if (inherited?.state === 'unavailable') bar = { state: 'unavailable' };
    else if (inherited?.state === 'ok' && isObj(inherited.data)) {
        const d = inherited.data;
        const data: PositionBar = {
            unitId: int(d.unitId),
            minRankId: int(d.minRankId),
            requirements: Array.isArray(d.requirements) ? d.requirements.map(landRequirement).filter((r): r is PositionRequirement => r !== null) : [],
        };
        bar = { state: 'ok', data };
    }
    const m = isObj(v.viewerMatch) ? v.viewerMatch : null;
    const met = m ? int(m.met) : null;
    const of = m ? int(m.of) : null;
    const position = isObj(v.position) && int(v.position.id) !== null ? { id: v.position.id as number, name: str(v.position.name) ?? '' } : undefined;
    return {
        id: v.id,
        title: v.title,
        department: str(v.department) ?? '',
        description: str(v.description) ?? '',
        requirements: Array.isArray(v.requirements) ? v.requirements.filter((r): r is string => typeof r === 'string' && r.trim() !== '') : [],
        status: v.status as JobPosting['status'],
        createdAt: str(v.createdAt) ?? '',
        mode: v.mode === 'nomination' ? 'nomination' : 'open',
        seats: int(v.seats),
        closesAt: str(v.closesAt),
        commitment: str(v.commitment),
        readerLabel: str(v.readerLabel),
        ...(int(v.positionId) !== null ? { positionId: v.positionId as number } : {}),
        ...(position ? { position: position as JobPosting['position'] } : {}),
        ...(bar ? { inheritedRequirements: bar } : {}),
        ...(met !== null && of !== null && of > 0 && m && Array.isArray(m.gaps)
            ? { viewerMatch: { met, of, gaps: m.gaps.map(landGap).filter((g): g is RequirementGap => g !== null) } }
            : {}),
    };
}

function landRemedy(certId: number, v: unknown): AcademyRemedy | null {
    if (!isObj(v) || v.certificationId !== certId || typeof v.courseId !== 'string' || v.courseId === '' || typeof v.courseTitle !== 'string') return null;
    let nextIntake: AcademyRemedy['nextIntake'] = null;
    if (v.nextIntake !== null) {
        const n = isObj(v.nextIntake) ? v.nextIntake : null;
        if (!n || typeof n.sessionId !== 'string') return null;
        nextIntake = {
            sessionId: n.sessionId, title: str(n.title) ?? '', startsAt: str(n.startsAt), endsAt: str(n.endsAt),
            location: str(n.location), seatsLeft: int(n.seatsLeft),
        };
    }
    return { certificationId: certId, courseId: v.courseId, courseTitle: v.courseTitle, nextIntake };
}

/** The remedies band as sent: absent is null; a band not in its shape is that band unavailable, never "none". */
function landRemedies(v: unknown): RemediesView {
    if (v === undefined) return null;
    if (!isObj(v) || v.state !== 'ok' || !isObj(v.data)) return { state: 'unavailable' };
    const byCert = new Map<number, AcademyRemedy>();
    for (const [key, raw] of Object.entries(v.data)) {
        const id = Number(key);
        if (!Number.isInteger(id) || id <= 0) return { state: 'unavailable' };
        const r = landRemedy(id, raw);
        if (!r) return { state: 'unavailable' };
        byCert.set(id, r);
    }
    return { state: 'ok', byCert };
}

function landClientOpening(v: unknown): ClientOpeningView | null {
    if (!isObj(v) || typeof v.id !== 'string' || typeof v.title !== 'string') return null;
    return {
        id: v.id, title: v.title, department: str(v.department) ?? '', description: str(v.description) ?? '',
        closesAt: str(v.closesAt), commitment: str(v.commitment), readerLabel: str(v.readerLabel),
    };
}

/** people_openings, landed by the audience the server named (never one the client assumes). */
export function landOpenings(data: unknown): OpeningsRead {
    const d = isObj(data) ? data : {};
    const raw = Array.isArray(d.peopleOpenings) ? d.peopleOpenings : [];
    const meta = pickListMeta(d.peopleOpeningsMeta);
    const policy = landPolicy(d.peopleOpeningsPolicy);
    if (d.peopleOpeningsAudience === 'member') {
        const ad = isObj(d.peopleOpeningsAdvertise) && typeof d.peopleOpeningsAdvertise.unadvertised === 'number'
            && Number.isInteger(d.peopleOpeningsAdvertise.unadvertised) && d.peopleOpeningsAdvertise.unadvertised > 0
            ? { unadvertised: d.peopleOpeningsAdvertise.unadvertised } : null;
        return { audience: 'member', rows: raw.map(landMemberOpening).filter((r): r is JobPosting => r !== null), meta, policy, remedies: landRemedies(d.peopleOpeningsRemedies), advertise: ad };
    }
    if (d.peopleOpeningsAudience === 'client') {
        return { audience: 'client', rows: raw.map(landClientOpening).filter((r): r is ClientOpeningView => r !== null), meta, policy };
    }
    return { audience: 'none', rows: [], meta: null, policy: null };
}

// ── The requirement lines ──────────────────────────────────────────────────────

export interface Names {
    units: ReadonlyMap<number, string>;
    ranks: ReadonlyMap<number, string>;
    certifications: ReadonlyMap<number, string>;
    specialisations: ReadonlyMap<number, string>;
}

export type LineKind = 'unit' | 'rank' | 'certification' | 'specialisation' | 'tenure_days' | 'free';
export interface RequirementLine {
    key: string;
    kind: LineKind;
    label: string;
    /** met / short are the server's check; `unchecked` is a free-text line (or a bar nobody measured). */
    state: 'met' | 'short' | 'unchecked';
    /** How to close a shortfall, in words; null when met or not checked. */
    remedy: string | null;
    /** A certificate a published course awards: the course the card books ("Book the course"). */
    course?: { courseId: string; courseTitle: string };
}

/** "Sat 19 Oct": an intake's day, in the card's own clock (UTC, as its closing day). */
export const intakeDayWords = (iso: string): string =>
    new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** What a certificate gap's remedy says when the remedies band could not be read. */
export const REMEDY_UNAVAILABLE_WORDS = "Couldn't read which course awards it.";

export const dateWords = (ms: number | string): string =>
    new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "2 seats · closes 30 Sep" as its parts: the seats only when set, the closing day only when there is one. */
export function seatsAndCloses(o: Pick<JobPosting, 'seats' | 'closesAt'>): string[] {
    const parts: string[] = [];
    if (typeof o.seats === 'number' && o.seats > 0) parts.push(`${o.seats} ${o.seats === 1 ? 'seat' : 'seats'}`);
    if (o.closesAt) parts.push(`closes ${new Date(o.closesAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`);
    return parts;
}

/** A service time in words: "1 year's service", "12 months' service", "45 days' service". */
export function serviceWords(days: number): string {
    if (days >= 365 && days % 365 === 0) { const y = days / 365; return `${y} ${y === 1 ? "year's" : "years'"} service`; }
    if (days >= 30 && days % 30 === 0) { const m = days / 30; return `${m} ${m === 1 ? "month's" : "months'"} service`; }
    return `${days} ${days === 1 ? "day's" : "days'"} service`;
}

/**
 * A certificate gap's remedy: a stale holding needs review; else, with the remedies band read, the course that awards it
 * and its next intake ("Medic I · next intake Sat 19 Oct", the card's Book the course), or that no course awards it; the
 * band unread says so; no band (the Academy off, or no academy:view) keeps the v15 words.
 */
function certificationRemedy(gap: Extract<RequirementGap, { kind: 'certification' }>, remedies: RemediesView): Pick<RequirementLine, 'remedy' | 'course'> {
    if (gap.stale === true) return { remedy: `${NEEDS_REVIEW_WORDS}: an awarder can confirm you still hold it.` };
    if (remedies === null) return { remedy: 'Earned through the Academy.' };
    if (remedies.state === 'unavailable') return { remedy: REMEDY_UNAVAILABLE_WORDS };
    const r = remedies.byCert.get(gap.certificationId);
    if (!r) return { remedy: 'No course awards it yet.' };
    const when = r.nextIntake?.startsAt ? `next intake ${intakeDayWords(r.nextIntake.startsAt)}` : r.nextIntake ? 'an intake is open' : 'no intake open yet';
    return { remedy: `${r.courseTitle} · ${when}`, course: { courseId: r.courseId, courseTitle: r.courseTitle } };
}

function remedyOf(gap: RequirementGap, names: Names, now: number): string {
    switch (gap.kind) {
        case 'unit': return `It sits in ${names.units.get(gap.unitId) ?? 'another unit'}. Ask for a transfer.`;
        case 'rank': return 'Comes with promotion.';
        case 'certification': return certificationRemedy(gap, null).remedy ?? '';
        case 'specialisation': return 'People Ops records it on your record.';
        case 'tenure_days':
            return gap.served === null ? 'Your service start is not recorded. Ask People Ops.' : `You reach it on ${dateWords(now + Math.max(gap.days - gap.served, 0) * DAY_MS)}.`;
        default: return '';
    }
}

/**
 * Each part of the bar the opening inherits, by name, met or short (with its remedy), then the vacancy's own lines as
 * "Not checked". `checked` is the server's "You meet N of M", or null when nothing was measured; `unreadable` when the
 * bar could not be read (the card says so, never an empty bar).
 */
export function requirementLines(o: JobPosting, names: Names, now: number, remedies: RemediesView = null): { lines: RequirementLine[]; checked: { met: number; of: number } | null; unreadable: boolean } {
    const lines: RequirementLine[] = [];
    const bar = o.inheritedRequirements?.state === 'ok' ? o.inheritedRequirements.data : null;
    const match = o.viewerMatch ?? null;
    const gapFor = (pred: (g: RequirementGap) => boolean) => (match ? match.gaps.find(pred) ?? null : null);
    const stateOf = (gap: RequirementGap | null): RequirementLine['state'] => (!match ? 'unchecked' : gap ? 'short' : 'met');
    if (bar) {
        if (bar.unitId !== null) {
            const gap = gapFor((g) => g.kind === 'unit');
            lines.push({ key: `unit-${bar.unitId}`, kind: 'unit', label: names.units.get(bar.unitId) ?? 'A unit', state: stateOf(gap), remedy: gap ? remedyOf(gap, names, now) : null });
        }
        if (bar.minRankId !== null) {
            const gap = gapFor((g) => g.kind === 'rank');
            const rank = names.ranks.get(bar.minRankId);
            lines.push({ key: `rank-${bar.minRankId}`, kind: 'rank', label: rank ? `${rank} or above` : 'A minimum rank', state: stateOf(gap), remedy: gap ? remedyOf(gap, names, now) : null });
        }
        for (const r of bar.requirements) {
            if (r.kind === 'certification') {
                const gap = gapFor((g) => g.kind === 'certification' && g.certificationId === r.certificationId);
                const fix = gap?.kind === 'certification' ? certificationRemedy(gap, remedies) : null;
                lines.push({
                    key: `cert-${r.certificationId}`, kind: 'certification', label: names.certifications.get(r.certificationId) ?? 'A certification',
                    state: stateOf(gap), remedy: fix?.remedy ?? null, ...(fix?.course ? { course: fix.course } : {}),
                });
            } else if (r.kind === 'specialisation') {
                const gap = gapFor((g) => g.kind === 'specialisation' && g.specialisationId === r.specialisationId);
                lines.push({ key: `spec-${r.specialisationId}`, kind: 'specialisation', label: names.specialisations.get(r.specialisationId) ?? 'A specialisation', state: stateOf(gap), remedy: gap ? remedyOf(gap, names, now) : null });
            } else {
                const gap = gapFor((g) => g.kind === 'tenure_days' && g.days === r.days);
                lines.push({ key: `tenure-${r.days}`, kind: 'tenure_days', label: serviceWords(r.days), state: stateOf(gap), remedy: gap ? remedyOf(gap, names, now) : null });
            }
        }
    }
    o.requirements.forEach((text, i) => lines.push({ key: `free-${i}`, kind: 'free', label: text, state: 'unchecked', remedy: null }));
    return { lines, checked: match ? { met: match.met, of: match.of } : null, unreadable: o.inheritedRequirements?.state === 'unavailable' };
}

/** "You meet 3 of 4" / "You meet all 3 requirements". */
export function meetWords(c: { met: number; of: number }): string {
    return c.met === c.of ? `You meet all ${c.of} ${c.of === 1 ? 'requirement' : 'requirements'}` : `You meet ${c.met} of ${c.of}`;
}

// ── The viewer's own state on a card ───────────────────────────────────────────

/** The viewer's own requests (people_my_requests), only what an Openings card reads. */
export interface MyApplicationsView {
    rows: Array<{ id: string; vacancyId: string | null; stageId: string | null; outcome: string | null; reapplyAfter: string | null; open: boolean }>;
    stages: ReadonlyMap<string, string>;
}

export function landMyApplications(data: unknown): MyApplicationsView {
    const d = isObj(data) && isObj(data.peopleMyRequests) ? data.peopleMyRequests : {};
    const rows: MyApplicationsView['rows'] = [];
    const take = (list: unknown, open: boolean) => {
        if (!Array.isArray(list)) return;
        for (const r of list) {
            if (!isObj(r) || r.kind !== 'application' || typeof r.id !== 'string') continue;
            rows.push({ id: r.id, vacancyId: str(r.vacancyId), stageId: str(r.stageId), outcome: str(r.outcome), reapplyAfter: str(r.reapplyAfter), open });
        }
    };
    take(d.open, true);
    take(d.closed, false);
    const stages = new Map<string, string>();
    if (Array.isArray(d.stages)) for (const s of d.stages) if (isObj(s) && typeof s.id === 'string' && typeof s.name === 'string') stages.set(s.id, s.name);
    return { rows, stages };
}

export type CardState =
    | { kind: 'nomination' }
    | { kind: 'applied'; caseId: string; stage: string }
    | { kind: 'cooldown'; until: string }
    | { kind: 'general' }
    | { kind: 'open' };

/**
 * What the card offers the viewer in Apply's place: a nomination takes none; an open application of theirs on this
 * opening shows its stage (the org's own name, or On hold); a decline on it still in its cooldown shows the date (an
 * internal move waits per opening); an org taking general applications only (`named` false) takes none to an opening,
 * as hr:apply refuses one; otherwise Apply. Unread own requests leave Apply: the server refuses in words.
 */
export function cardStateOf(o: Pick<JobPosting, 'id' | 'mode'>, mine: MyApplicationsView | null, now: number, policy: ApplyPolicyView | null = null): CardState {
    if (o.mode === 'nomination') return { kind: 'nomination' };
    const own = mine?.rows.filter((r) => r.vacancyId === o.id) ?? [];
    const open = own.find((r) => r.open);
    if (open) return { kind: 'applied', caseId: open.id, stage: open.outcome === 'on_hold' ? 'On hold' : (open.stageId && mine?.stages.get(open.stageId)) || 'Applied' };
    const waits = own.map((r) => (r.outcome === 'declined' && r.reapplyAfter && Date.parse(r.reapplyAfter) > now ? r.reapplyAfter : null))
        .filter((d): d is string => d !== null).sort();
    if (waits.length > 0) return { kind: 'cooldown', until: waits[waits.length - 1] };
    if (policy?.named === false) return { kind: 'general' };
    return { kind: 'open' };
}

/** The page's search: the title, the department, the brief (lowercase contains). */
export function matchesSearch(o: Pick<JobPosting, 'title' | 'department' | 'description'>, q: string): boolean {
    const n = q.trim().toLowerCase();
    if (!n) return true;
    return [o.title, o.department, o.description].some((s) => s.toLowerCase().includes(n));
}
