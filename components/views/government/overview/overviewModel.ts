import type {
    GovBlock, GovDecided, GovElectionAttention, GovList, GovOverview, GovOwedVote, GovPerson, GovStalledBill, GovStructure, GovStructureHolder,
    GovStructureOffice, GovTermEnding, GovVacancy,
} from '../../../../lib/governmentReads';
import type { GovJusticeDeskRow, GovJusticeOwed } from '../../../../lib/justiceReads';
import { judgmentOrderedWords, justiceOwedWords } from '../../../../lib/justice';
import { ElectionStatus, type ElectionFlagReason } from '../../../../types';
import { emptyChairDays, emptyChairTone, emptyDays } from '../../../shared/ui/surface/governmentMeasure';
import { flagWords, spanWords } from '../electionView';
import { billTarget, caseTarget, electionTarget, judgmentTarget, officeTarget, type GovTarget } from '../shell/govTargets';
import { isGovBlock } from '../shell/useGovRead';

/**
 * The Overview's rules. Pure: no React, so the page and its tests read one rule each.
 *
 * The attention list leads with what is broken (vacant seats by how long each chair has stood empty, flags, terms ending,
 * counts waiting on a signature, stalled bills), and it is the list of whoever can act: a row is listed only for a viewer
 * who holds that row's act, so a citizen's Overview leads with the structure, where every empty chair still shows with its
 * days. Fill a seat is gov:manage, or gov:admin too for a seat that carries power (the apex ceiling, the server's `apex`),
 * and never where the delegation rule refuses this viewer (the server's `mayHandSeat`); call an election or a by-election
 * is an electoral officer or a live calling seat; certify is an electoral officer who does not stand in that count (the
 * server's `viewerStands`, the certify gate's own rule); concluding a stalled bill's vote is gov:manage. A fact the read
 * does not carry (the office behind a vacancy when the structure could not be read, a standing the read could not say)
 * gives no verb, never a guess.
 */

const DAY_MS = 86_400_000;

/** What this viewer may do, each from its own permission or live seat (never `user.role`). */
export interface OverviewCan {
    /** gov:manage: hand-seat or unseat an office that carries no power, and conclude a stalled bill's vote. */
    manage: boolean;
    /** gov:admin: hand-seat an office that carries power too (with gov:manage). */
    admin: boolean;
    /** gov:electoral_officer: certify a count it does not stand in. */
    officer: boolean;
    /** An electoral officer, or a live seat in an office that can call elections (mayCallElection). */
    call: boolean;
}

/**
 * May this viewer seat (or unseat) someone in this office by hand? gov:manage, gov:admin too for a seat with power, and
 * never where the server said the delegation rule refuses them (`mayHandSeat` false: the office gives a released
 * permission their role lacks). Not known (null or absent) leaves it to the permissions; the server decides again.
 */
export const canHandSeat = (can: Pick<OverviewCan, 'manage' | 'admin'>, office: { apex: boolean; mayHandSeat?: boolean | null }): boolean =>
    can.manage && (!office.apex || can.admin) && office.mayHandSeat !== false;

/** Does this viewer hold any act the attention list offers? (Only then is the list theirs to see.) */
export const holdsAnAct = (can: OverviewCan): boolean => can.manage || can.officer || can.call;

/** Within one tier, the oldest first; a date not known sorts after every known one. */
const LAST = Number.MAX_SAFE_INTEGER;

export type AttentionTone = 'risk' | 'warn' | 'ok' | 'mute';

export type AttentionVerb =
    | { kind: 'call'; label: string; electionKind: 'election' | 'by-election'; officeId: number }
    | { kind: 'appoint'; label: string; officeId: number }
    | { kind: 'open'; label: string; target: GovTarget };

export interface AttentionRow {
    key: string;
    icon: string;
    title: string;
    sub: string;
    state: { words: string; tone: AttentionTone };
    /** Null only for a court act whose judgment this viewer may not read (the act is still theirs; nothing to open). */
    target: GovTarget | null;
    verb: AttentionVerb | null;
    /** The viewer holds this row's act though the Overview offers no verb for it (a judgment's owed act, its record closed to them). */
    held?: true;
}

