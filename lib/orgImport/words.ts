// What the import says. The database words its own refusals (db/sql/import.sql); everything else a person can read is here.
import { LIMITS, LISTS, TABLES } from './rulings.js';
import type { CountLine, LossLine } from './state.js';

export const WORDS = {
    file: 'This is not a current myrsi.org export, or the file was changed or cut off. Export your org again at manage.myrsi.org.',
    newer: 'This file is from a newer MyRSI version. Update your server first.',
    unsealed: 'This file has no seal. Export your org again at manage.myrsi.org.',
    noKey: 'This release cannot import an org yet. Update your server first.',
    parts: 'The upload was damaged. Choose the file again.',
    text: 'This file contains a character the database cannot store. Export your org again at manage.myrsi.org.',
    gone: 'The import is closed. Run the query in Supabase again.',
    reloading: 'Supabase is still loading the change. Try again in a few seconds.',
    writing: 'The database was busy. Try again.',
    tooLong: 'The database timed out after five minutes. Try again.',
    full: 'The database is full or read-only. Check your Supabase project.',
    silent: 'No answer from the database. Try again.',
    unexpected: 'Unexpected database error. Details are in the server log.',
    again: 'Check the file again before importing.',
    noFile: 'Upload incomplete. Choose the file again.',
    address: "The address doesn't match. Type it exactly as shown.",
    notYou: 'Confirm that this is the right file: you were not a member of this org.',
    ticks: 'The list of people has changed. Check the file again.',
    checking: 'A file is being checked.',
    running: 'An import is running.',
    stopped: 'The server stopped during the import. Nothing was changed. Choose the file again.',
    lost: 'The database stopped responding. Nothing was changed. Choose the file again.',
    unready: 'Import not started. Nothing was changed. Try again.',
    pictures: "Couldn't store the pictures. Nothing was changed. Try again.",
    pictureStore: "Couldn't store a picture. Try again.",
    pictureRoom: "The pictures exceed this server's storage limit. Raise MEDIA_MAX_STORAGE_BYTES and restart.",
} as const;
/** What everybody else reads while it runs. */
export const CLOSED_WORDS = 'This org is being imported from myrsi.org.';

/** Said for every import, whatever the file: a line only for some would say that there was something. */
export const NEVER_LEAVES = 'Sealed cases, statements of closed hearings and classified advisories never leave myrsi.org.';
/** What no export holds, by the names of the menu. Written by hand. */
export const STAYS: readonly string[] = Object.freeze([
    NEVER_LEAVES,
    'Members: reputation, away spells, access requests, time zone and date format, notification settings, Home layout, hidden profile text',
    'Government: office grants',
    'Operations and Events: Maybe and Can\'t RSVPs, event RSVPs, repeat rules, award nominations, alerts, allied guests, operations of allies',
    'Logistics: unit kit requests, supply requests, allied requests, bookings',
    'Wiki and Academy: drafts, helpful marks, path progress, lesson notes, course reviews',
    'Intelligence: assessments (rebuilt here), change history, watched subjects',
    'Alliances and Marketplace: alliances, blocked orgs, invite codes, diplomacy, contracts, ratings, offers',
    'Duty and Comms: shifts, watches, emergency messages, comms log',
    'Discord settings, voice keys, API keys, audit log, lifted bans, ban appeals, report pictures',
]);

const said = (table: string): string => (Object.hasOwn(TABLES, table) ? TABLES[table as keyof typeof TABLES].is : 'records');
const THING: Readonly<Record<string, string>> = {
    platform_ships: 'ship', platform_locations: 'place', marketplace_categories: 'category', quartermaster_catalog: 'item', warehouse_platform_commodities: 'commodity',
};
const REPAIRS: Readonly<Record<string, readonly [string, string]>> = {
    election_reason: ['elections', 'missing reason filled in'],
    old_words: ['elections, motions and logs', 'v15 values removed'],
    term_end: ['office holders', 'term end before its start removed'],
    verdict_note: ['course results', 'missing note filled in'],
    long_text: ['operation logs', 'cut to 2,000 characters'],
    same_handle: ['members', 'RSI handle no longer verified, as another member has it'],
    same_source: ['intelligence reports and advisories', 'duplicate source ID removed'],
    second_request: ['requests', 'cancelled, as the client had another one open'],
    second_application: ['job applications', 'duplicates merged'],
    same_level: ['kit levels', 'duplicates removed'],
};

