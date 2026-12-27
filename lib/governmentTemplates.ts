/**
 * The founding list and the restructure plan built from it.
 *
 * Seven shapes plus Custom. Each keeps the office names of its nearest v15 template: Single leader (elected) from Pirate
 * code, Council (elected) from Republic, Council (appointed) from Corporate board, Two-chamber from Westminster,
 * Meritocratic from Technocracy, Constitutional from Monarchy; Direct democracy is new (no legislature: motions are open
 * to every member). The Military junta left the list (Custom still builds one); an existing government keeps its type and
 * its label (GOVERNMENT_TYPE_LABELS keeps every v15 type).
 *
 * An office here names NO permission: an office grants nothing until an owner attaches powers. The seat flags ARE the
 * authority (lib/db/government/seatAuthority.ts), so each template gives its head of the executive the power to issue
 * orders (v15's data had no such flag, and from v16 nobody could issue one without it).
 *
 * Pure (no database): the server builds the plan here and hands it to `gov_restructure`; a client never sends one.
 * tests/govRestructure.test.ts holds every plan to 022's bounds.
 */

export type GovernmentTemplateId =
    | 'single_leader' | 'council_elected' | 'council_appointed' | 'two_chamber'
    | 'direct_democracy' | 'meritocratic' | 'constitutional' | 'custom';

export type TemplateFill = 'Appointed' | 'Elected' | 'Hereditary' | 'Merit';
export type TemplateBranchType = 'Executive' | 'Legislative' | 'Judicial' | 'Custom';

export interface TemplateOffice {
    name: string;
    fillMethod: TemplateFill;
    termLengthDays?: number;
    maxHolders: number;
    icon: string;
    canProposeLegislation?: boolean;
    canVoteLegislation?: boolean;
    canVetoLegislation?: boolean;
    canCallElections?: boolean;
    canIssueOrders?: boolean;
}

export interface TemplateBranch {
    name: string;
    branchType: TemplateBranchType;
    icon: string;
    offices: TemplateOffice[];
}

export interface GovernmentTemplate {
    id: GovernmentTemplateId;
    /** The card's name. */
    label: string;
    /** What the choice decides, in one or two sentences. */
    decides: string;
    icon: string;
    /** The government's name and description when this template FOUNDS one (a restructure keeps the org's own). */
    name: string;
    description: string;
    /** The sections a new government shows; null = all six. A restructure adopts them only when asked. */
    tabs: readonly string[] | null;
    branches: TemplateBranch[];
}

