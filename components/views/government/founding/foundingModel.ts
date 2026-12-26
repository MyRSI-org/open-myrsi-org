import { GOVERNMENT_TEMPLATES, type GovernmentTemplate, type GovernmentTemplateId } from '../../../../lib/governmentTemplates';

/**
 * The rules of the one founding flow: the template cards, what founding creates, and what a restructure would end. Pure,
 * so the cards, the last step and the typed count are tested without a screen.
 *
 *   the cards lib/governmentTemplates.ts's list, each with its consequence line.
 *                   how many branches, how many offices and how they are filled ("3 branches · 4 offices · 3 elected");
 *                   founding the last step says what it creates in plain words ("This creates 4 offices, of which 3 are
 *                   elected.") and that an office carries no permission until the owner releases it and a government
 *                   administrator names it (office grants are opt in per org); restructure the server's preview
 *                   (`gov_restructure_preview`): each current holder's fate, the votes that refuse it, the contests it
 *                   cancels, the bills and orders that carry on. Its confirm is a TYPED COUNT taken from the preview's
 *                   own numbers: the offices it abolishes. A restructure that abolishes nothing needs no count; one the
 *                   server would refuse (a vote under way, the viewer standing in a contest it cancels) says why before
 *                   the click and offers no confirm. A founding over offices that already stand is said and confirmed
 *                   the same way (`replacesOffices`).
 */

export const SECTION_WORDS: Readonly<Record<string, string>> = Object.freeze({
    overview: 'Overview',
    elections: 'Elections',
    legislation: 'Legislation',
    motions: 'Motions',
    orders: 'Orders',
    constitution: 'Constitution',
});

/** The glyph a card draws (the template's own Font Awesome class, without its style prefix). */
export const glyphOf = (icon: string): string => icon.replace(/\bfa-(solid|regular|brands)\b/g, '').trim();

