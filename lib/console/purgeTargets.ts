/**
 * Deleting old records — the five things an org can purge, and what each takes with it.
 *
 * The purge is the console's one irreversible bulk act, so everything about it is fixed HERE and the server applies
 * exactly this: which rows of which table are eligible (`rule` and `dateColumns`, applied by lib/db/purge.ts's one
 * filter per target), what goes with each row (`cascade`, counted before the confirm, and `alsoGoes`, said) and what
 * stays, and the noun the typed phrase carries.
 *
 * Every foreign key into a purged table is listed; a cascade (`cascade` or `alsoGoes`), a link that is cleared
 * (`unlinked`) or a NO ACTION key no eligible row is ever named by (`neverReached`, which would refuse the delete
 * rather than lose a link).
 *
 * DATED BY THE LAST THING THAT HAPPENED TO IT: a row is old only when EVERY date it carries in `dateColumns` is before
 * the cut-off — a request by when it closed, an operation by when it concluded, its debrief closed and it was settled,
 * an application by when it was decided. A record closed minutes ago is never "older than 30 days" because it was
 * filed long before.
 *
 * Bounded twice: the age window is one of PURGE_WINDOWS_DAYS (never "0 days", the hole the old prune had), and a
 * request is purged only once it is CLOSED — an open request is never a purge candidate.
 *
 * Pure: the server's purge, the Data & maintenance page and the tests read the same rows.
 */

/** The five targets, in the order the page draws them (1n). */
export const PURGE_TARGET_IDS = ['operations', 'requests', 'warrants', 'intel', 'applications'] as const;
export type PurgeTargetId = typeof PURGE_TARGET_IDS[number];

/** "Older than": the only windows (the list is fixed). */
export const PURGE_WINDOWS_DAYS = [30, 90, 180, 365, 730] as const;
export type PurgeWindowDays = typeof PURGE_WINDOWS_DAYS[number];

/** The most records one purge deletes; a larger one is refused before anything goes (choose an older cut-off). */
export const PURGE_MAX_ROWS = 20_000;

export interface PurgeChild {
    /** The table whose rows go with each purged row (ON DELETE CASCADE). */
    readonly table: string;
    /** Its key onto the purged row — or, with `via`, onto the `via` row. */
    readonly column: string;
    /** Plural words for those rows. */
    readonly words: string;
    /** It hangs off a cascaded row rather than the purged one: `via.table`'s rows, keyed by `via.column` onto the purged row. */
    readonly via?: { readonly table: string; readonly column: string };
}

/** A key into the purged table that is cleared, not followed (ON DELETE SET NULL): the row stays, unlinked. */
export interface PurgeUnlinked {
    readonly table: string;
    readonly column: string;
}

/**
 * A key into the purged table that never names an eligible row, so the purge never reaches it. It is NO ACTION: a row
 * that ever did would refuse the delete (nothing goes) rather than lose its link.
 */
export interface PurgeNeverReached {
    readonly table: string;
    readonly column: string;
    /** Why no eligible row is ever named. */
    readonly why: string;
}

export interface PurgeTarget {
    readonly id: PurgeTargetId;
    /** The chip on the page. */
    readonly label: string;
    /** The phrase's noun, upper case: PURGE {count} {noun}. */
    readonly noun: string;
    /** What one row is called in "THIS WILL DELETE 1,847 …". */
    readonly rowWords: string;
    /** The table purged. */
    readonly table: string;
    /**
     * The dates the age window reads: a row is eligible only when every one of them it carries is before the cut-off.
     * The first is never null; the rest are read only when set.
     */
    readonly dateColumns: readonly [string, ...string[]];
    /** Which rows are eligible, in words (the filter in lib/db/purge.ts is this, as code). */
    readonly rule: string;
    /** Which date makes a row old, in words ("Older than 90 days" — {datedBy}). */
    readonly datedBy: string;
    /** What goes with each row, counted before the confirm. */
    readonly cascade: readonly PurgeChild[];
    /** What else goes with each row, said but not counted. */
    readonly alsoGoes: readonly PurgeChild[];
    /** The rows that keep their place and lose their link to a purged row (`survives` says them). */
    readonly unlinked: readonly PurgeUnlinked[];
    /** The keys no eligible row is ever named by (none for most targets). */
    readonly neverReached?: readonly PurgeNeverReached[];
    /** What stays, in words. */
    readonly survives: readonly string[];
    /** The id-less realtime event that tells open screens their list changed. */
    readonly event: string;
}