export const GOVERNMENT_TEMPLATES: readonly GovernmentTemplate[] = Object.freeze([
    {
        id: 'single_leader',
        label: 'Single leader (elected)',
        decides: 'One elected leader calls elections, issues orders and can veto. An elected quartermaster votes the crew\'s bills into force.',
        icon: 'fa-solid fa-skull-crossbones',
        name: 'The Crew',
        description: 'A captain elected by the crew, with a quartermaster who keeps the code.',
        tabs: null,
        branches: [{
            name: 'The Crew', branchType: 'Executive', icon: 'fa-solid fa-skull-crossbones',
            offices: [
                { name: 'Captain', fillMethod: 'Elected', termLengthDays: 60, maxHolders: 1, icon: 'fa-solid fa-skull-crossbones', canCallElections: true, canVetoLegislation: true, canIssueOrders: true },
                { name: 'Quartermaster', fillMethod: 'Elected', termLengthDays: 60, maxHolders: 1, icon: 'fa-solid fa-coins', canProposeLegislation: true, canVoteLegislation: true },
                { name: 'First Mate', fillMethod: 'Appointed', maxHolders: 1, icon: 'fa-solid fa-anchor' },
            ],
        }],
    },
    {
        id: 'council_elected',
        label: 'Council (elected)',
        decides: 'Members elect a president and a senate. The senate proposes and passes bills; the president can veto, issues orders and calls elections.',
        icon: 'fa-solid fa-landmark-dome',
        name: 'Republic',
        description: 'An elected executive, an elected senate and an appointed judiciary.',
        tabs: null,
        branches: [
            {
                name: 'Executive', branchType: 'Executive', icon: 'fa-solid fa-landmark-dome',
                offices: [
                    { name: 'President', fillMethod: 'Elected', termLengthDays: 90, maxHolders: 1, icon: 'fa-solid fa-star', canVetoLegislation: true, canCallElections: true, canIssueOrders: true },
                    { name: 'Vice President', fillMethod: 'Elected', termLengthDays: 90, maxHolders: 1, icon: 'fa-solid fa-star-half-stroke' },
                ],
            },
            {
                name: 'Senate', branchType: 'Legislative', icon: 'fa-solid fa-landmark',
                offices: [
                    { name: 'Senator', fillMethod: 'Elected', termLengthDays: 120, maxHolders: 10, icon: 'fa-solid fa-scroll', canProposeLegislation: true, canVoteLegislation: true },
                ],
            },
            {
                name: 'Judiciary', branchType: 'Judicial', icon: 'fa-solid fa-gavel',
                offices: [
                    { name: 'Chief Justice', fillMethod: 'Appointed', maxHolders: 1, icon: 'fa-solid fa-scale-balanced' },
                ],
            },
        ],
    },
    {
        id: 'council_appointed',
        label: 'Council (appointed)',
        decides: 'An administrator appoints a chief executive and a board. The board proposes and passes bills; the chief executive can veto and issues orders.',
        icon: 'fa-solid fa-building',
        name: 'Corporate Board',
        description: 'An appointed chief executive and an appointed board of directors.',
        tabs: null,
        branches: [
            {
                name: 'Executive', branchType: 'Executive', icon: 'fa-solid fa-building',
                offices: [
                    { name: 'CEO', fillMethod: 'Appointed', maxHolders: 1, icon: 'fa-solid fa-crown', canVetoLegislation: true, canIssueOrders: true },
                ],
            },
            {
                name: 'Board of Directors', branchType: 'Legislative', icon: 'fa-solid fa-users-rectangle',
                offices: [
                    { name: 'Board Director', fillMethod: 'Appointed', termLengthDays: 180, maxHolders: 5, icon: 'fa-solid fa-user-tie', canProposeLegislation: true, canVoteLegislation: true },
                ],
            },
        ],
    },
    {
        id: 'two_chamber',
        label: 'Two-chamber',
        decides: 'Members elect a house and a senate; both propose and vote on bills. An elected prime minister issues orders and calls elections.',
        icon: 'fa-solid fa-landmark',
        name: 'Parliament',
        description: 'A parliament of two elected chambers and a prime minister.',
        tabs: null,
        branches: [
            {
                name: 'Executive', branchType: 'Executive', icon: 'fa-solid fa-landmark-dome',
                offices: [
                    { name: 'Prime Minister', fillMethod: 'Elected', termLengthDays: 120, maxHolders: 1, icon: 'fa-solid fa-star', canCallElections: true, canIssueOrders: true },
                    { name: 'Deputy Prime Minister', fillMethod: 'Appointed', maxHolders: 1, icon: 'fa-solid fa-star-half-stroke' },
                ],
            },
            {
                name: 'House of Representatives', branchType: 'Legislative', icon: 'fa-solid fa-landmark',
                offices: [
                    { name: 'Speaker of the House', fillMethod: 'Elected', termLengthDays: 120, maxHolders: 1, icon: 'fa-solid fa-gavel', canCallElections: true },
                    { name: 'Representative', fillMethod: 'Elected', termLengthDays: 120, maxHolders: 15, icon: 'fa-solid fa-scroll', canProposeLegislation: true, canVoteLegislation: true },
                ],
            },
            {
                name: 'Senate', branchType: 'Legislative', icon: 'fa-solid fa-building-columns',
                offices: [
                    { name: 'Senate President', fillMethod: 'Elected', termLengthDays: 180, maxHolders: 1, icon: 'fa-solid fa-gavel' },
                    { name: 'Senator', fillMethod: 'Elected', termLengthDays: 180, maxHolders: 10, icon: 'fa-solid fa-scroll', canProposeLegislation: true, canVoteLegislation: true },
                ],
            },
        ],
    },
    {
        id: 'direct_democracy',
        label: 'Direct democracy',
        decides: 'There is no legislature: every member votes on motions. An elected chair raises them, issues orders and calls elections.',
        icon: 'fa-solid fa-people-group',
        name: 'The Assembly',
        description: 'Every member votes on the motions put to the assembly.',
        tabs: ['overview', 'elections', 'motions', 'orders', 'constitution'],
        branches: [{
            name: 'The Assembly', branchType: 'Executive', icon: 'fa-solid fa-people-group',
            offices: [
                { name: 'Chair of the Assembly', fillMethod: 'Elected', termLengthDays: 30, maxHolders: 1, icon: 'fa-solid fa-gavel', canProposeLegislation: true, canCallElections: true, canIssueOrders: true },
                { name: 'Clerk', fillMethod: 'Appointed', maxHolders: 1, icon: 'fa-solid fa-feather' },
            ],
        }],
    },
    {
        id: 'meritocratic',
        label: 'Meritocratic',
        decides: 'Seats go on merit, by appointment. A director can veto, issues orders and calls elections; the council proposes and passes bills.',
        icon: 'fa-solid fa-microchip',
        name: 'Council of Experts',
        description: 'A council of members chosen for what they know.',
        tabs: null,
        branches: [{
            name: 'Council of Experts', branchType: 'Executive', icon: 'fa-solid fa-microchip',
            offices: [
                { name: 'Director', fillMethod: 'Merit', maxHolders: 1, icon: 'fa-solid fa-brain', canCallElections: true, canVetoLegislation: true, canIssueOrders: true },
                { name: 'Council Member', fillMethod: 'Merit', maxHolders: 7, icon: 'fa-solid fa-flask', canProposeLegislation: true, canVoteLegislation: true },
            ],
        }],
    },
    {
        id: 'constitutional',
        label: 'Constitutional',
        decides: 'A hereditary monarch can veto, issues orders and calls elections. An elected parliament proposes and passes bills.',
        icon: 'fa-solid fa-crown',
        name: 'The Monarchy',
        description: 'A hereditary sovereign and an elected parliament.',
        tabs: null,
        branches: [
            {
                name: 'The Crown', branchType: 'Executive', icon: 'fa-solid fa-crown',
                offices: [
                    { name: 'Monarch', fillMethod: 'Hereditary', maxHolders: 1, icon: 'fa-solid fa-crown', canVetoLegislation: true, canCallElections: true, canIssueOrders: true },
                    { name: 'Royal Advisor', fillMethod: 'Appointed', maxHolders: 2, icon: 'fa-solid fa-hat-wizard' },
                ],
            },
            {
                name: 'Parliament', branchType: 'Legislative', icon: 'fa-solid fa-landmark',
                offices: [
                    { name: 'Member of Parliament', fillMethod: 'Elected', termLengthDays: 90, maxHolders: 15, icon: 'fa-solid fa-scroll', canProposeLegislation: true, canVoteLegislation: true },
                ],
            },
        ],
    },
    {
        id: 'custom',
        label: 'Custom',
        decides: 'No branches or offices.',
        icon: 'fa-solid fa-puzzle-piece',
        name: 'Government',
        description: '',
        tabs: null,
        branches: [],
    },
] satisfies GovernmentTemplate[]);

