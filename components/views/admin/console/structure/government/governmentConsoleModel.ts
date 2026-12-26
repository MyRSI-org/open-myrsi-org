import type { GovStructure, GovStructureOffice } from '../../../../../../lib/governmentReads';

/**
 * The rules of the console's Government page: its three page tabs, the words an office is said in, the sibling sets a
 * reorder sends, and the sections a government shows. Pure.
 *
 *   tabs        Setup · Offices · Constitution, addressed by the console's `item` (an office id opens Offices with that
 *               office's form, the office record's "Edit the office"); anything else is corrected to Setup;
 *   an office   its fill method, seats and term in one facts line, its seat powers in words (never a permission: what an
 *               office NAMES is the "What offices carry" page's), its holders and empty chairs;
 *   reorder     each sibling set is the order the page LOADED (the strict structure read's: sort order, then id), sent as
 *               `baseIds` beside the new order; branches are one set, each branch's offices one, the offices in no branch
 *               one (the server's stale-list guard compares the live set to it).
 */

export type GovConsoleTab = 'setup' | 'offices' | 'chambers' | 'constitution';
export const GOV_CONSOLE_TABS: readonly { key: GovConsoleTab; label: string }[] = Object.freeze([
    { key: 'setup', label: 'Setup' },
    { key: 'offices', label: 'Offices' },
    // The government chamber: how each chamber is drawn; gov:admin's alone (the switch's own gate).
    { key: 'chambers', label: 'Chambers' },
    { key: 'constitution', label: 'Constitution' },
]);

/** What the address names: a tab, or an office whose form opens on Offices. Unknown words are null (corrected). */
export function tabOfItem(item: string | null): { tab: GovConsoleTab; officeId: number | null } | null {
    if (item === null || item === 'setup') return { tab: 'setup', officeId: null };
    if (item === 'offices' || item === 'chambers' || item === 'constitution') return { tab: item, officeId: null };
    if (/^[1-9][0-9]{0,9}$/.test(item)) return { tab: 'offices', officeId: Number(item) };
    return null;
}

/** The item a tab is addressed by (Setup is the bare page). */
export const itemOfTab = (tab: GovConsoleTab): string | null => (tab === 'setup' ? null : tab);

export type FillMethod = 'Elected' | 'Appointed' | 'Hereditary' | 'Merit';
export const FILL_METHODS: readonly { value: FillMethod; label: string; sentence: string }[] = Object.freeze([
    { value: 'Elected', label: 'Elected', sentence: 'Members choose the holder in an election.' },
    { value: 'Appointed', label: 'Appointed', sentence: 'An administrator seats the holder by hand.' },
    { value: 'Hereditary', label: 'Hereditary', sentence: 'The seat passes on. It is seated by hand.' },
    { value: 'Merit', label: 'Merit', sentence: 'The seat goes on merit. It is seated by hand.' },
]);
export const fillOf = (v: string | null | undefined): FillMethod =>
    (FILL_METHODS.find((f) => f.value === v)?.value ?? 'Appointed');

export type PowerKey = 'propose' | 'vote' | 'veto' | 'call' | 'issue' | 'judge';
export type Powers = Record<PowerKey, boolean>;
export const NO_POWERS: Powers = Object.freeze({ propose: false, vote: false, veto: false, call: false, issue: false, judge: false });

/** The six seat powers, in the order the form lists them, each in words. */
export const POWERS: readonly { key: PowerKey; label: string; hint: string }[] = Object.freeze([
    { key: 'propose', label: 'Proposes bills', hint: 'Drafts bills and puts them on the floor, and raises motions.' },
    { key: 'vote', label: 'Votes on bills', hint: 'Casts a vote when a bill is put to the vote.' },
    { key: 'veto', label: 'Can veto', hint: 'Vetoes a bill that passed, with a reason.' },
    { key: 'call', label: 'Calls elections', hint: 'Calls an election. Running it stays with an electoral officer.' },
    { key: 'issue', label: 'Issues orders', hint: 'Drafts orders and puts them in force.' },
    { key: 'judge', label: 'Can judge', hint: 'Can be drawn to the bench that hears a case. The power comes with the seat and ends with the term.' },
]);

/** An office's powers in one line ("Proposes and votes on bills · Issues orders"), or null when it has none. */
export function powersLine(p: Powers): string | null {
    const words: string[] = [];
    if (p.propose && p.vote) words.push('Proposes and votes on bills');
    else if (p.propose) words.push('Proposes bills');
    else if (p.vote) words.push('Votes on bills');
    if (p.veto) words.push('Can veto');
    if (p.call) words.push('Calls elections');
    if (p.issue) words.push('Issues orders');
    if (p.judge) words.push('Judges cases');
    return words.length > 0 ? words.join(' · ') : null;
}

export const hasPower = (p: Powers): boolean => p.propose || p.vote || p.veto || p.call || p.issue || p.judge;

/** "Elected · 3 seats · 90-day term", "Appointed · 1 seat · no fixed term". */
export function officeFacts(o: Pick<GovStructureOffice, 'fillMethod' | 'maxHolders' | 'termLengthDays'>): string {
    const seats = `${o.maxHolders} ${o.maxHolders === 1 ? 'seat' : 'seats'}`;
    const term = o.termLengthDays ? `${o.termLengthDays}-day term` : 'no fixed term';
    return [fillOf(o.fillMethod), seats, term].join(' · ');
}

/** Every live office the structure lists (branches in order, then the offices in no branch). */
export const allOffices = (s: GovStructure): GovStructureOffice[] => [...s.branches.flatMap((b) => b.offices), ...s.unbranched];

