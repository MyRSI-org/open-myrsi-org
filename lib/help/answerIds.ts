// Help and feedback: the 41 answers as data, with no words. Import-free: the server and the browser both read it. An id is stored as text
// (wiki_pages.help_answers, help_answer_marks.answer_id, support_threads.help_answer_id, at most HELP_ANSWER_ID_MAX), so it is a build
// constant: never rename one. tests/helpAnswerIds.test.ts holds each permission to the catalogue, each screen to lib/navManifest.ts and
// each module to lib/modules.ts.

/** The hub's six bands, in the order it draws them. */
export const HELP_ANSWER_BANDS = ['getting-set-up', 'work-coming-in', 'my-record', 'running-an-operation', 'running-the-org', 'trade-money-and-kit'] as const;
export type HelpAnswerBand = (typeof HELP_ANSWER_BANDS)[number];

export const HELP_ANSWER_BAND_COUNTS: Readonly<Record<HelpAnswerBand, number>> = {
    'getting-set-up': 6,
    'work-coming-in': 9,
    'my-record': 7,
    'running-an-operation': 6,
    'running-the-org': 8,
    'trade-money-and-kit': 5,
};

/** Who the answer is for: every viewer (Getting set up), a Client, or a member. */
export type HelpAnswerAudience = 'everyone' | 'client' | 'member';

export interface HelpAnswerEntry {
    readonly id: string;
    readonly band: HelpAnswerBand;
    /** The view keys (lib/navManifest.ts) whose help panel offers it, the first being where its link goes. */
    readonly screens: readonly string[];
    /**
     * The one permission the job needs; null where no single one does (units-ranks-positions; hold-an-election-or-pass-a-law; a
     * seat) or none is needed.
     */
    readonly permission: string | null;
    /** The module (lib/modules.ts) whose switch leaves it out; null where no switch reaches it. */
    readonly module: string | null;
    readonly audience: HelpAnswerAudience;
}

const answer = (id: string, band: HelpAnswerBand, screens: readonly string[], permission: string | null, module: string | null, audience: HelpAnswerAudience = 'member'): HelpAnswerEntry =>
    ({ id, band, screens, permission, module, audience });

const SET_UP: HelpAnswerBand = 'getting-set-up';
const WORK: HelpAnswerBand = 'work-coming-in';
const RECORD: HelpAnswerBand = 'my-record';
const OPERATION: HelpAnswerBand = 'running-an-operation';
const ORG: HelpAnswerBand = 'running-the-org';
const TRADE: HelpAnswerBand = 'trade-money-and-kit';

/** A plain typed array, never a deep `as const` (critic 11: it would weigh on the checker). */
export const HELP_ANSWER_ENTRIES: readonly HelpAnswerEntry[] = [
    answer('install-the-app', SET_UP, ['dashboard', 'me', 'account'], null, null, 'everyone'),
    answer('alerts-when-closed', SET_UP, ['me', 'account'], null, null, 'everyone'),
    answer('fix-stopped-pushes', SET_UP, ['me', 'account'], null, null, 'everyone'),
    answer('choose-what-reaches-me', SET_UP, ['me', 'account'], null, null, 'everyone'),
    answer('push-to-talk-controller', SET_UP, ['me', 'account', 'radio-control'], null, null, 'everyone'),
    answer('link-rsi-handle', SET_UP, ['me', 'account'], null, null, 'everyone'),

    answer('raise-a-request', WORK, ['requests', 'dashboard'], null, null, 'client'),
    answer('why-no-another-request', WORK, ['requests'], null, null, 'client'),
    answer('go-on-duty', WORK, ['dashboard', 'dispatch'], 'user:toggle_duty', null),
    answer('take-a-job-with-a-team', WORK, ['dispatch', 'request-detail'], 'request:dispatch', null),
    answer('close-a-job-and-debrief', WORK, ['request-detail', 'requests'], 'request:complete', null),
    answer('send-an-emergency-message', WORK, ['broadcasts'], 'admin:broadcast:eam', null),
    answer('join-a-net', WORK, ['radio-control'], null, null),
    answer('warn-about-someone', WORK, ['intel'], 'intel:create', 'intel'),
    answer('log-a-sighting-or-record', WORK, ['intel'], 'intel:create', 'intel'),

    answer('ask-for-higher-clearance', RECORD, ['me'], null, 'hr'),
    answer('apply-for-a-posting', RECORD, ['people-ops', 'me'], 'hr:view', 'hr'),
    answer('move-to-another-unit', RECORD, ['me', 'org-chart'], null, 'hr'),
    answer('get-off-probation', RECORD, ['me', 'people-ops'], null, 'hr'),
    answer('training-and-sign-off', RECORD, ['academy', 'me'], 'academy:view', 'academy'),
    answer('history-awards-conduct', RECORD, ['me'], null, null),
    answer('appeal-a-decision-or-ban', RECORD, ['me', 'government'], null, null),

    answer('plan-an-operation', OPERATION, ['operations'], 'operations:create', 'operations'),
    answer('bring-my-ship', OPERATION, ['operation-detail', 'operations'], 'fleet:manage_own', 'operations'),
    answer('split-the-payout', OPERATION, ['operation-detail'], 'operations:manage', 'operations'),
    answer('reopen-a-closed-operation', OPERATION, ['operation-detail'], 'operations:manage', 'operations'),
    answer('fly-a-joint-operation', OPERATION, ['operations', 'alliances'], 'operations:create', 'operations'),
    answer('start-from-a-template', OPERATION, ['operations'], 'operations:create', 'operations'),

    answer('give-a-permission', ORG, ['admin'], 'admin:config:roles', null),
    answer('units-ranks-positions', ORG, ['admin', 'org-chart'], null, null),
    answer('turn-a-module-on-or-off', ORG, ['admin'], 'admin:config:features', null),
    answer('connect-discord', ORG, ['admin'], 'admin:config:discord', null),
    answer('ban-and-lift-a-ban', ORG, ['admin'], 'admin:user:ban', null),
    answer('answer-member-reports', ORG, ['admin'], 'support:triage', null),
    answer('pin-a-house-rule', ORG, ['wiki'], 'wiki:edit_page', 'wiki'),
    answer('hold-an-election-or-pass-a-law', ORG, ['government'], null, 'government'),

    answer('pay-someone-or-log-money', TRADE, ['finances'], 'finance:manage', 'finances'),
    answer('check-the-treasury', TRADE, ['finances'], 'finance:manage', 'finances'),
    answer('ask-the-quartermaster', TRADE, ['quartermaster'], 'qm:request', 'quartermaster'),
    answer('list-on-the-marketplace', TRADE, ['marketplace'], 'marketplace:list', 'marketplace'),
    answer('lend-or-book-a-ship', TRADE, ['fleet'], 'fleet:manage_own', 'fleet'),
];

export const HELP_ANSWER_IDS: readonly string[] = HELP_ANSWER_ENTRIES.map((a) => a.id);

const KNOWN = new Set(HELP_ANSWER_IDS);

/** Is this a real answer id? */
export const isHelpAnswerId = (v: unknown): v is string => typeof v === 'string' && KNOWN.has(v);