export const GOVERNMENT_TEMPLATE_IDS: readonly GovernmentTemplateId[] = Object.freeze(GOVERNMENT_TEMPLATES.map((t) => t.id));

/** The template for an id, or null (own ids only). */
export function governmentTemplateOf(id: unknown): GovernmentTemplate | null {
    return typeof id === 'string' ? GOVERNMENT_TEMPLATES.find((t) => t.id === id) ?? null : null;
}

/**
 * The government's type in words: every v15 type kept (an existing government keeps its type) and the
 * founding list's. An unknown type reads as itself.
 */
export const GOVERNMENT_TYPE_LABELS: Readonly<Record<string, string>> = Object.freeze({
    military_junta: 'Military Junta',
    corporate_board: 'Corporate Board',
    democratic_republic: 'Democratic Republic',
    constitutional_monarchy: 'Constitutional Monarchy',
    westminster: 'Westminster Parliament',
    technocracy: 'Technocracy',
    pirate_code: 'Pirate Code',
    single_leader: 'Single leader (elected)',
    council_elected: 'Council (elected)',
    council_appointed: 'Council (appointed)',
    two_chamber: 'Two-chamber',
    direct_democracy: 'Direct democracy',
    meritocratic: 'Meritocratic',
    constitutional: 'Constitutional',
    custom: 'Custom',
});

export const governmentTypeLabel = (type: string): string =>
    Object.prototype.hasOwnProperty.call(GOVERNMENT_TYPE_LABELS, type) ? GOVERNMENT_TYPE_LABELS[type] : type;

/**
 * What v15's setup wizard wrote for an org that never named its government: the name "Government" and this description,
 * beside the type `custom`. The rows keep them (nothing stored is changed), but each only repeats the page's own title,
 * so `shownGovernment` leaves them out. An org's own words always show, and Setup edits the real stored values.
 */