export interface TemplateFacts {
    branches: number;
    offices: number;
    elected: number;
    /** The card's consequence line: "3 branches · 4 offices · 3 elected", "Empty". */
    line: string;
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What a template builds, counted from the list itself (never a hand-written figure). */
export function templateFacts(t: GovernmentTemplate): TemplateFacts {
    const offices = t.branches.flatMap((b) => b.offices);
    const elected = offices.filter((o) => o.fillMethod === 'Elected').length;
    if (offices.length === 0) return { branches: t.branches.length, offices: 0, elected: 0, line: 'Empty: you build it' };
    const fill = elected === offices.length
        ? 'all elected'
        : elected > 0
            ? `${elected} elected`
            : offices.every((o) => o.fillMethod === 'Merit')
                ? 'all on merit'
                : offices.every((o) => o.fillMethod === 'Appointed') ? 'all appointed' : 'none elected';
    // A legislature is a seat that votes bills into force, whatever its branch is called.
    const legislature = offices.some((o) => o.canVoteLegislation === true);
    const parts = [count(t.branches.length, 'branch', 'branches'), count(offices.length, 'office', 'offices'), fill];
    if (!legislature) parts.push('no legislature');
    return { branches: t.branches.length, offices: offices.length, elected, line: parts.join(' · ') };
}

/** The founding list, as cards, in its own order. */
export const FOUNDING_TEMPLATES: readonly GovernmentTemplate[] = GOVERNMENT_TEMPLATES;

/** The founding step's sentence: what it creates, in plain words. */
export function foundingSentence(t: GovernmentTemplate): string {
    const f = templateFacts(t);
    if (f.offices === 0) return 'This creates an empty government: no branches and no offices yet. You add them on the console\'s Government page.';
    const elected = f.elected === 0 ? 'none of them elected' : f.elected === f.offices ? 'every one of them elected' : `of which ${f.elected} ${f.elected === 1 ? 'is' : 'are'} elected`;
    return `This creates ${count(f.offices, 'office', 'offices')} in ${count(f.branches, 'branch', 'branches')}, ${elected}.`;
}

export const NO_PERMISSIONS_LINE = 'Its offices start with no permissions. If you attach some to an office, whoever holds it holds them too, and for an elected office the members choose who that is. You can attach none, and run the government as a record only.';

/** The sections a template shows, in words; null when it shows all six. */
export function templateSections(t: Pick<GovernmentTemplate, 'tabs'> | { tabs: readonly string[] | null }): string | null {
    if (!t.tabs) return null;
    return t.tabs.map((k) => SECTION_WORDS[k] ?? k).join(', ');
}

/** What members see of Government under a section set, in one sentence. */
export function sectionsSentence(tabs: readonly string[] | null): string {
    const words = templateSections({ tabs });
    return words ? `Members see these parts of Government: ${words}.` : 'Members see every part of Government: Overview, Elections, Legislation, Motions, Orders and the Constitution.';
}

/** Two section sets show the same thing (null is all six). */
export function sameSectionSets(a: readonly string[] | null, b: readonly string[] | null): boolean {
    const all = Object.keys(SECTION_WORDS);
    const norm = (t: readonly string[] | null) => (t && t.length > 0 ? all.filter((k) => k === 'overview' || t.includes(k)) : all).join(',');
    return norm(a) === norm(b);
}

// ── The restructure preview (`gov_restructure_preview`, lib/db/government/restructure.ts) ─────────────────────────

export interface PreviewHolder { holderId: number; userId: number; name: string }
export interface PreviewOffice { id: number; name: string; branchName: string | null; link: string; holders: PreviewHolder[] }
export interface PreviewItem { kind: 'election' | 'bill' | 'motion'; id: number; title: string; status: string; link: string }
export interface PreviewOrder { id: string; title: string; officeName: string | null; link: string }

export interface RestructurePreview {
    template: { id: GovernmentTemplateId; label: string; decides: string; branches: Array<{ name: string; branchType: string; offices: Array<{ name: string; fillMethod: string; maxHolders: number }> }> };
    founding: boolean;
    baseVersion: string;
    tabs: { current: string[] | null; template: string[] | null };
    offices: PreviewOffice[];
    seatsEnding: number;
    busy: PreviewItem[];
    cancels: PreviewItem[];
    standsInCancelled: boolean;
    inFlight: PreviewItem[];
    ordersInForce: PreviewOrder[];
}

const isArr = Array.isArray;
const isItem = (x: unknown): x is PreviewItem => !!x && typeof x === 'object'
    && typeof (x as PreviewItem).id === 'number' && typeof (x as PreviewItem).title === 'string' && typeof (x as PreviewItem).link === 'string';

/** The preview, landed only when it carries what the screen reads (anything else is a failed read). */
export function landPreview(raw: unknown): RestructurePreview | null {
    if (!raw || typeof raw !== 'object') return null;
    const p = raw as Partial<RestructurePreview>;
    if (typeof p.baseVersion !== 'string' || p.baseVersion === '' || typeof p.founding !== 'boolean') return null;
    if (!p.template || typeof p.template.id !== 'string' || !isArr(p.template.branches)) return null;
    if (!isArr(p.offices) || !isArr(p.busy) || !isArr(p.cancels) || !isArr(p.inFlight) || !isArr(p.ordersInForce)) return null;
    if (typeof p.seatsEnding !== 'number' || !p.tabs || typeof p.tabs !== 'object') return null;
    if (![...p.busy, ...p.cancels, ...p.inFlight].every(isItem)) return null;
    if (!p.offices.every((o) => o && typeof o.id === 'number' && typeof o.name === 'string' && isArr(o.holders))) return null;
    return { ...(p as RestructurePreview), standsInCancelled: p.standsInCancelled === true };
}

/** What the typed confirm asks for: the number of offices the restructure abolishes (0: nothing to type). */
export const restructureCount = (p: RestructurePreview): number => p.offices.length;

/**
 * Whether this run ends anything that stands now. A restructure may; so may a FOUNDING, when the org holds offices but no
 * government was ever saved (v15 built branches, offices and seats without one): `gov_restructure` ends those seats and
 * abolishes those offices whatever it is called, so the founding says so, names each holder and asks for the typed count
 * as a restructure does.
 */
export const replacesOffices = (p: RestructurePreview): boolean => !p.founding || p.offices.length > 0 || p.seatsEnding > 0;

/** Why the server would refuse this restructure, said before the click; null when it would not. */
export function restructureBlocker(p: RestructurePreview): string | null {
    if (p.busy.length > 0) {
        return `${p.busy.length === 1 ? 'A vote is' : `${p.busy.length} votes are`} under way. Conclude, cancel or certify ${p.busy.length === 1 ? 'it' : 'each'} first.`;
    }
    if (p.standsInCancelled) return 'You stand in an election this would cancel. Withdraw from it first, or ask another government administrator.';
    return null;
}

/** "It abolishes 2 offices. Their history is kept.", or null when it abolishes none. */
export function abolishSentence(p: RestructurePreview): string | null {
    if (p.offices.length === 0) return null;
    return `It abolishes ${count(p.offices.length, 'office', 'offices')}. Their history is kept.`;
}

/**
 * The restructure's lead, said before anything else on its last step (the risk-washed block): who loses a seat, counted
 * from the preview's own holders, and that the new offices start EMPTY, with how each will be filled.
 *   ends    "It ends 8 seats held by 7 members." / "It ends the seat Cdr Vale holds." / null when nobody holds one;
 *   starts  "The 3 new offices start empty: 2 wait for an election, 1 for an appointment." / "It builds no offices: ...".
 */
export function restructureLead(p: RestructurePreview): { ends: string | null; starts: string } {
    const holders = p.offices.flatMap((o) => o.holders);
    const members = new Set(holders.map((x) => x.userId)).size;
    const seats = Math.max(p.seatsEnding, holders.length);
    const named = holders.length === 1 ? (holders[0].name || 'a member') : null;
    const ends = seats === 0
        ? null
        : named !== null
            ? `It ends the seat ${named} holds.`
            : `It ends ${count(seats, 'seat', 'seats')} held by ${count(members, 'member', 'members')}.`;
    const offices = p.template.branches.flatMap((b) => b.offices);
    if (offices.length === 0) return { ends, starts: 'It builds no offices: you add them afterwards, and each starts empty.' };
    const elected = offices.filter((o) => o.fillMethod === 'Elected').length;
    const byHand = offices.length - elected;
    const one = offices.length === 1;
    const how = byHand === 0
        ? `${one ? 'it waits' : 'they wait'} for an election`
        : elected === 0
            ? `${one ? 'it waits' : 'they wait'} for an appointment`
            : `${elected} ${elected === 1 ? 'waits' : 'wait'} for an election, ${byHand} for an appointment`;
    const lead = one ? 'The new office starts empty' : `The ${offices.length} new offices start empty`;
    return { ends, starts: `${lead}: ${how}.` };
}
