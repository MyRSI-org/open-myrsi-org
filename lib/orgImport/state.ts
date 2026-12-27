// What the import tells its card (components/open/ImportOrg.tsx). Shared with the browser, so it imports nothing.

/** What the server is doing. While it is any of these but `checking`, the site is closed. */
export type ImportStep = 'checking' | 'pictures' | 'records' | 'settling' | 'restarting';

export interface CountLine { table: string; what: string; n: number }
/** One line of what is lost or changed on the way. `out`: the records stay behind; else they come, changed. */
export interface LossLine { n: number; what: string; why: string; out: boolean }
export interface ImportOrgFacts { name: string; address: string; createdAt: string | null; exportedAt: string; members: number | null }
export interface ImportHolder { id: number; name: string; handle: string | null; role: string; clearance: string | null; left: boolean; banned: boolean; suspended: boolean }
export interface ImportCheck {
    digest: string;
    days: number;
    notes: string[];
    /** `confirm`: the importer was not a member of this org, so the run asks for `notMe: true`. */
    you: { name: string | null; confirm: boolean };
    comes: CountLine[];
    pictures: number;
    left: LossLine[];
    stays: readonly string[];
    feeds: { label: string; url: string }[];
    holders: ImportHolder[];
}
export interface ImportFile { exportId: string; org: ImportOrgFacts; parts: number; whole: boolean; checked: ImportCheck | null }
export interface ImportedOrg { name: string; address: string; exportedAt: string; at: string; by: number; byName: string | null; counts: CountLine[]; left: LossLine[] }
export interface ImportState {
    /** The functions of import.sql are in the database, until `closesAt`. */
    there: boolean;
    closesAt: string | null;
    /** This release can check a file's seal. */
    ready: boolean;
    busy: ImportStep | null;
    failed: { words: string; code: string; at: string } | null;
    imported: ImportedOrg | null;
    /** Why this server takes no import, where that is known already. */
    used: string | null;
    file: ImportFile | null;
    databaseBytes: number | null;
    /** The text to run in Supabase, when it was asked for. */
    text?: string;
}
export interface PartsTaken { after: string; parts: number; whole: boolean; exportId: string; org: ImportOrgFacts | null }

/** Parts in one request; the server refuses more. */
export const PARTS_AT_ONCE = 40;