const t = (x: PurgeTarget): PurgeTarget => Object.freeze({
    ...x,
    dateColumns: Object.freeze([...x.dateColumns]) as unknown as PurgeTarget['dateColumns'],
    cascade: Object.freeze([...x.cascade]),
    alsoGoes: Object.freeze([...x.alsoGoes]),
    unlinked: Object.freeze([...x.unlinked]),
    neverReached: Object.freeze([...(x.neverReached ?? [])]),
    survives: Object.freeze([...x.survives]),
});

const opChild = (table: string, words: string): PurgeChild => ({ table, column: 'operation_id', words });

/**
 * What stays of the closed advisories, or the old intel reports, for a runner the purge judges, said beside the
 * target's own `survives` only to them. An intel:manage runner clears every one, so nothing is kept from them.
 */
export const ADVISORIES_BEYOND_RUNNER_KEPT = 'Advisories above your clearance, or under a caveat you do not hold, are kept';
export const REPORTS_BEYOND_RUNNER_KEPT = 'Reports above your clearance, or under a caveat you do not hold, are kept';
/** A decision record is the request board's (its readers alone read one): a runner off the board keeps them, intel:manage too. */
export const DECISIONS_OFF_BOARD_KEPT = 'Decisions from the request board are kept';

export const PURGE_TARGETS: readonly PurgeTarget[] = Object.freeze([
    t({
        id: 'operations',
        label: 'Concluded ops',
        noun: 'OPS',
        rowWords: 'operation records, and everything attached to them',
        table: 'operations',
        // Concluding stamps settle_ready_at (010) and active_end_time; the debrief window and a settlement come after.
        dateColumns: ['created_at', 'updated_at', 'scheduled_end', 'active_end_time', 'settle_ready_at', 'debrief_locks_at', 'settled_at'],
        // An op the commander closed but the treasury has not settled is kept while it carries money. One
        // concluded before v16 can never be settled, so it goes as the old prune let it.
        rule: 'Concluded operations that are settled, carry no money, or were concluded before v16 (those can never be settled)',
        datedBy: 'by the last date on them: concluded, debrief closed, settled or last changed',
        cascade: [
            opChild('operation_participants', 'crew places, RSVPs and attendance marks'),
            opChild('operation_slot_assignments', 'seat assignments'),
            opChild('operation_aar_entries', 'debrief entries and action items'),
            opChild('operation_log_entries', 'op log entries, take and cost lines included'),
        ],
        alsoGoes: [
            opChild('operation_phases', 'phases'),
            opChild('operation_schedule_entries', 'schedule entries'),
            opChild('operation_tasks', 'tasks'),
            opChild('operation_command_nodes', 'command roles'),
            opChild('operation_board_elements', 'board items'),
            opChild('operation_logistics', 'logistics lines'),
            opChild('operation_locations', 'locations'),
            opChild('operation_ship_slots', 'ship slots'),
            opChild('operation_seat_events', 'the seat log'),
            opChild('operation_limiting_markers', 'marker tags'),
            opChild('operation_alerts', 'alerts'),
            opChild('operation_reminders', 'reminders'),
            opChild('operation_allied_orgs', "allied-org links · a joint operation leaves the allies' lists too"),
            opChild('operation_federated_orgs', "invited partners · a joint operation leaves the partners' lists too"),
            opChild('operation_allied_participants', "the partners' answers"),
            opChild('operation_grants', 'run grants'),
            opChild('operation_intents', "Maybe and Can't answers"),
            // An org-pair key (organization_id, operation_id), CASCADE.
            opChild('operation_award_nominations', 'award nominations'),
            // An org-pair key (organization_id, operation_id), CASCADE.
            opChild('operation_guest_certifications', 'guest certificate picks'),
            opChild('comms_nets', 'voice net settings'),
            { table: 'comms_net_access', column: 'net_id', words: 'voice net access lists', via: { table: 'comms_nets', column: 'operation_id' } },
            // The bot (049): who is in that net's Discord channel right now, and the lines the debrief keeps.
            { table: 'comms_discord_voice', column: 'net_id', words: 'people shown in its Discord channel', via: { table: 'comms_nets', column: 'operation_id' } },
            opChild('operation_comms_record', 'the comms record'),
        ],
        unlinked: [
            { table: 'treasury_ledger_entries', column: 'operation_uuid' },
            { table: 'quartermaster_issuances', column: 'operation_uuid' },
            { table: 'service_requests', column: 'operation_id' },
            { table: 'eam_messages', column: 'operation_id' },
            // A hull's history line that names the operation keeps its line ("Flown on"), unlinked.
            { table: 'fleet_hull_events', column: 'operation_id' },
            // A diagram drawn as an operation's order of battle stays a diagram; a repair keeps its job. Both org-pair
            // keys SET NULL (operation_id).
            { table: 'fleet_diagrams', column: 'operation_id' },
            { table: 'fleet_repairs', column: 'operation_id' },
            // An award stays on the member's record, unlinked; its stamped value stands.
            { table: 'user_commendations', column: 'operation_uuid' },
            // A unit's kit ask that named it, an org-pair key SET NULL (operation_uuid).
            { table: 'qm_unit_asks', column: 'operation_uuid' },
            // The bot (049): a comms log line keeps its 90 days, unlinked.
            { table: 'comms_log', column: 'operation_id' },
        ],
        survives: [
            'Treasury entries are kept, unlinked from the operation. Payouts settled through the treasury included',
            'On an operation concluded before v16, payout shares and paid marks sit on its crew list, so they go with it',
            'Commendations are kept · they are separate records',
            'Requests, store issuances, unit kit asks and emergency messages linked to them are kept, unlinked',
            "A ship's history keeps its lines about them, unlinked",
            'Diagrams drawn for them and repairs that name them are kept, unlinked',
            'Comms log lines about them are kept for their 90 days, unlinked',
        ],
        event: 'operation_update',
    }),
    t({
        id: 'requests',
        label: 'Service requests',
        noun: 'REQUESTS',
        rowWords: 'closed service requests',
        table: 'service_requests',
        dateColumns: ['created_at', 'updated_at', 'closed_at'],
        rule: 'Closed requests only. Completed, failed or stood down. An open request, or one that earned aUEC, is never deleted',
        datedBy: 'by when they closed',
        cascade: [
            { table: 'status_history', column: 'request_id', words: 'status updates and notes' },
            { table: 'request_responders', column: 'request_id', words: 'responder records' },
        ],
        alsoGoes: [
            { table: 'comms_nets', column: 'request_id', words: 'voice net settings' },
            { table: 'comms_net_access', column: 'net_id', words: 'voice net access lists', via: { table: 'comms_nets', column: 'request_id' } },
            { table: 'comms_discord_voice', column: 'net_id', words: 'people shown in its Discord channel', via: { table: 'comms_nets', column: 'request_id' } },
        ],
        // An intelligence record filed on a request (a decision, an encounter) keeps its line, unlinked. The bot
        // (049): a comms log line keeps its 90 days, unlinked.
        unlinked: [{ table: 'intel_reports', column: 'request_id' }, { table: 'comms_log', column: 'request_id' }],
        survives: [
            'A completed request that earned aUEC is kept',
            'Clients and members are kept; their records no longer list these requests',
            'Intelligence records about them are kept, unlinked',
            'Comms log lines about them are kept for their 90 days, unlinked',
            'Operations they were attached to are kept',
        ],
        event: 'request_update',
    }),
    t({
        id: 'warrants',
        label: 'Closed advisories',
        noun: 'ADVISORIES',
        rowWords: 'rescinded or claimed advisories',
        table: 'warrants',
        dateColumns: ['updated_at', 'created_at'],
        rule: 'Rescinded advisories, and those claimed in v15',
        datedBy: 'by when they last changed',
        cascade: [
            { table: 'warrant_notes', column: 'warrant_id', words: 'notes on them' },
            // An advisory's caveats go with it.
            { table: 'warrant_limiting_markers', column: 'warrant_id', words: 'caveats on them' },
        ],
        alsoGoes: [],
        unlinked: [],
        // A judged runner is also told ADVISORIES_BEYOND_RUNNER_KEPT (previewPurge), never an intel:manage one.
        survives: [
            'Intel reports filed from them are kept',
        ],
        // Advisories are Intelligence's records; warrant_update is retired.
        event: 'intel_update',
    }),
    t({
        id: 'intel',
        label: 'Intel reports',
        noun: 'REPORTS',
        rowWords: 'intel reports',
        table: 'intel_reports',
        dateColumns: ['created_at'],
        rule: 'Intel reports',
        datedBy: 'by when they were filed',
        cascade: [
            { table: 'intel_report_limiting_markers', column: 'report_id', words: 'marker tags on them' },
            // An officer's questions to a record's filer go with the record.
            { table: 'intel_report_questions', column: 'report_id', words: 'questions to their filers' },
        ],
        alsoGoes: [],
        unlinked: [],
        // A judged runner is also told REPORTS_BEYOND_RUNNER_KEPT (previewPurge), never an intel:manage one.
        survives: [
            'Advisories and bulletins are kept · they are separate records',
            'Reports still waiting for review are kept',
        ],
        event: 'intel_update',
    }),
    t({
        id: 'applications',
        label: 'Rejected applications',
        noun: 'APPLICATIONS',
        rowWords: 'rejected or withdrawn applications',
        table: 'hr_applications',
        // The case table now holds every People Ops case; only an APPLICATION declined or withdrawn is eligible
        // (lib/db/purge.ts). A conduct, vetting, transfer or ban-appeal case is evidence and is never purged.
        dateColumns: ['updated_at', 'created_at', 'decided_at'],
        rule: 'Rejected or withdrawn applications only',
        datedBy: 'by when they were decided (their last change)',
        cascade: [
            { table: 'hr_application_logs', column: 'application_id', words: 'case log entries' },
            { table: 'hr_interviews', column: 'application_id', words: 'interviews' },
            { table: 'hr_case_access', column: 'case_id', words: 'access list rows' },
        ],
        alsoGoes: [
            { table: 'hr_interview_panel', column: 'interview_id', words: 'interview panels', via: { table: 'hr_interviews', column: 'application_id' } },
            { table: 'hr_interview_responses', column: 'interview_id', words: 'interview scorecards', via: { table: 'hr_interviews', column: 'application_id' } },
            { table: 'hr_case_glass', column: 'case_id', words: 'break-glass lines' },
            { table: 'hr_case_overrides', column: 'case_id', words: 'recusal overrides' },
            { table: 'hr_onboarding_tracks', column: 'case_id', words: 'onboarding tracks' },
            { table: 'hr_onboarding_ticks', column: 'track_id', words: 'onboarding ticks', via: { table: 'hr_onboarding_tracks', column: 'case_id' } },
            { table: 'sanction_actions', column: 'hr_case_id', words: 'sanction rows' },
        ],
        unlinked: [
            { table: 'conduct_records', column: 'case_id' },
            { table: 'hr_transfer_requests', column: 'case_id' },
            { table: 'organization_ban_appeals', column: 'case_id' },
            { table: 'sanction_actions', column: 'transfer_case_id' },
        ],
        // A court case names the People Ops conduct case it was referred from, never an application.
        neverReached: [
            { table: 'government_cases', column: 'hr_case_id', why: 'A court case is referred from a conduct case, never an application' },
        ],
        survives: [
            'The applicants keep their accounts and their membership',
        ],
        event: 'hr_update',
    }),
]);

