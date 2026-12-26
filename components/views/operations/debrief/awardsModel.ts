import type { HydratedOperation } from '../../../../types';
import type { AwardRibbon, AwardsPendingRow, OpAwardCatalogueRow, OpAwardNomination, OperationAwards, OpIssuedAward } from '../../../../lib/awards';
import { grouped } from '../../../shared/ui/surface/filterKit';
import { agoWords, seatLogStateOf, whoFlewRows, type SeatLogSource } from './debriefModel';

/**
 * The debrief's awards. Pure: what the panel offers and how its lines read. The server decides everything again
 * (lib/db/opAwards.ts); an ally's guest is left out here so the panel never offers a press the server would refuse.
 */

/** The panel's own heading: "Issue awards & pay" and REVIEW NOMINATIONS land here. */
export const AWARDS_PANEL_ID = 'debrief-awards';

export const AWARD_COPY = Object.freeze({
    unavailable: 'Unavailable',
    /** The awards' wait: the label of its skeleton, the one status a screen reader hears. */
    reading: 'Reading the awards',
    noNominations: 'Nobody was nominated.',
    locked: 'The debrief has locked. These awards stand.',
    noneIssued: 'No awards were issued from this operation.',
    nobodyToOffer: 'None of your members flew on this operation.',
});

/** One member the panel offers. */
export interface AwardRecipient {
    userId: number;
    name: string;
    avatarUrl?: string;
    /** "Escort Turret", or the empty string with no seat. */
    where: string;
    /** The element they flew in; null with no seat. */
    element: string | null;
    /** Counted in ALL WHO FLEW. A member marked No show or Excused is not, even when a nomination lists them. */
    flew: boolean;
    /** The open nominations naming them (two officers can each have one). */
    nominations: OpAwardNomination[];
}

/** Who did not fly, by a commander's hand. */
const DID_NOT_FLY: ReadonlySet<string> = new Set(['No Show', 'Excused']);

const isMemberId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

type RecipientSource = SeatLogSource & Pick<HydratedOperation, 'participants'>;

/** Whether the seat log can vouch for who flew. Otherwise the panel offers the roster and says so. */
export function flewIsKnown(op: SeatLogSource): boolean {
    const state = seatLogStateOf(op);
    return state === 'logged' || state === 'empty';
}

/**
 * The host org's members on this roster who flew or were nominated: nominated first, then in the debrief's own order. A guest
 * (their id is a negative key on the host's read, and they carry `guest`) is not offered, nominated or not, and neither is a
 * member on the system Client role, nor the one pressing: nobody awards themselves, and the server refuses it (`AWARD_WORDS.self`).
 */
export function awardRecipients(op: RecipientSource, nominations: readonly OpAwardNomination[], clientRoleId: number, meId: number): AwardRecipient[] {
    const known = flewIsKnown(op);
    const seat = new Map((op.debrief?.whoFlew ?? []).map((w) => [w.userId, w]));
    const order = new Map(whoFlewRows(op).map((r, i) => [r.userId, { i, where: r.where }]));
    const byMember = new Map<number, OpAwardNomination[]>();
    for (const n of nominations) byMember.set(n.memberId, [...(byMember.get(n.memberId) ?? []), n]);
    const rows: Array<AwardRecipient & { rank: number }> = [];
    for (const p of op.participants ?? []) {
        if (p.guest || !isMemberId(p.userId) || p.userId === meId || p.user?.roleId === clientRoleId) continue;
        const named = byMember.get(p.userId) ?? [];
        const marked = DID_NOT_FLY.has(p.attendanceStatus ?? '');
        const flew = !marked && (known ? order.has(p.userId) : true);
        if (!flew && named.length === 0) continue;
        const at = order.get(p.userId);
        rows.push({
            userId: p.userId,
            name: p.user?.name ?? `Member ${p.userId}`,
            ...(p.user?.avatarUrl ? { avatarUrl: p.user.avatarUrl } : {}),
            where: at?.where ?? '',
            element: seat.get(p.userId)?.element ?? null,
            flew,
            nominations: named,
            rank: at?.i ?? Number.MAX_SAFE_INTEGER,
        });
    }
    rows.sort((a, b) => Number(b.nominations.length > 0) - Number(a.nominations.length > 0) || a.rank - b.rank || a.name.localeCompare(b.name));
    return rows.map(({ rank: _rank, ...r }) => r);
}

/** BY ELEMENT's chips: each element with the members who flew in it, in the debrief's order. */
export function elementsOf(rows: readonly AwardRecipient[]): Array<{ element: string; memberIds: number[] }> {
    const by = new Map<string, number[]>();
    for (const r of rows) {
        if (r.element && r.flew) by.set(r.element, [...(by.get(r.element) ?? []), r.userId]);
    }
    return [...by].map(([element, memberIds]) => ({ element, memberIds }));
}