const V15_DEFAULT_NAME = 'Government';
const V15_DEFAULT_DESCRIPTION = 'Custom government structure';

const ownWords = (value: string | null | undefined, stockWords: string): string | null => {
    const words = value?.trim() ?? '';
    return words === '' || words.toLowerCase() === stockWords.toLowerCase() ? null : words;
};

/** The government's name, type and description where they are READ: each null when it says nothing the title does not. */
export const shownGovernment = (g: { name?: string | null; type?: string | null; description?: string | null } | null | undefined): { name: string | null; type: string | null; description: string | null } => ({
    name: ownWords(g?.name, V15_DEFAULT_NAME),
    type: g?.type && g.type !== 'custom' ? governmentTypeLabel(g.type) : null,
    description: ownWords(g?.description, V15_DEFAULT_DESCRIPTION),
});

// ── The plan `gov_restructure` takes ───────────────────────────

export interface RestructurePlanOffice {
    name: string;
    fill_method: TemplateFill;
    term_length_days: number | null;
    max_holders: number;
    icon: string;
    sort_order: number;
    can_propose_legislation: boolean;
    can_vote_legislation: boolean;
    can_veto_legislation: boolean;
    can_call_elections: boolean;
    can_issue_orders: boolean;
}

export interface RestructurePlan {
    type: GovernmentTemplateId;
    name?: string;
    description?: string | null;
    branches: Array<{ name: string; branch_type: TemplateBranchType; icon: string; sort_order: number; positions: RestructurePlanOffice[] }>;
}

/**
 * The plan for a template. A FOUNDING plan (no government yet) carries the template's name and description; a
 * restructure keeps the org's own (022 changes the name only when the plan names one). No office names a permission:
 * 022 writes `permissions_granted = '{}'` for every new office.
 */
export function buildRestructurePlan(template: GovernmentTemplate, opts: { founding: boolean }): RestructurePlan {
    const plan: RestructurePlan = {
        type: template.id,
        branches: template.branches.map((b, bi) => ({
            name: b.name,
            branch_type: b.branchType,
            icon: b.icon,
            sort_order: (bi + 1) * 10,
            positions: b.offices.map((o, oi) => ({
                name: o.name,
                fill_method: o.fillMethod,
                term_length_days: o.termLengthDays ?? null,
                max_holders: o.maxHolders,
                icon: o.icon,
                sort_order: (oi + 1) * 10,
                can_propose_legislation: o.canProposeLegislation === true,
                can_vote_legislation: o.canVoteLegislation === true,
                can_veto_legislation: o.canVetoLegislation === true,
                can_call_elections: o.canCallElections === true,
                can_issue_orders: o.canIssueOrders === true,
            })),
        })),
    };
    if (opts.founding) {
        plan.name = template.name;
        plan.description = template.description || null;
    }
    return plan;
}

/**
 * What a restructure is compared against (the CAS): the live office ids and the live seat ids, as the preview read them.
 * Carried to the client and back as one opaque string, `v1.<offices>.<seats>` (ids joined by `-`), never a plan.
 */
export interface RestructureBase { offices: number[]; seats: number[] }

const BASE_RE = /^v1\.((?:[1-9][0-9]{0,17}(?:-[1-9][0-9]{0,17})*)?)\.((?:[1-9][0-9]{0,17}(?:-[1-9][0-9]{0,17})*)?)$/;
/** 022's own bound on each list. */
export const RESTRUCTURE_BASE_MAX = 5000;

export function formatRestructureBase(base: RestructureBase): string {
    const ids = (xs: readonly number[]) => [...new Set(xs)].sort((a, b) => a - b).join('-');
    return `v1.${ids(base.offices)}.${ids(base.seats)}`;
}

/** The base a client sent back, or null when it is not one this server wrote. */
export function parseRestructureBase(raw: unknown): RestructureBase | null {
    if (typeof raw !== 'string' || raw.length > 200_000) return null;
    const m = BASE_RE.exec(raw);
    if (!m) return null;
    const list = (s: string) => (s === '' ? [] : s.split('-').map(Number));
    const offices = list(m[1]);
    const seats = list(m[2]);
    if (offices.length > RESTRUCTURE_BASE_MAX || seats.length > RESTRUCTURE_BASE_MAX) return null;
    if (![...offices, ...seats].every((n) => Number.isSafeInteger(n) && n > 0)) return null;
    return { offices, seats };
}