/** What each list of the attention read could not do: the blocks that failed, named for the "Couldn't check" line. */
export interface AttentionGaps {
    unread: string[];
    /** A list cut at its window: the newest are shown and the line says some may be missing. */
    cut: boolean;
}

/** The offices the structure read named, by id (null: the structure could not be read). */
export function officesById(structure: GovBlock<GovStructure> | undefined): Map<number, GovStructureOffice & { branchName: string | null }> | null {
    if (!structure || !isGovBlock(structure) || structure.state !== 'ok') return null;
    const out = new Map<number, GovStructureOffice & { branchName: string | null }>();
    for (const b of structure.data.branches) for (const o of b.offices) out.set(o.id, { ...o, branchName: b.name });
    for (const o of structure.data.unbranched) out.set(o.id, { ...o, branchName: null });
    return out;
}

const day = (iso: string | null | undefined, fmt: (iso: string) => string): string | null => (iso ? fmt(iso) : null);
const join = (...parts: Array<string | null | false | undefined>): string => parts.filter((p): p is string => typeof p === 'string' && p !== '').join(' · ');

function vacancyRows(list: GovList<GovVacancy>, offices: ReturnType<typeof officesById>, can: OverviewCan, nowMs: number, fmt: (iso: string) => string): Array<AttentionRow & { rank: number; age: number }> {
    return list.rows.map((v) => {
        const office = offices?.get(v.office.id) ?? null;
        const since = v.emptySince && v.emptySince.length > 0 ? v.emptySince[0] : null;
        const days = emptyDays(since, nowMs);
        const tone = emptyChairTone(days);
        const counted = emptyChairDays(days);
        const seats = office ? office.maxHolders : null;
        const title = seats !== null && seats > 1
            ? `${v.office.name} · ${v.vacant} of ${seats} seats vacant`
            : `${v.office.name} · vacant`;
        let verb: AttentionVerb | null = null;
        if (office) {
            const elected = office.fillMethod === 'Elected';
            if (elected && can.call) verb = { kind: 'call', label: 'Call a by-election', electionKind: 'by-election', officeId: office.id };
            else if (canHandSeat(can, office)) verb = { kind: 'appoint', label: 'Appoint', officeId: office.id };
        }
        return {
            key: `vacancy-${v.office.id}`,
            icon: 'fa-chair',
            title,
            sub: join(v.branchName, since ? `since ${fmt(since)}` : null),
            state: { words: counted === null ? 'Vacant' : counted === 'Today' ? 'Empty since today' : `${counted} empty`, tone },
            target: officeTarget(v.office.id),
            verb,
            rank: tone === 'risk' ? 0 : 2,
            // The chair empty longest leads its tier (the worst first); one whose date is not known comes after.
            age: since && Number.isFinite(Date.parse(since)) ? Date.parse(since) : LAST,
        };
    });
}

function termRows(list: GovList<GovTermEnding>, offices: ReturnType<typeof officesById>, can: OverviewCan, nowMs: number, fmt: (iso: string) => string): Array<AttentionRow & { rank: number; age: number }> {
    return list.rows.map((t) => {
        const office = offices?.get(t.office.id) ?? null;
        const left = Math.max(0, Math.ceil((Date.parse(t.termEndsAt) - nowMs) / DAY_MS));
        const verb: AttentionVerb | null = office && office.fillMethod === 'Elected' && can.call
            ? { kind: 'call', label: 'Schedule the next election', electionKind: 'election', officeId: office.id }
            : null;
        return {
            key: `term-${t.holderId}`,
            icon: 'fa-clock',
            title: `${t.office.name}: the term ends soon`,
            sub: join(t.person?.name ?? 'A former member', `ends ${fmt(t.termEndsAt)}`),
            state: { words: left === 0 ? 'Ends today' : left === 1 ? '1 day left' : `${left} days left`, tone: 'warn' },
            target: officeTarget(t.office.id),
            verb,
            rank: 3,
            age: Date.parse(t.termEndsAt),
        };
    });
}

