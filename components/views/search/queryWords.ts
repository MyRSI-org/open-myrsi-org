import { SEARCH_KIND_SPECS, SEARCHED_KINDS, type SearchGroup, type SearchedKind } from '../../../lib/search/kinds';
import type { SearchQuery, SearchToken } from '../../../lib/search/parseQuery';
import { GROUP_WORDS, listWords } from './searchWords';

// =============================================================================
// The query in words. Each token as a chip, an unknown one marked, and the whole query restated in one sentence: "Ships
// whose record mentions the exact phrase “aaron halo”, involving Mireille Okonkwo, since 1 March." The browser's parse is
// a preview; the server parses again and resolves `@` on its own roster read.
// =============================================================================

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-03-01" as "1 March" (or "1 Mar"), with the year when it is not this one. */
export function dayWords(day: string, short = false, thisYear = new Date().getFullYear()): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!m) return day;
    const month = MONTHS[Number(m[2]) - 1] ?? '';
    const name = short ? month.slice(0, 3) : month;
    return `${Number(m[3])} ${name}${Number(m[1]) !== thisYear ? ` ${m[1]}` : ''}`;
}

/** The kinds a search asks, by its tokens: `type:`'s group, a date window's dated kinds, a resolved `@`'s involving kinds. */
export function kindsInScope(query: SearchQuery, handleResolves: boolean): SearchedKind[] {
    return SEARCHED_KINDS.filter((k) => {
        const spec = SEARCH_KIND_SPECS[k];
        if (query.type !== null && spec.group !== query.type) return false;
        if ((query.since !== null || query.before !== null) && !spec.dated) return false;
        if (handleResolves && query.handle !== null && !spec.involves) return false;
        return true;
    });
}

/** A chip's label and value (27i: TYPE · SHIPS, PHRASE · “aaron halo”, HANDLE · Okonkwo, SINCE · 1 Mar). */
export interface TokenChip { key: string; label: string; value: string; tone: 'info' | 'accent' | 'ok' | 'warn' | 'unknown' }

export function tokenChips(query: SearchQuery, member: string | null, thisYear?: number): TokenChip[] {
    const chips: TokenChip[] = [];
    query.tokens.forEach((t: SearchToken, i) => {
        const key = `${t.kind}-${i}`;
        switch (t.kind) {
            case 'type': chips.push({ key, label: 'Type', value: GROUP_WORDS[t.value as SearchGroup]?.label ?? t.text, tone: 'info' }); break;
            case 'phrase': chips.push({ key, label: 'Phrase', value: `“${t.text}”`, tone: 'accent' }); break;
            // Resolved only from the roster this viewer holds; otherwise the handle is searched as a word, and says so.
            case 'handle': chips.push(member !== null ? { key, label: 'Handle', value: member, tone: 'ok' } : { key, label: 'As words', value: t.text, tone: 'unknown' }); break;
            case 'since': chips.push({ key, label: 'Since', value: dayWords(t.value ?? '', true, thisYear), tone: 'warn' }); break;
            case 'before': chips.push({ key, label: 'Before', value: dayWords(t.value ?? '', true, thisYear), tone: 'warn' }); break;
            case 'unknown': chips.push({ key, label: 'As words', value: t.text, tone: 'unknown' }); break;
            default: break;
        }
    });
    return chips;
}

/** Does the query hold anything to restate beyond plain words? */
export const hasTokens = (query: SearchQuery): boolean => query.tokens.some((t) => t.kind !== 'word');

/**
 * The query in one sentence, and a second naming what was left out by the tokens (27i: "the restatement is the whole
 * feature"). `member`: the name `@` resolved to on the roster the browser holds, or null (the handle is then a word).
 */