/** The database's codes (`left` of its check and its run) as lines. Alike lines are one. */
export function lossLines(codes: Readonly<Record<string, number>>): LossLine[] {
    const lines = new Map<string, LossLine>();
    for (const [code, n] of Object.entries(codes)) {
        const at = code.indexOf(':');
        const kind = at === -1 ? code : code.slice(0, at), rest = at === -1 ? '' : code.slice(at + 1), table = rest.split('.')[0];
        let l: Omit<LossLine, 'n'>;
        if (kind === 'list') {
            const rule = Object.hasOwn(LISTS, rest) ? LISTS[rest] : { list: 'platform_ships', missing: 'empty' as const };
            l = { what: said(table), why: `${THING[rule.list] ?? 'entry'} missing on this server`, out: rule.missing === 'leave' };
        } else if (kind === 'repair') {
            const [what, why] = REPAIRS[rest] ?? ['records', 'changed to fit this version'];
            l = { what, why, out: rest === 'second_application' || rest === 'same_level' };
        } else if (kind === 'retired_right') l = { what: 'permissions', why: 'no longer used', out: true };
        else if (kind === 'picture') l = { what: 'pictures', why: 'missing or damaged', out: true };
        else if (kind === 'there') l = { what: said(rest), why: 'belongs to another org', out: true };
        else if (kind === 'table') l = { what: said(rest), why: 'set up again here', out: true };
        else if (kind === 'leave') l = { what: said(table), why: 'linked record missing', out: true };
        else if (kind === 'circle') l = { what: said(table), why: 'circular parent removed', out: false };
        else l = { what: said(table), why: 'link to a missing record removed', out: false };
        const key = `${l.what}|${l.why}`, was = lines.get(key);
        if (was) was.n += n; else lines.set(key, { n, ...l });
    }
    return [...lines.values()].sort((a, b) => Number(b.out) - Number(a.out) || b.n - a.n);
}

/** Counts by table, in the order of the lists. */
export const countLines = (counts: Readonly<Record<string, number>>): CountLine[] =>
    Object.keys(TABLES).filter((t) => (counts[t] ?? 0) > 0).map((table) => ({ table, what: said(table), n: counts[table] }));

const people = (n: number): string => (n === 1 ? '1 person has' : `${n} people have`);
const others = (n: number): string => (n === 1 ? '1 other person keeps' : `${n} other people keep`);
/** From this age on the page says what an old file does. The same 30 days as the check of the connection to myrsi.org. */
export const OLD_DAYS = 30;
/** The lines of the check that only some files need. */
export function noteLines(c: { days: number; early: number; banned: boolean; suspended: boolean; memberLoses: number; clientChanges: boolean; settingsLeft: number; clearances: number; offices: number }): string[] {
    return [
        c.days > OLD_DAYS ? `This file is ${c.days} days old. People who left or were removed since then will be back.` : null,
        c.early > 0 ? `${people(c.early)} already signed in and must sign in again.` : null,
        c.banned ? 'You are banned in this file. The ban is not imported.' : null,
        c.suspended ? 'You are suspended in this file. The suspension is lifted.' : null,
        c.memberLoses > 0 ? `The Member role loses ${c.memberLoses === 1 ? '1 sensitive permission' : `${c.memberLoses} sensitive permissions`}.` : null,
        c.clientChanges ? 'The Client role gets the default permissions.' : null,
        c.clearances > 0 ? `${others(c.clearances)} a clearance.` : null,
        c.offices > 0 ? `${others(c.offices)} a government office.` : null,
        c.settingsLeft > 0 ? `${c.settingsLeft === 1 ? '1 setting' : `${c.settingsLeft} settings`} of myrsi.org not used here.` : null,
    ].filter((x): x is string => x !== null);
}
/** A request, with its history and its crew. Anybody who signs in may send one, and the Admin can delete it. */
const REQUEST_TABLES: readonly string[] = ['service_requests', 'status_history', 'request_responders'];
/** As the database says it at the check: at most six kinds of things. `tables`: those that hold something. */
export const usedWords = (members: number, tables: readonly string[]): string => {
    if (members <= 1 && tables.length > 0 && tables.every((t) => REQUEST_TABLES.includes(t))) return 'This server has requests. Answer and delete them, then import the org.';
    const kinds = [...(members > 1 ? [`${members} members`] : []), ...new Set(tables.map(said))];
    return `This server is already in use: ${[...kinds.slice(0, 6), ...(kinds.length > 6 ? ['other records'] : [])].join(', ')}. An org can only be imported into a new server.`;
};
/** As the database says it at the check, for a header that says it all. */
export const oldWords = (days: number): string => `This file is ${days} days old. A file can be imported for ${LIMITS.days} days. Export your org again at manage.myrsi.org.`;
