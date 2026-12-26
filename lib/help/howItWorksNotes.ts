// Which module's "How it works" note the help panel draws under a screen's answers. Import-free. The notes are the v15 field
// manual's cards, words as they stood (components/help/HowItWorks.tsx); a screen of no module has none.

export const HOW_IT_WORKS_NOTES = [
    'install', 'staff-home', 'dispatch', 'operations', 'radio', 'intel', 'personnel', 'academy', 'government',
    'alliances', 'trade', 'logistics', 'wiki', 'notifications', 'admin', 'week',
] as const;
export type HowItWorksNote = (typeof HOW_IT_WORKS_NOTES)[number];

// A key matches a view of that name or one that starts with it and a hyphen, so a module's list (`operations`) needs its own
// key beside its records' (`operation-detail`). tests/howItWorksNotes.test.ts walks every sidebar and off-sidebar view, and
// every record a place lights (its alsoActive) reads that place's card.
const BY_PREFIX: ReadonlyArray<readonly [string, HowItWorksNote]> = [
    ['dispatch', 'dispatch'],
    ['operations', 'operations'],
    ['operation', 'operations'],
    ['event', 'operations'],
    ['radio-control', 'radio'],
    ['comms-log', 'radio'],
    ['intel', 'intel'],
    ['warrants', 'intel'],
    ['org-chart', 'personnel'],
    ['roster', 'personnel'],
    ['people-ops', 'personnel'],
    // The old People Ops addresses (lib/addressable.ts LEGACY_HR_CASE_VIEWS) light People Ops, so they read its card.
    ['hr', 'personnel'],
    ['applicant-detail', 'personnel'],
    ['security-vetting', 'personnel'],
    ['internal-transfer-detail', 'personnel'],
    ['internal-job-detail', 'personnel'],
    ['case-file', 'personnel'],
    ['member-record', 'personnel'],
    ['unit-detail', 'personnel'],
    ['me', 'personnel'],
    ['academy', 'academy'],
    ['government', 'government'],
    ['justice', 'government'],
    ['alliances', 'alliances'],
    ['alliance', 'alliances'],
    ['marketplace', 'trade'],
    ['finances', 'trade'],
    ['fleet', 'logistics'],
    ['quartermaster', 'logistics'],
    ['warehouse', 'logistics'],
    ['logistics', 'logistics'],
    ['blueprints', 'logistics'],
    ['wiki', 'wiki'],
    ['search', 'wiki'],
    ['external-tools', 'wiki'],
    ['account', 'notifications'],
    ['profile', 'notifications'],
    ['broadcasts', 'admin'],
    ['admin', 'admin'],
    // The week reads every module's dated rows, so it has a card of its own (never a Client's, CLIENT_NOTES).
    ['week', 'week'],
];

/** The note for a screen: a member's Home and requests read the staff cards. A Client's read none. */
export function noteForView(view: string, isClient: boolean): HowItWorksNote | null {
    if (view === 'dashboard') return isClient ? null : 'staff-home';
    if (view === 'requests' || view === 'request-detail') return isClient ? null : 'dispatch';
    for (const [prefix, note] of BY_PREFIX) {
        if (view === prefix || view.startsWith(`${prefix}-`)) return note;
    }
    return null;
}

/** What a note's gate reads: the same facts the v15 card read (the module switches, Government's own, the console's gate). */
export interface NoteGate {
    /** The system Client ROLE ID (an unplaced Client role reads as a Client), never the role's name or what it holds. */
    readonly isClient: boolean;
    readonly moduleOn: (key: string) => boolean;
    readonly governmentsEnabled: boolean;
    readonly canOpenConsole: boolean;
    /** The Marketplace is open to this viewer: the module, and for a Client its client_visible switch (marketplaceOnForViewer). */
    readonly marketplaceOpen: boolean;
}

/** The only cards a Client reads: the app and its alerts, notifications. Their requests are answers. */
const CLIENT_NOTES: ReadonlySet<HowItWorksNote> = new Set<HowItWorksNote>(['install', 'notifications']);

/** Whether the note is drawn at all (components/help/HowItWorks.tsx draws each card under the same gate). */
export function noteOn(note: HowItWorksNote, g: NoteGate): boolean {
    // A Client reads the Client topics and the Marketplace while it is open to them, never the member manual.
    if (g.isClient) return CLIENT_NOTES.has(note) || (note === 'trade' && g.marketplaceOpen);
    switch (note) {
        case 'academy': return g.moduleOn('academy');
        case 'government': return g.governmentsEnabled;
        case 'alliances': return g.moduleOn('alliances') && !g.isClient;
        case 'trade': return g.moduleOn('marketplace') || (g.moduleOn('finances') && !g.isClient);
        case 'logistics': return !g.isClient && (g.moduleOn('fleet') || g.moduleOn('quartermaster') || g.moduleOn('warehouse') || g.moduleOn('blueprints'));
        case 'admin': return g.canOpenConsole;
        default: return true;
    }
}