const TARGET_BY_ID: ReadonlyMap<string, PurgeTarget> = new Map(PURGE_TARGETS.map((x) => [x.id, x]));

export const isPurgeTargetId = (v: unknown): v is PurgeTargetId => typeof v === 'string' && TARGET_BY_ID.has(v);
export const isPurgeWindow = (v: unknown): v is PurgeWindowDays =>
    typeof v === 'number' && (PURGE_WINDOWS_DAYS as readonly number[]).includes(v);

export function purgeTarget(id: PurgeTargetId): PurgeTarget {
    const x = TARGET_BY_ID.get(id);
    if (!x) throw new Error(`purgeTarget: ${id} is not a purge target`);
    return x;
}

/** The phrase to type: PURGE {count, digits only} {noun}. */
export const purgePhrase = (id: PurgeTargetId, count: number): string => `PURGE ${count} ${purgeTarget(id).noun}`;

/** The cut-off for an age window at `nowMs`: rows dated strictly before it are eligible. */
export const purgeCutoff = (olderThanDays: PurgeWindowDays, nowMs: number): string =>
    new Date(nowMs - olderThanDays * 24 * 60 * 60 * 1000).toISOString();

/**
 * Does the typed phrase confirm THIS count? Exact, after trimming the ends — case and the number included, so a
 * screen that counted fewer cannot confirm more.
 */
export const phraseConfirms = (typed: unknown, id: PurgeTargetId, count: number): boolean =>
    typeof typed === 'string' && typed.trim() === purgePhrase(id, count);