function electionRows(data: { awaitingCertification: GovList<GovElectionAttention>; flagged: GovList<GovElectionAttention> }, can: OverviewCan, fmt: (iso: string) => string): Array<AttentionRow & { rank: number; age: number }> {
    const out: Array<AttentionRow & { rank: number; age: number }> = [];
    for (const e of data.flagged.rows) {
        const words = flagWords(e.flagReason as ElectionFlagReason, { status: e.status as ElectionStatus, nominationsClosedAt: undefined });
        out.push({
            key: `flag-${e.id}`,
            icon: 'fa-triangle-exclamation',
            title: `${e.title}: stopped`,
            sub: join(e.office?.name, words.reason),
            state: { words: 'Needs an officer', tone: 'risk' },
            target: electionTarget(e.id),
            verb: can.officer ? { kind: 'open', label: 'Open the election', target: electionTarget(e.id) } : null,
            rank: 1,
            age: e.id,
        });
    }
    for (const e of data.awaitingCertification.rows) {
        // Certify only to an officer the read says does not stand in it; unknown standing gives no verb.
        const mayCertify = can.officer && e.viewerStands === false;
        out.push({
            key: `count-${e.id}`,
            icon: 'fa-file-signature',
            title: `${e.title}: awaiting certification`,
            sub: join(e.office?.name, day(e.countedAt, fmt) ? `counted ${day(e.countedAt, fmt)}` : null),
            state: { words: 'Ready', tone: 'ok' },
            target: electionTarget(e.id),
            verb: mayCertify ? { kind: 'open', label: 'Certify', target: electionTarget(e.id) } : null,
            rank: 4,
            age: e.countedAt ? Date.parse(e.countedAt) : e.id,
        });
    }
    return out;
}

/**
 * "3 of 7 seats have voted", the server's exact figure (the division's own rule); "Who has voted is unavailable" when it
 * could not be read (null, never a 0); nothing from a server that sends none (undefined).
 */
export function seatsVotedWords(b: Pick<GovStalledBill, 'seatsVoted'>): string | null {
    if (b.seatsVoted === undefined) return null;
    if (b.seatsVoted === null) return 'Who has voted is unavailable';
    const { voted, seats } = b.seatsVoted;
    return `${voted.toLocaleString('en-GB')} of ${seats.toLocaleString('en-GB')} ${seats === 1 ? 'seat has' : 'seats have'} voted`;
}

function stalledRows(list: GovList<GovStalledBill>, can: OverviewCan, nowMs: number): Array<AttentionRow & { rank: number; age: number }> {
    return list.rows.map((b) => {
        const open = Math.max(0, Math.floor((nowMs - Date.parse(b.votingStart)) / DAY_MS));
        const voted = seatsVotedWords(b);
        const days = open === 1 ? '1 day' : `${open} days`;
        return {
            key: `bill-${b.id}`,
            icon: 'fa-scroll',
            title: `${b.title}: stalled in voting`,
            sub: voted ? `${voted} · open ${days}` : `The vote has been open ${days}`,
            state: { words: 'Stalled', tone: 'mute' },
            target: billTarget(b.id, 'Voting'),
            verb: can.manage ? { kind: 'open', label: 'Open the bill', target: billTarget(b.id, 'Voting') } : null,
            rank: 5,
            age: Date.parse(b.votingStart),
        };
    });
}

/**
 * The court's rows, each only for the act's holder: a judgment due or a panel draft to sign (the read lists only the
 * viewer's own bench work, so the bench seat is the act), and a judgment's owed unseat or revoke (gov:admin) or void (an
 * electoral officer; the read already leaves out a count they stand in). Each opens its case or its judgment; a judgment the
 * viewer may not read is named "a judgment" and opens nothing, the act still theirs.
 */
