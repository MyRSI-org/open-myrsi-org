/**
 * The motion record's pure half: how `gov_motion` lands (only in its own shape), the passage of two (raised, then the
 * vote), what the turnout line says, and which verbs this viewer has. A SECRET motion carries no tally until its vote
 * concluded and never the viewer's choice (the server strips both): nothing here can show one. Every verb is read from the
 * viewer's permissions and LIVE seats (never `user.role`); the server decides again. No React.
 */
import type { GovMotionRecord } from '../../../../lib/governmentReads';
import type { StepRailStep } from '../../../shared/ui/surface/StepRail';
import { MOTION_CLOSE_DEFAULT_HOURS, MOTION_CLOSE_MAX_HOURS, MOTION_CLOSE_MIN_HOURS } from '../../../../lib/governmentClock';

export function landMotionRecord(raw: unknown, id: string): GovMotionRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Partial<GovMotionRecord>;
    const m = r.motion;
    if (!m || typeof m !== 'object' || String(m.id) !== id || typeof m.title !== 'string' || typeof m.status !== 'string') return null;
    if (!Array.isArray(m.restrictedOffices) || !Array.isArray(m.restrictedToOfficeIds)) return null;
    if (!r.me || typeof r.me.hasVoted !== 'boolean') return null;
    if (r.voted !== null && r.voted !== undefined && r.voted.state !== 'ok' && r.voted.state !== 'unavailable') return null;
    // A secret motion never lands a choice or a running tally, whatever a response carried (belt to the server's braces).
    if (m.isSecretBallot === true) {
        const me = { hasVoted: r.me.hasVoted };
        const tally = m.status === 'Passed' || m.status === 'Failed' ? m.tally ?? null : null;
        return { ...r, motion: { ...m, tally }, me, voted: r.voted ?? null } as GovMotionRecord;
    }
    return { ...r, voted: r.voted ?? null } as GovMotionRecord;
}

/**
 * The motion's status as a word the vocabulary carries: the server's 'Open' (raised, not yet put to the vote) reads
 * Raised everywhere a member sees it (the chip, the quick row, the passage); every other status is its own word.
 */
export const motionStatusWord = (status: string): string => (status === 'Open' ? 'Raised' : status);

/**
 * The motion's passage: raised, then the vote, then its result (a failed one in its own hue). The turnout ("5 of 7 have
 * voted") is said ONCE, in the box under the question, never again on the rail. A motion its mover withdrew ends in
 * that word, quiet: it never went to the vote.
 */
export function motionPassage(record: GovMotionRecord): { steps: StepRailStep[]; current: string; done?: string[] } {
    const m = record.motion;
    const decided = m.status === 'Passed' || m.status === 'Failed';
    const withdrawn = m.status === 'Withdrawn';
    const steps: StepRailStep[] = [
        { key: 'Open', label: 'Raised' },
        { key: 'Voting', label: decided || withdrawn ? m.status : 'Vote', ...(m.status === 'Failed' ? { tone: 'risk' as const } : withdrawn ? { tone: 'mute' as const } : {}) },
    ];
    if (decided || withdrawn) return { steps, current: '', done: ['Open', 'Voting'] };
    return { steps, current: m.status === 'Voting' ? 'Voting' : 'Open' };
}

/** "5 of 7 have voted" (the electorate unread: "5 have voted"); null when it is not counted. */
export function turnoutWords(record: GovMotionRecord): string | null {
    if (record.voted?.state !== 'ok') return null;
    const { count, of } = record.voted.data;
    return of !== null ? `${count} of ${of} have voted` : `${count} ${count === 1 ? 'has' : 'have'} voted`;
}

/** Who may vote, in words: "Assembly seats only", or every member who takes part. */
export function eligibleWords(record: GovMotionRecord): string {
    const offices = record.motion.restrictedOffices;
    if (offices.length === 0) return 'Every member who takes part';
    if (offices.length === 1) return `${offices[0].name} only`;
    return `${offices.slice(0, -1).map((o) => o.name).join(', ')} and ${offices[offices.length - 1].name} only`;
}

export const VOTE_HOURS: readonly number[] = [1, 6, 12, 24, 48, 72].filter((h) => h >= MOTION_CLOSE_MIN_HOURS && h <= MOTION_CLOSE_MAX_HOURS);
export const DEFAULT_VOTE_HOURS = MOTION_CLOSE_DEFAULT_HOURS;
export const hoursWords = (h: number): string => (h === 1 ? '1 hour' : `${h} hours`);

export interface MotionVerbs {
    /** gov:manage: open the vote (with its length), conclude it, cancel it. */
    openVote: boolean;
    conclude: boolean;
    cancel: boolean;
    /** The member who raised it, before voting opens: withdraw it (gov:withdraw_motion). */
    withdraw: boolean;
    /** gov:participate, in a restricted office's live seat when it is restricted, while the vote is open and before its close. */
    vote: boolean;
    /** The seat the vote is cast as (a restricted motion), for the "Your vote · Assembly seat 2" line. */
    voteAs: string | null;
}

export function motionVerbs(
    record: GovMotionRecord,
    viewer: { id: number | null | undefined; canManage: boolean; canParticipate: boolean; liveOfficeIds: readonly number[] },
    nowMs: number,
): MotionVerbs {
    const m = record.motion;
    const open = m.status === 'Open';
    const voting = m.status === 'Voting';
    const closed = voting && m.closesAt !== null && !(Date.parse(m.closesAt) > nowMs);
    const restricted = m.restrictedToOfficeIds;
    const seat = restricted.length > 0 ? m.restrictedOffices.find((o) => viewer.liveOfficeIds.includes(o.id)) ?? null : null;
    const eligible = viewer.canParticipate && (restricted.length === 0 || seat !== null);
    return {
        openVote: viewer.canManage && open,
        conclude: viewer.canManage && voting,
        cancel: viewer.canManage && (open || voting),
        withdraw: open && viewer.id != null && m.createdBy?.id === viewer.id,
        vote: voting && !closed && eligible && !record.me.hasVoted,
        voteAs: seat ? seat.name : null,
    };
}