/** "4 offices · 9 seats · 6 filled" for the page's fact. */
export function structureFact(s: GovStructure): string {
    const offices = allOffices(s);
    const seats = offices.reduce((n, o) => n + o.maxHolders, 0);
    const held = offices.reduce((n, o) => n + Math.min(o.holders.length, o.maxHolders), 0);
    return `${offices.length} ${offices.length === 1 ? 'office' : 'offices'} · ${seats} ${seats === 1 ? 'seat' : 'seats'} · ${held} filled`;
}

// ── The sections a government shows (`government_configs.tabs`; null is all six) ────────────────────────────────

export const GOV_SECTIONS: readonly { key: string; label: string }[] = Object.freeze([
    { key: 'overview', label: 'Overview' },
    { key: 'elections', label: 'Elections' },
    { key: 'legislation', label: 'Legislation' },
    { key: 'motions', label: 'Motions' },
    { key: 'orders', label: 'Orders' },
    { key: 'constitution', label: 'Constitution' },
]);

/** The stored set as the six switches: null (all six) is every one on. Overview is always shown. */
export function sectionsOn(tabs: readonly string[] | null | undefined): string[] {
    const known = GOV_SECTIONS.map((s) => s.key);
    if (!tabs || tabs.length === 0) return known;
    const set = new Set(tabs.filter((t) => known.includes(t)));
    set.add('overview');
    return known.filter((k) => set.has(k));
}

/** The set Setup sends: null when every section is on (the column's "all six"), else the chosen keys in order. */
export function tabsToSend(on: readonly string[]): string[] | null {
    const known = GOV_SECTIONS.map((s) => s.key);
    const set = new Set([...on, 'overview']);
    const list = known.filter((k) => set.has(k));
    return list.length === known.length ? null : list;
}

/** Setup's form for a government never saved (offices that stand without one): no name yet, the default type, every section. */
export const UNNAMED_SETUP: Readonly<{ name: string; governmentType: string; description: string; sections: string }> = Object.freeze({
    name: '', governmentType: 'custom', description: '', sections: sectionsOn(null).join(','),
});

/** Two section sets mean the same thing (null and all six alike). */
export const sameSections = (a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): boolean =>
    sectionsOn(a).join(',') === sectionsOn(b).join(',');

// ── Reorder: the sibling set the page loaded, and the move as one order ─────────────────────────────────────────

export interface SiblingSet {
    /** 'branches', or the offices of one branch ('branch:<id>'), or the offices in no branch ('unbranched'). */
    key: string;
    /** gov:reorder_positions' branchId (null: the offices in no branch); undefined for the branches. */
    branchId?: number | null;
    ids: number[];
}

export const branchSet = (s: GovStructure): SiblingSet => ({ key: 'branches', ids: s.branches.map((b) => b.id) });
export const officeSet = (s: GovStructure, branchId: number | null): SiblingSet => ({
    key: branchId === null ? 'unbranched' : `branch:${branchId}`,
    branchId,
    ids: (branchId === null ? s.unbranched : s.branches.find((b) => b.id === branchId)?.offices ?? []).map((o) => o.id),
});

/** The one call a move makes (drag, keyboard and the buttons alike), with the order it loaded. */
export function reorderCall(set: SiblingSet, next: readonly number[]): { action: 'gov:reorder_branches' | 'gov:reorder_positions'; payload: Record<string, unknown> } {
    if (set.key === 'branches') return { action: 'gov:reorder_branches', payload: { orderedIds: [...next], baseIds: [...set.ids] } };
    return { action: 'gov:reorder_positions', payload: { branchId: set.branchId ?? null, orderedIds: [...next], baseIds: [...set.ids] } };
}

/** The sentence a move is announced in: "Senator moved to 2 of 3." */
export const movedSentence = (name: string, at: number, of: number): string => `${name} moved to ${at} of ${of}.`;

/** A branch's kinds, each in words (a legislative branch seats a member once). */
export const BRANCH_KINDS: readonly { value: 'Executive' | 'Legislative' | 'Judicial' | 'Custom'; label: string; hint: string }[] = Object.freeze([
    { value: 'Executive', label: 'Executive', hint: 'Runs the government.' },
    { value: 'Legislative', label: 'Legislative', hint: 'A chamber: a member holds one seat in it at most.' },
    { value: 'Judicial', label: 'Judicial', hint: 'Judges and justices.' },
    { value: 'Custom', label: 'Other', hint: 'Anything else.' },
]);

/** The "no icon" choice (the stored value is empty: the row draws its kind's own icon). */
export const NO_GLYPH = 'none';

/** The icon choices a form offers: None first, the stored glyph when the list lacks it, then the list. */
export function glyphChoices(current: string): { value: string; title: string; icon?: string; dashed?: boolean }[] {
    const list = current && !GLYPHS.includes(current) ? [current, ...GLYPHS] : [...GLYPHS];
    return [
        { value: NO_GLYPH, title: 'None', dashed: true },
        ...list.map((g) => ({ value: g, title: g.replace(/^fa-(solid|regular) fa-/, '').replace(/-/g, ' '), icon: g.replace(/\bfa-(solid|regular)\b/, '').trim() })),
    ];
}

/** The glyphs an office or a branch may wear (its Font Awesome class); a stored glyph not listed is kept and offered. */
export const GLYPHS: readonly string[] = Object.freeze([
    'fa-solid fa-landmark', 'fa-solid fa-landmark-dome', 'fa-solid fa-building-columns', 'fa-solid fa-crown', 'fa-solid fa-star',
    'fa-solid fa-gavel', 'fa-solid fa-scale-balanced', 'fa-solid fa-scroll', 'fa-solid fa-feather', 'fa-solid fa-coins',
    'fa-solid fa-shield-halved', 'fa-solid fa-user-tie', 'fa-solid fa-users', 'fa-solid fa-anchor', 'fa-solid fa-flask', 'fa-solid fa-bullhorn',
]);
