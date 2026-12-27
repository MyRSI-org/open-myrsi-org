// What the screens read of alliances on myrsi.org. Import-free, so the browser and the server read one set of shapes.

/** What we share with an org there. */
export interface AllyChannels { reports: boolean; warrants: boolean; bulletins: boolean; places: boolean; operations: boolean }
export interface AllyLinks { rsi?: string; discord?: string; web?: string; focus?: string[] }

/** Beside what every partner has (lib/link/types.ts): how an alliance on myrsi.org stands. */
export interface AllyOf {
    asked: 'us' | 'them' | null;
    message: string | null;
    /** Nothing is sent until somebody who signs for the org resumes it. */
    held: 'restored' | 'key' | 'copies' | 'doubt' | 'state' | 'other_side' | null;
    /** An act of ours has not reached myrsi.org yet. */
    waiting: boolean;
    ended: string | null;
    places: boolean;
    theirs: { reports: boolean; advisories: boolean; bulletins: boolean; places: boolean; operations: boolean; upTo: number; levels: Array<{ n: number; name: string }> } | null;
    links: AllyLinks;
    unread: number;
    /** More stands than one list holds: only the newest go. */
    cut: boolean;
}

/** An org on myrsi.org that takes requests. */
export interface FoundOrg { id: string; name: string; description: string | null; focus: string[]; recruitment: string | null; members: number | null; rsi: string | null; discord: string | null; web: string | null }

/** Alliances on myrsi.org as a whole: for the page of partners and the card in Admin, Connections. */
export interface AllyDesk {
    /** `update`: the database lacks update-16.1.sql. `link`: this server is not connected to myrsi.org. */
    state: 'on' | 'off' | 'update' | 'link';
    takesRequests: boolean;
    /** Why nothing passes just now: a word of theirs, or null. */
    paused: string | null;
    failures: number;
    lastOkAt: string | null;
    /** Active alliances, and requests that wait on either side. */
    live: number;
    held: number;
}

export interface AllyMessage { id: string; ours: boolean; by: string; body: string; at: string; sent: 'yes' | 'waiting' | 'refused' | null }
export interface AllyNote { id: number; by: string; body: string; at: string; mine: boolean }