export function restateQuery(query: SearchQuery, member: string | null, thisYear?: number): string {
    const subject = query.type !== null ? (GROUP_WORDS[query.type as SearchGroup]?.label ?? 'Records') : 'Records';
    const mentions = query.tokens.flatMap((t) => {
        if (t.kind === 'word' || t.kind === 'unknown') return [`“${t.text}”`];
        if (t.kind === 'phrase') return [`the exact phrase “${t.text}”`];
        if (t.kind === 'handle' && member === null) return [`“${t.value ?? t.text}”`];
        return [];
    });
    const clauses: string[] = [query.type !== null ? `${subject} whose record mentions ${listWords(mentions)}` : `Records mentioning ${listWords(mentions)}`];
    if (query.handle !== null && member !== null) clauses.push(`involving ${member}`);
    const since = query.tokens.find((t) => t.kind === 'since')?.value;
    const before = query.tokens.find((t) => t.kind === 'before')?.value;
    if (since && before) clauses.push(`from ${dayWords(since, false, thisYear)} to before ${dayWords(before, false, thisYear)}`);
    else if (since) clauses.push(`since ${dayWords(since, false, thisYear)}`);
    else if (before) clauses.push(`before ${dayWords(before, false, thisYear)}`);
    const first = `${clauses.join(', ')}.`;
    if (query.type !== null) {
        // A typed kind the tokens leave nothing of says so.
        const kinds = SEARCHED_KINDS.filter((k) => SEARCH_KIND_SPECS[k].group === query.type);
        // The kind's plural noun ("Pages", "Ledger lines"), never the group's label: "Wiki do not" reads wrong.
        const things = GROUP_WORDS[query.type as SearchGroup]?.things ?? 'these records';
        const plural = `${things.charAt(0).toUpperCase()}${things.slice(1)}`;
        if ((since || before) && !kinds.some((k) => SEARCH_KIND_SPECS[k].dated)) return `${first} ${plural} have no date, so nothing is searched.`;
        if (query.handle !== null && member !== null && !kinds.some((k) => SEARCH_KIND_SPECS[k].involves)) return `${first} ${plural} can't be filtered by member, so nothing is searched.`;
        return first;
    }
    // What the tokens left out, said once.
    const left: string[] = [];
    if (query.handle !== null && member !== null) left.push(`Only ${listWords(SEARCHED_KINDS.filter((k) => SEARCH_KIND_SPECS[k].involves).map((k) => GROUP_WORDS[SEARCH_KIND_SPECS[k].group].things))} can be filtered by member. Nothing else is searched.`);
    if (since || before) left.push('Records without a date are excluded.');
    return [first, ...left].join(' ');
}

/**
 * Why a query searches nothing (an empty scope): "Remove the type or the date to look further." It names the tokens whose
 * removal alone opens the scope (kindsInScope), else every token that narrows it; a handle naming nobody narrows nothing.
 */
export function outOfScopeWords(query: SearchQuery | null, handleResolves = false): string {
    const narrowing: Array<[string, SearchQuery]> = query === null ? [] : [
        ...(query.type !== null ? [['the type', { ...query, type: null }] as [string, SearchQuery]] : []),
        ...(query.since !== null || query.before !== null ? [['the date', { ...query, since: null, before: null }] as [string, SearchQuery]] : []),
        ...(query.handle !== null && handleResolves ? [['the handle', { ...query, handle: null }] as [string, SearchQuery]] : []),
    ];
    const opens = narrowing.filter(([, without]) => kindsInScope(without, handleResolves).length > 0).map(([w]) => w);
    const held = opens.length > 0 ? opens : narrowing.map(([w]) => w);
    const remove = held.length <= 1 ? (held[0] ?? 'a token') : `${held.slice(0, -1).join(', ')} or ${held[held.length - 1]}`;
    return `No records match these filters. Remove ${remove} to widen the search.`;
}

/** A row's why as its line reads (27j): "Starts the name; yours, changed in the last 30 days." */
export const whyWords = (why: string): string => {
    const t = why.trim();
    if (t === '') return '';
    return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`;
};
