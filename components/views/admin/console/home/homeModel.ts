/**
 * The console home's words, as pure functions of `console_home` — what each needs-a-human row says and
 * where it goes, and which figures an area card carries. The page draws them; tests pin them.
 *
 * Copy: short and plain; a figure only where it justifies opening the area, never a zero for a failed
 * read, never a tier or an owner.
 */
import type { ConsoleAreaFacts, NeedsHumanItem } from '../../../../../types';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';
import type { OwedTileTone } from '../../../../shared/ui/surface/OwedRow';
import { daysSince, grouped, membersWord, pageLabel, PAGE_DRESS } from '../shell/consoleNav';

export interface NeedsRow {
    key: string;
    icon: string;
    tone: OwedTileTone;
    title: string;
    detail: string;
    /** The open control's word (OwedRow's CTA). */
    cta: string;
    /** The CTA filled in the accent: the one row to take first. */
    hot: boolean;
    /** Where the row goes; the page draws no control when the viewer cannot open it. */
    page: ConsolePageId;
    item?: string;
    /** When it started waiting (for the header's "Oldest has been waiting …"), when the server says. */
    since: string | null;
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** A day and month in the viewer's words ("14 Oct"). */
export function shortDate(iso: string, timeZone?: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '·';
    try {
        return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', ...(timeZone ? { timeZone } : {}) }).format(d);
    } catch {
        return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(d);
    }
}

export function needsRow(item: NeedsHumanItem, nowMs: number, timeZone?: string): NeedsRow {
    switch (item.kind) {
        case 'over_capacity':
            return {
                key: item.kind,
                icon: 'fa-users-viewfinder',
                tone: 'risk',
                title: item.writesStopAt
                    ? `Over your member capacity · writes stop ${shortDate(item.writesStopAt, timeZone)}`
                    : 'Over your member capacity · the org is read-only',
                detail: `${grouped(item.members)} of ${grouped(item.limit)} members. Remove members.`,
                cta: 'Review',
                hot: true,
                page: 'platform.capacity',
                since: null,
            };
        case 'ban_appeals': {
            const days = daysSince(item.oldestAt, nowMs);
            return {
                key: item.kind,
                icon: 'fa-scale-balanced',
                tone: 'warn',
                title: `${grouped(item.count)} ${plural(item.count, 'ban appeal', 'ban appeals')} waiting on a decision`,
                detail: days === null
                    ? "They're locked out until someone answers."
                    : days === 0
                        ? "The oldest came in today. They're locked out until someone answers."
                        : `The oldest has waited ${days === 1 ? '1 day' : `${grouped(days)} days`}. They're locked out until someone answers.`,
                cta: 'Review',
                hot: false,
                page: 'people.bans',
                since: item.oldestAt,
            };
        }
        case 'zero_holder_permissions':
            return {
                key: item.kind,
                icon: 'fa-key',
                tone: 'warn',
                title: `${grouped(item.count)} ${plural(item.count, 'permission nobody holds', 'permissions nobody holds')}`,
                detail: 'Nobody can do what they allow until a permission set has them.',
                cta: 'Review',
                hot: false,
                page: 'people.sets',
                since: null,
            };
        case 'terms_unpublished':
            return {
                key: item.kind,
                icon: 'fa-scroll',
                tone: 'info',
                title: "Your terms of service aren't published",
                detail: item.clients > 0
                    ? `${grouped(item.clients)} ${plural(item.clients, 'client has', 'clients have')} no terms to read.`
                    : 'Clients have no terms to read.',
                cta: 'Write',
                hot: false,
                page: 'public.legal',
                since: null,
            };
        case 'setup':
            return {
                key: item.kind,
                icon: 'fa-list-check',
                tone: 'accent',
                title: `Finish setting up · ${grouped(item.answered)} of ${grouped(item.total)} answered`,
                detail: 'Nothing here is urgent. Take as long as you like.',
                cta: 'Continue',
                hot: false,
                page: 'home',
                item: 'setup',
                since: null,
            };
    }
}

/** The header's right side: how long the oldest timed row has waited ("Oldest has been waiting 4 days"). */
export function oldestWaiting(rows: readonly NeedsRow[], nowMs: number): string | null {
    let oldest: number | null = null;
    for (const r of rows) {
        const d = daysSince(r.since, nowMs);
        if (d !== null && (oldest === null || d > oldest)) oldest = d;
    }
    if (oldest === null) return null;
    return oldest === 0 ? 'Oldest has been waiting since today' : `Oldest has been waiting ${oldest === 1 ? '1 day' : `${grouped(oldest)} days`}`;
}

export type FigureTone = 'ink' | 'ok' | 'warn' | 'risk';

/** One line of an area card: a big number and its words — or, without a number, a short sentence in the tone. */
export interface Figure {
    key: string;
    value?: string;
    words: string;
    tone: FigureTone;
}

/** People: the member count against capacity, then the faults — unassigned members, appeals. */
export function peopleFigures(f: ConsoleAreaFacts['people']): Figure[] {
    const out: Figure[] = [];
    if (typeof f.members === 'number') {
        out.push(typeof f.limit === 'number'
            ? { key: 'members', value: grouped(f.members), words: `of ${grouped(f.limit)} members`, tone: 'ink' }
            : { key: 'members', value: grouped(f.members), words: f.members === 1 ? 'member' : 'members', tone: 'ink' });
    }
    if (typeof f.membersNoUnit === 'number' && f.membersNoUnit > 0) {
        out.push({ key: 'noUnit', value: grouped(f.membersNoUnit), words: f.membersNoUnit === 1 ? 'member has no unit' : 'members have no unit', tone: 'warn' });
    }
    if (typeof f.appealsWaiting === 'number' && f.appealsWaiting > 0) {
        out.push({ key: 'appeals', value: grouped(f.appealsWaiting), words: f.appealsWaiting === 1 ? 'appeal waiting' : 'appeals waiting', tone: 'risk' });
    }
    return out;
}

/** Structure: faults only — "17 units" is decoration, "1 empty unit" is a reason to open it. */
export function structureFigures(f: ConsoleAreaFacts['structure']): Figure[] {
    const out: Figure[] = [];
    if (typeof f.emptyUnits === 'number' && f.emptyUnits > 0) {
        out.push({ key: 'emptyUnits', value: grouped(f.emptyUnits), words: f.emptyUnits === 1 ? 'unit with nobody in it' : 'units with nobody in them', tone: 'warn' });
    }
    if (typeof f.vacantPositions === 'number' && f.vacantPositions > 0) {
        out.push({ key: 'vacant', value: grouped(f.vacantPositions), words: f.vacantPositions === 1 ? 'position nobody holds' : 'positions nobody holds', tone: 'warn' });
    }
    if (typeof f.setsWithOneHolder === 'number' && f.setsWithOneHolder > 0) {
        out.push({ key: 'oneHolder', value: grouped(f.setsWithOneHolder), words: f.setsWithOneHolder === 1 ? 'permission set with one holder' : 'permission sets with one holder', tone: 'warn' });
    }
    return out;
}

/** Modules: what the org runs, a fact (1b's "2/4 optional modules on"). */
export const modulesFigures = (f: ConsoleAreaFacts['modules']): Figure[] =>
    typeof f.on === 'number' && typeof f.of === 'number'
        ? [{ key: 'on', value: `${grouped(f.on)}/${grouped(f.of)}`, words: 'modules on', tone: 'ink' }]
        : [];

/** Connections: one word per service the viewer opens (health in words, never colour alone). */
export interface ServiceLine { key: string; icon: string; name: string; word: string; tone: 'ok' | 'mute' | 'warn' }

export function connectionLines(f: ConsoleAreaFacts['connections']): ServiceLine[] {
    const out: ServiceLine[] = [];
    // MyRSI's own trouble first, named as its page; drawn only while a notice is open (or the read failed), so the
    // card's quiet line is never shown over an incident.
    if (f.openIncidents === null) out.push({ key: 'status', icon: PAGE_DRESS['connections.status'].icon, name: pageLabel('connections.status'), word: 'Could not check', tone: 'mute' });
    else if (typeof f.openIncidents === 'number' && f.openIncidents > 0) out.push({ key: 'status', icon: PAGE_DRESS['connections.status'].icon, name: pageLabel('connections.status'), word: f.openIncidents === 1 ? '1 incident' : `${grouped(f.openIncidents)} incidents`, tone: 'warn' });
    if (f.discord !== undefined) out.push({ key: 'discord', icon: 'fa-discord', name: 'Discord', word: f.discord === 'set_up' ? 'Set up' : 'Not set up', tone: f.discord === 'set_up' ? 'ok' : 'mute' });
    if (f.radio !== undefined) out.push({ key: 'radio', icon: 'fa-walkie-talkie', name: 'Radio', word: f.radio === 'set_up' ? 'Set up' : 'Not set up', tone: f.radio === 'set_up' ? 'ok' : 'mute' });
    if (f.ai !== undefined) out.push({ key: 'ai', icon: 'fa-microchip', name: 'AI', word: f.ai === 'own_key' ? 'Own key' : 'Not set up', tone: f.ai === 'own_key' ? 'ok' : 'mute' });
    // Named and drawn as its page (Feeds and keys), as the Connections index card is.
    if (f.intelFeeds !== undefined) out.push({ key: 'intel', icon: PAGE_DRESS['connections.intel'].icon, name: pageLabel('connections.intel'), word: f.intelFeeds === 0 ? 'None' : `${grouped(f.intelFeeds)} trusted`, tone: f.intelFeeds > 0 ? 'ok' : 'mute' });
    return out;
}

/** Public face: three states, each said in words beside its dot. */
export interface FaceLine { key: string; words: string; tone: 'ok' | 'warn' | 'mute' }

export function publicLines(f: ConsoleAreaFacts['public']): FaceLine[] {
    const out: FaceLine[] = [];
    if (f.pageLive !== undefined) out.push({ key: 'page', words: f.pageLive ? 'Public page live' : 'Public page off', tone: f.pageLive ? 'ok' : 'mute' });
    if (f.customTheme !== undefined) out.push({ key: 'theme', words: f.customTheme ? 'Custom theme on' : 'Default theme', tone: f.customTheme ? 'ok' : 'mute' });
    if (f.termsPublished !== undefined) out.push({ key: 'terms', words: f.termsPublished ? 'Terms published' : 'Terms not published', tone: f.termsPublished ? 'ok' : 'warn' });
    return out;
}

/** The home's subline for a capacity reader: "412 of 500 members · 38 clients". */
export function countsLine(c: { members: number; limit: number | null; clients: number }): string {
    const members = c.limit === null ? membersWord(c.members) : `${grouped(c.members)} of ${grouped(c.limit)} members`;
    return `${members} · ${grouped(c.clients)} ${c.clients === 1 ? 'client' : 'clients'}`;
}

// ── Health check ─────────────────────────────────────────────────────

/** One line of `admin:db:check` as the dialog lands it (lib/db/system.ts HealthCheckRow; a status it does not know is kept). */
export interface HealthRow { check: string; status: string; count: number | null; action?: string }

/**
 * A line's word. Only `OK` is "Healthy": a check the server could not run (`UNKNOWN`) — or a status this console does
 * not know — is "Couldn't check", never a pass.
 */
export function healthWord(status: string): string {
    if (status === 'OK') return 'Healthy';
    if (status === 'WARNING') return 'Needs you';
    if (status === 'ERROR') return 'Failed';
    return 'Couldn\'t check';
}

/**
 * The dialog's summary: the worst word first (Failed, Needs you, Couldn't check), "Healthy" only when every line
 * passed — never while one could not run, and never for an empty list (that is a check that did not run at all).
 */
export function healthSummary(rows: readonly HealthRow[]): { word: string; sentence: string; couldNotRun: number } | null {
    if (rows.length === 0) return null;
    const n = rows.length;
    const of = (word: string) => rows.filter((r) => healthWord(r.status) === word).length;
    const failed = of('Failed');
    const needs = of('Needs you');
    const couldNotRun = of('Couldn\'t check');
    if (failed === 0 && needs === 0 && couldNotRun === 0) return { word: 'Healthy', sentence: `All ${n} checks passed.`, couldNotRun };
    const parts = [
        needs > 0 ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : null,
        failed > 0 ? `${failed} failed` : null,
        couldNotRun > 0 ? `${couldNotRun} couldn’t run` : null,
    ].filter((p): p is string => p !== null);
    const said = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
    const word = failed > 0 ? 'Failed' : needs > 0 ? 'Needs you' : 'Couldn\'t check';
    return { word, sentence: `Of ${n} checks, ${said}.`, couldNotRun };
}