function courtRows(owed: readonly GovJusticeOwed[], desk: readonly GovJusticeDeskRow[], can: OverviewCan, fmt: (iso: string) => string): Array<AttentionRow & { rank: number; age: number }> {
    const out: Array<AttentionRow & { rank: number; age: number }> = [];
    for (const d of owed) {
        if (d.kind !== 'judgment' && d.kind !== 'sign') continue;
        const target = caseTarget(d.caseId);
        out.push({
            key: `court-${d.kind}-${d.caseId}`,
            icon: 'fa-gavel',
            title: justiceOwedWords(d.kind, d.ref),
            sub: 'You sit on its bench',
            state: { words: d.kind === 'sign' ? 'Sign or dissent' : 'Judgment due', tone: 'warn' },
            target,
            verb: { kind: 'open', label: 'Open the case', target },
            rank: 1,
            age: d.dueAt && Number.isFinite(Date.parse(d.dueAt)) ? Date.parse(d.dueAt) : LAST,
        });
    }
    for (const r of desk) {
        const holds = r.kind === 'election_void' ? can.officer : can.admin;
        if (!holds) continue;
        const target = r.judgment ? judgmentTarget(r.judgment.id) : null;
        out.push({
            key: `court-${r.kind}-${r.sanctionId}`,
            icon: r.kind === 'seat_removal' ? 'fa-user-slash' : r.kind === 'order_revoke' ? 'fa-scroll' : 'fa-box-archive',
            title: judgmentOrderedWords(r.kind, r.judgment?.ref ?? null),
            sub: `owed since ${fmt(r.since)}`,
            state: { words: 'Owed', tone: 'warn' },
            target,
            verb: target ? { kind: 'open', label: 'Open the judgment', target } : null,
            held: true,
            rank: 2,
            age: Number.isFinite(Date.parse(r.since)) ? Date.parse(r.since) : LAST,
        });
    }
    return out;
}

/**
 * Every row that needs the government's attention, worst first: a chair empty 13 days or more, a stopped election or
 * the court's work, a younger vacancy, a term ending (soonest first), a count waiting on a signature, a stalled bill. With
 * the gaps: the blocks that could not be read (said in words, never as "nothing needs attention") and whether a list was
 * cut.
 */
export function attentionOf(o: GovOverview, can: OverviewCan, nowMs: number, fmt: (iso: string) => string): { rows: AttentionRow[]; gaps: AttentionGaps } {
    const court = o.justice?.state === 'ok' ? courtRows(o.justice.data.judgmentDue, o.justice.data.desk, can, fmt) : [];
    const strip = (rs: Array<AttentionRow & { rank: number; age: number }>) => rs.map(({ rank: _rank, age: _age, ...r }) => r);
    // A viewer who holds no Government act has no list but the court's work: what they sit on, and a judgment's unseat or
    // revoke for gov:admin. A failed court read is said to them too, never drawn as nothing owed.
    const courtUnread = o.justice?.state === 'unavailable' ? ["court's work"] : [];
    if (!holdsAnAct(can)) return { rows: strip(court.sort((a, b) => a.rank - b.rank || a.age - b.age)), gaps: { unread: courtUnread, cut: false } };
    const offices = officesById(o.structure);
    const rows: Array<AttentionRow & { rank: number; age: number }> = [...court];
    const unread: string[] = [];
    let cut = false;
    if (o.vacancies.state === 'ok') {
        rows.push(...vacancyRows(o.vacancies.data, offices, can, nowMs, fmt));
        cut ||= o.vacancies.data.meta.saturated;
    } else unread.push('vacant seats');
    if (o.termsEnding.state === 'ok') {
        rows.push(...termRows(o.termsEnding.data, offices, can, nowMs, fmt));
        cut ||= o.termsEnding.data.meta.saturated;
    } else unread.push('terms ending');
    // A vacancy or a term whose office the structure read could not name gives no verb: said, never dropped quietly.
    const unnamed = offices === null
        && ((o.vacancies.state === 'ok' && o.vacancies.data.rows.length > 0) || (o.termsEnding.state === 'ok' && o.termsEnding.data.rows.length > 0));
    if (unnamed) unread.push('offices');
    if (o.elections.state === 'ok') {
        rows.push(...electionRows(o.elections.data, can, fmt));
        cut ||= o.elections.data.awaitingCertification.meta.saturated || o.elections.data.flagged.meta.saturated;
    } else unread.push('elections');
    if (o.stalledBills.state === 'ok') {
        rows.push(...stalledRows(o.stalledBills.data, can, nowMs));
        cut ||= o.stalledBills.data.meta.saturated;
    } else unread.push('stalled bills');
    unread.push(...courtUnread);
    rows.sort((a, b) => a.rank - b.rank || a.age - b.age);
    // Only the rows this viewer can act on (plan 1d): each row's verb is the act it is listed for.
    const theirs = rows.filter((r) => r.verb !== null || r.held === true);
    return { rows: strip(theirs), gaps: { unread, cut } };
}

