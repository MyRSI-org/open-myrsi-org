
/** A report's kind. billing goes straight to the platform and an org never reads it. */
export const SUPPORT_KINDS = ['bug', 'ask', 'billing'] as const;
export type SupportKind = (typeof SUPPORT_KINDS)[number];

/** A report's state. The state rail draws these; the rail's words are the screen's. */
export const SUPPORT_STATES = [
    'with_org', 'with_platform', 'answered', 'reproduced', 'fixed', 'not_a_bug', 'cant_reproduce',
    'considering', 'on_roadmap', 'shipped', 'not_planned', 'declined', 'by_email', 'closed',
] as const;
export type SupportState = (typeof SUPPORT_STATES)[number];

/** These states refuse a row with no words: somebody owes the reporter a sentence. */
export const SUPPORT_STATES_NEEDING_WORDS = ['answered', 'not_a_bug', 'not_planned', 'declined', 'by_email'] as const;

/** A decision to one of these stamps closed_at, which starts the frame's 90 days; a move back to any other clears it. */
export const SUPPORT_CLOSING_STATES = ['answered', 'fixed', 'not_a_bug', 'shipped', 'not_planned', 'declined', 'by_email', 'closed'] as const;

/** A report's suggested lane in Member reports. A billing ask has none. */
export const SUPPORT_LANES = ['ours', 'app', 'ask'] as const;
export type SupportLane = (typeof SUPPORT_LANES)[number];

/** How a report reached where it is: to its org, through the seven-day valve, or from a help answer. */
export const SUPPORT_ORIGINS = ['org', 'valve', 'help'] as const;
export type SupportOrigin = (typeof SUPPORT_ORIGINS)[number];

/** Who wrote an event on the trail. A platform or system event names no member. */
export const SUPPORT_EVENT_ACTORS = ['member', 'platform', 'system'] as const;
export type SupportEventActor = (typeof SUPPORT_EVENT_ACTORS)[number];

/** What an event on the trail records. */
export const SUPPORT_EVENT_ACTS = [
    'filed', 'witnessed', 'moved', 'merged', 'answered', 'escalated', 'endorsed', 'declined', 'valve_offered', 'went_direct',
    'asked', 'replied', 'decided', 'published', 'shipped', 'frame_deleted', 'by_email',
] as const;
export type SupportEventAct = (typeof SUPPORT_EVENT_ACTS)[number];

/** The six billing kinds (26k). */
export const SUPPORT_BILLING_KINDS = ['charge', 'plan', 'refund', 'access', 'data', 'closing'] as const;
export type SupportBillingKind = (typeof SUPPORT_BILLING_KINDS)[number];

/** A thread groups faults or asks across orgs; billing never has one. */
export const SUPPORT_THREAD_KINDS = ['fault', 'ask'] as const;
export type SupportThreadKind = (typeof SUPPORT_THREAD_KINDS)[number];

/** A thread's state: a report's, less the two that are never a platform decision on a group. */
export const SUPPORT_THREAD_STATES = [
    'with_platform', 'answered', 'reproduced', 'fixed', 'not_a_bug', 'cant_reproduce',
    'considering', 'on_roadmap', 'shipped', 'not_planned', 'declined', 'closed',
] as const;
export type SupportThreadState = (typeof SUPPORT_THREAD_STATES)[number];

/** The platform's number on an ask. */
export const SUPPORT_SIZES = ['S', 'M', 'L', 'XL'] as const;
export type SupportSize = (typeof SUPPORT_SIZES)[number];

/** The hub's two taps on an answer. */
export const HELP_ANSWER_MARKS = ['yes', 'outdated'] as const;
export type HelpAnswerMark = (typeof HELP_ANSWER_MARKS)[number];

/** Where a roadmap card came from: hand-written or published from an ask. */
export const ROADMAP_ORIGINS = ['platform', 'asked'] as const;
export type RoadmapOrigin = (typeof ROADMAP_ORIGINS)[number];

/** Voices a member has each month, UTC. */
export const SUPPORT_VOICES_PER_MONTH = 5;

export const SUPPORT_SCREEN_MAX = 60;
export const SUPPORT_WORDS_MAX = 2000;
export const SUPPORT_WHAT_INSTEAD_MAX = 1000;
export const SUPPORT_STATE_WORDS_MAX = 1000;
export const SUPPORT_QUESTION_MAX = 1000;
export const SUPPORT_ANSWER_MAX = 2000;
export const SUPPORT_EVENT_WORDS_MAX = 2000;
export const SUPPORT_FINGERPRINT_MAX = 128;
export const SUPPORT_ENVELOPE_MAX_BYTES = 8192;
export const SUPPORT_CHECKLIST_MAX_BYTES = 2048;
/** A frame after re-encode. */
export const SUPPORT_FRAME_MAX_BYTES = 409600;
export const SUPPORT_BILLING_INVOICES_MAX = 12;
export const SUPPORT_THREAD_TITLE_MAX = 140;
export const SUPPORT_BUILD_MAX = 64;
export const SUPPORT_RELEASE_LINE_MAX = 120;
export const HELP_ANSWER_ID_MAX = 40;
export const WIKI_HELP_SCREEN_MAX = 60;
export const WIKI_HELP_ANSWERS_MAX = 5;