/** The award the panel is about to issue. */
export type AwardDraft =
    | { kind: 'make'; name: string; ribbon: AwardRibbon; value: number | null; catalogue: boolean }
    | { kind: 'pick'; row: OpAwardCatalogueRow };

export const draftValue = (d: AwardDraft): number | null => (d.kind === 'pick' ? d.row.reputationValue : d.value);

/**
 * Who already holds this award from this operation: a second press would be a no-op for them (043's partial index), so they
 * are not counted in the running line. A made award matches the server's own search: same name, value and ribbon.
 */
export function holdersOf(draft: AwardDraft, awards: readonly OpIssuedAward[]): Set<number> {
    const holds = new Set<number>();
    for (const a of awards) {
        if (a.memberId === null) continue;
        const same = draft.kind === 'pick'
            ? a.commendationId === draft.row.id
            : a.name === draft.name.trim() && a.ribbon === draft.ribbon && a.reputationValue === draft.value;
        if (same) holds.add(a.memberId);
    }
    return holds;
}

/**
 * What the citation field offers. One nominated member picked: the words of their nomination. Otherwise "Operation X.". An
 * operation with a clearance, a marker or a PIN offers nothing.
 */
export function citationOffered(read: Pick<OperationAwards, 'citationPrefill' | 'nominations'>, selected: ReadonlySet<number>): string {
    if (selected.size === 1) {
        const [only] = selected;
        const named = read.nominations.find((n) => n.memberId === only);
        if (named) return named.citationPrefill ?? '';
    }
    return read.citationPrefill ?? '';
}

/** The line above the button: "3 selected" and "+5 member rep each · 15 total". */
export function runningLine(count: number, value: number | null): { selected: string; each: string } {
    const selected = `${grouped(count)} selected`;
    if (value === null) return { selected, each: 'Member rep needs a number' };
    return { selected, each: `+${grouped(value)} member rep each · ${grouped(count * value)} total` };
}

/** The button: "Issue to 3 members", "Issue to 1 member"; with nobody picked, the act alone. */
export function issueWords(count: number): string {
    if (count === 0) return 'Issue award';
    return count === 1 ? 'Issue to 1 member' : `Issue to ${grouped(count)} members`;
}

/** "Nominated by Rhea Voss", or the word alone when the nominator cannot be named. */
export function nominatedByWords(row: Pick<AwardRecipient, 'nominations'>, nameOf: (id: number) => string | null): string {
    const names = [...new Set(row.nominations.map((n) => (n.nominatedBy === null ? null : nameOf(n.nominatedBy))).filter((n): n is string => !!n))];
    return names.length > 0 ? `Nominated by ${names.join(', ')}` : 'Nominated';
}

export interface IssuedLine {
    key: string;
    name: string;
    ribbon: AwardRibbon | null;
    value: number;
    memberIds: number[];
    /** Awards whose member has left: counted, unnamed. */
    gone: number;
}

/** What is already issued from this operation, one line per award. */
export function issuedLines(awards: readonly OpIssuedAward[]): IssuedLine[] {
    const lines = new Map<string, IssuedLine>();
    for (const a of awards) {
        const key = `${a.commendationId ?? 'none'}|${a.reputationValue}`;
        const line = lines.get(key) ?? { key, name: a.name ?? 'Award no longer listed', ribbon: a.ribbon, value: a.reputationValue, memberIds: [], gone: 0 };
        if (a.memberId === null) line.gone += 1;
        else line.memberIds.push(a.memberId);
        lines.set(key, line);
    }
    return [...lines.values()];
}

/** What the operation's awards are worth across everyone, for WHERE REPUTATION GOES. Never one member's. */
export const issuedTotal = (awards: readonly OpIssuedAward[]): number => awards.reduce((sum, a) => sum + a.reputationValue, 0);

/** The notice after a press, in plain counts. */
export function issuedWords(r: { awarded: number; already: number; skipped: number; nominationsLeftOpen: boolean }): string {
    const parts = [r.awarded === 1 ? 'Awarded to 1 member.' : `Awarded to ${grouped(r.awarded)} members.`];
    if (r.already > 0) parts.push(r.already === 1 ? '1 already held it.' : `${grouped(r.already)} already held it.`);
    if (r.skipped > 0) parts.push(r.skipped === 1 ? '1 could not be awarded.' : `${grouped(r.skipped)} could not be awarded.`);
    if (r.nominationsLeftOpen) parts.push('Their nominations stayed open: drop them here.');
    return parts.join(' ');
}

/** AWARDS PENDING's line: "THRESHER closed 4d ago and 2 crew were nominated." */
export function pendingWords(row: Pick<AwardsPendingRow, 'name' | 'nominations' | 'closedAt'>, now: number): string {
    const ago = agoWords(row.closedAt, now);
    const who = row.nominations === 1 ? '1 crew member was nominated' : `${grouped(row.nominations)} crew were nominated`;
    return ago ? `${row.name} closed ${ago} and ${who}.` : `${row.name}: ${who}.`;
}