/** "vacant seats", "vacant seats and terms ending", "a, b and c". */
export function listWords(words: readonly string[]): string {
    if (words.length <= 1) return words[0] ?? '';
    return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The structure's size, said once over the columns: "3 branches · 11 offices · 9 of 14 seats filled". */
export function structureFacts(s: GovStructure): string {
    const offices = [...s.branches.flatMap((b) => b.offices), ...s.unbranched];
    const seats = offices.reduce((n, o) => n + Math.max(0, o.maxHolders), 0);
    const filled = offices.reduce((n, o) => n + Math.min(o.holders.length, Math.max(0, o.maxHolders)), 0);
    const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
    return join(
        plural(s.branches.length, 'branch', 'branches'),
        plural(offices.length, 'office', 'offices'),
        `${filled.toLocaleString('en-GB')} of ${plural(seats, 'seat', 'seats')} filled`,
    );
}

/**
 * How long an office's oldest empty chair has stood empty, from the vacancies read (the server's replay of the seat
 * history); null when the office is full, or the date is not known (Vacant only, never a guessed 0).
 */
export function emptySinceOf(vacancies: GovBlock<GovList<GovVacancy>>, officeId: number): string[] | null {
    if (vacancies.state !== 'ok') return null;
    const row = vacancies.data.rows.find((v) => v.office.id === officeId);
    return row?.emptySince ?? null;
}

/**
 * Polish 6a: who a multi-seat office's card names. Only holders the read could name (a person this org cannot show comes
 * back null and is never guessed at), the first `max` of them in the read's order; `more` counts every other live seat
 * holder, named or not, so "+3 more" never undercounts the chairs that are filled.
 */
export function seatHoldersPreview(
    holders: readonly GovStructureHolder[],
    max: number,
): { shown: Array<GovStructureHolder & { person: GovPerson }>; more: number } {
    const named = holders.filter((h): h is GovStructureHolder & { person: GovPerson } => h.person !== null);
    const shown = named.slice(0, Math.max(0, max));
    return { shown, more: Math.max(0, holders.length - shown.length) };
}

/** A seat's term in words for the structure's row: "to 24 Mar 26", "12 days left" (warn at 14 or fewer), or none. */
export function termLeft(termEndsAt: string | null, nowMs: number, fmt: (iso: string) => string): { words: string; warn: boolean } | null {
    if (!termEndsAt) return null;
    const at = Date.parse(termEndsAt);
    if (!Number.isFinite(at)) return null;
    const left = Math.ceil((at - nowMs) / DAY_MS);
    if (left <= 14) return { words: left <= 0 ? 'ends today' : left === 1 ? '1 day left' : `${left} days left`, warn: true };
    return { words: `to ${fmt(termEndsAt)}`, warn: false };
}

/**
 * The constitution's opening words for the founding-document card: the first paragraph's text, cut on a word near 160
 * characters. Null when the document has no text (no card is drawn).
 */
export function constitutionOpening(doc: unknown, max = 160): string | null {
    const texts: string[] = [];
    const walk = (node: unknown): boolean => {
        if (!node || typeof node !== 'object') return false;
        const n = node as { type?: unknown; text?: unknown; content?: unknown };
        if (n.type === 'paragraph') {
            const line = collect(n).replace(/\s+/g, ' ').trim();
            if (line !== '') { texts.push(line); return true; }
            return false;
        }
        if (Array.isArray(n.content)) for (const c of n.content) if (walk(c)) return true;
        return false;
    };
    const collect = (node: unknown): string => {
        if (!node || typeof node !== 'object') return '';
        const n = node as { text?: unknown; content?: unknown };
        if (typeof n.text === 'string') return n.text;
        return Array.isArray(n.content) ? n.content.map(collect).join('') : '';
    };
    walk(doc);
    const first = texts[0];
    if (!first) return null;
    if (first.length <= max) return first;
    const cut = first.slice(0, max);
    const at = cut.lastIndexOf(' ');
    return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, '')}…`;
}

/** The read's shape, landed only when every block the page reads is a block (anything else is a failed read). */
export function landOverview(raw: unknown): GovOverview | null {
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Partial<GovOverview>;
    const blocks = [o.vacancies, o.termsEnding, o.stalledBills, o.elections, o.decided, o.floor?.bills, o.floor?.motions, o.floor?.orders];
    if (!blocks.every(isGovBlock)) return null;
    // An older server sends no structure: read as unavailable, never as "no government".
    const out: GovOverview = { ...(o as GovOverview), structure: isGovBlock(o.structure) ? o.structure : { state: 'unavailable' } };
    // The open cases (absent or null while Justice is off) and the court's rows; a shape that is not theirs is a block
    // that could not be read, never a 0 or an empty list.
    const cases = o.floor?.cases;
    if (cases !== undefined && cases !== null && !(isGovBlock(cases) && (cases.state !== 'ok' || Number.isSafeInteger(cases.data)))) {
        out.floor = { ...out.floor, cases: { state: 'unavailable' } };
    }
    if (o.justice !== undefined) {
        const j = o.justice as unknown;
        const fits = isGovBlock(j) && (j.state !== 'ok' || (!!j.data && typeof j.data === 'object'
            && Array.isArray((j.data as { judgmentDue?: unknown }).judgmentDue) && Array.isArray((j.data as { desk?: unknown }).desk)));
        if (!fits) out.justice = { state: 'unavailable' };
    }
    return out;
}

/** The floor's open cases: drawn only while Justice is on (the read sends a block then, and null or nothing while off). */
export const floorCasesOf = (o: GovOverview): GovBlock<number> | null => (o.floor.cases && isGovBlock(o.floor.cases) ? o.floor.cases : null);

// ── Your votes ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether the Overview leads with Your votes: only when the attention list has nothing for this viewer (no row, and no
 * block it could not check, which it says in its own place).
 */
export const leadsWithYourVotes = (rows: readonly AttentionRow[], gaps: AttentionGaps): boolean => rows.length === 0 && gaps.unread.length === 0;

const OWED_KINDS: ReadonlySet<string> = new Set(['election', 'bill', 'motion']);

/**
 * `gov_citizen`'s "needs me" block (the read the home strip makes; nothing else of it is used here), landed in its shape:
 * a block whose rows are not owed votes is a block that could not be read, never an empty list.
 */
export function landOwedVotes(raw: unknown): GovBlock<GovOwedVote[]> | null {
    if (!raw || typeof raw !== 'object') return null;
    const b = (raw as { needsMe?: unknown }).needsMe;
    if (!isGovBlock(b)) return null;
    if (b.state !== 'ok') return b as GovBlock<GovOwedVote[]>;
    const rows = b.data;
    const fits = Array.isArray(rows) && rows.every((v) => !!v && typeof v === 'object' && OWED_KINDS.has((v as GovOwedVote).kind)
        && typeof (v as GovOwedVote).id === 'number' && typeof (v as GovOwedVote).title === 'string');
    return fits ? { state: 'ok', data: rows as GovOwedVote[] } : { state: 'unavailable' };
}

const OWED_KIND_WORD: Readonly<Record<GovOwedVote['kind'], string>> = { election: 'Election', bill: 'Bill', motion: 'Motion' };

/** An owed vote's line under its title: "Election · closes in 2 days", "Motion · voting is open". */
export function owedVoteSub(v: Pick<GovOwedVote, 'kind' | 'closesAt'>, nowMs: number): string {
    const left = v.closesAt ? Date.parse(v.closesAt) - nowMs : Number.NaN;
    const when = !v.closesAt ? 'voting is open' : !Number.isFinite(left) || left <= 0 ? 'voting closes now' : `closes in ${spanWords(left)}`;
    return `${OWED_KIND_WORD[v.kind]} · ${when}`;
}

export type { GovDecided };
