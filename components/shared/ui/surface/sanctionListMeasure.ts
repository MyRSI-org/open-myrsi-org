/**
 * The SanctionList's words, pure (no React, so SanctionList.tsx exports a component only). ONE list for a People Ops
 * finding and a court's judgment, split as the court's (Government 24t): what the app does when the finding is recorded,
 * and what it recommends to somebody who must act. Each line says its consequence in words, drawn before anyone chooses
 * it. The split follows what the writer does (lib/db/hrCases.ts findingItems, lib/db/sanctions.ts): a rank demotion
 * applies only for a decider who holds the rank permission, else it is owed; a transfer lands on the unit leads; removal
 * from the org always goes to the ban flow.
 */

export type SanctionSplit = 'applies' | 'recommends';

/** One line of the list: a sanction kind, which side of the split it sits on, and its words. */
export interface SanctionLineWords {
    /** The line's key (unique in the list); the finding's own lines use the kind. */
    key: string;
    /** The sanction kind (lib/sanctions.ts SANCTION_KINDS); the court passes its own kinds as extra lines. */
    kind: string;
    split: SanctionSplit;
    label: string;
    /** What happens, said before the click. */
    consequence: string;
    /** A FontAwesome token, decorative. */
    icon: string;
}

/** The kinds a line hides while Finances is off (a fine, and the court's refund of one). */
export const FINANCE_SANCTION_KINDS: readonly string[] = Object.freeze(['fine', 'fine_refund']);
/** The kinds a line hides while Government is off (the writer refuses a removal from office then). */
export const GOVERNMENT_SANCTION_LINE_KINDS: readonly string[] = Object.freeze(['seat_removal', 'order_revoke', 'election_void', 'reseat']);

export interface HrSanctionLineOptions {
    /** The decider holds the rank permission (admin:user:update): a demotion applies; without it, it is owed. */
    rankApplies: boolean;
}

/** People Ops' seven lines (lib/sanctions.ts HR_SANCTION_KINDS), in the order 24t draws them. */
export function hrSanctionLines(o: HrSanctionLineOptions): SanctionLineWords[] {
    return [
        { key: 'conduct', kind: 'conduct', split: 'applies', icon: 'fa-file-pen', label: 'An entry on the conduct record', consequence: "Written to their record with this finding's reason." },
        { key: 'seat_removal', kind: 'seat_removal', split: 'applies', icon: 'fa-chair', label: 'Removal from an office', consequence: 'A title-only seat ends now. A seat with a power goes to the Government desk.' },
        { key: 'fine', kind: 'fine', split: 'applies', icon: 'fa-coins', label: 'A sum owed to the treasury', consequence: 'A pending entry an officer confirms when it is paid. The app never moves aUEC.' },
        { key: 'suspension', kind: 'suspension', split: 'applies', icon: 'fa-hand', label: 'Suspension of a privilege', consequence: 'Kit issue, marketplace listing or hull loans, for 1 to 90 days. It ends by itself.' },
        o.rankApplies
            ? { key: 'rank_demotion', kind: 'rank_demotion', split: 'applies', icon: 'fa-arrow-down', label: 'Demotion in rank', consequence: 'Their rank moves down when you record this.' }
            : { key: 'rank_demotion', kind: 'rank_demotion', split: 'recommends', icon: 'fa-arrow-down', label: 'Demotion in rank', consequence: 'Rank changes are not yours. It lands as owed work for those who make them.' },
        { key: 'unit_transfer', kind: 'unit_transfer', split: 'recommends', icon: 'fa-people-arrows', label: 'Transfer out of a unit', consequence: 'A transfer opens for the unit leads to answer.' },
        { key: 'org_removal', kind: 'org_removal', split: 'recommends', icon: 'fa-user-slash', label: 'Removal from the org', consequence: 'Goes to the ban flow as owed work. Never carried out here.' },
    ];
}

export interface ShownLineOptions {
    /** Finances is on (absent: on). Off hides every fine line. */
    finances?: boolean;
    /** Government is on (absent: on). Off hides every Government line. */
    government?: boolean;
}

/** The lines drawn: a module that is off takes its lines with it (hidden, never greyed). */
export function shownSanctionLines<L extends { kind: string }>(lines: readonly L[], o: ShownLineOptions = {}): L[] {
    return lines.filter((l) => !(o.finances === false && FINANCE_SANCTION_KINDS.includes(l.kind))
        && !(o.government === false && GOVERNMENT_SANCTION_LINE_KINDS.includes(l.kind)));
}

/** What the recommendations column says under its lines (24t: tracked, not filed and forgotten). */
export const RECOMMENDS_NOTE = 'Each one lands as owed work on its desk and stays there until someone carries it out or refuses it with a reason.';
