/**
 * What's working in the Admin console: what whoever runs the org can do about each part while it is not normal. Fixed words per
 * part (the five capability rows of lib/capabilityStatus.ts), never the server's: the row's own sentence says what still works,
 * this says what to do and what to tell members. Pure: no React, so the page and its tests read one table.
 *
 * Which line a row gets, first match wins:
 *   - NORMAL: none.
 *   - Voice on Star Comms alone: MyRSI doesn't check it, so the advice is about the org's own server.
 *   - A live incident or degraded notice on the row: the part's trouble line (the trouble is ours; nothing to set up).
 *   - A line the org itself can fix (the emergency channel gone, no bot): that fix.
 *   - Otherwise by state: NOT SET UP its set-up line, COULD NOT CHECK its could-not-check line, the rest its trouble line.
 */
import type { CapabilityKey, CapabilityLineKind, CapabilityRow } from '../../../../../lib/capabilityStatus';
import type { PlatformNotice } from '../../../../../types';

export interface PartRemedy {
    /** NOT WORKING, DEGRADED, PARTLY, FROZEN, ASK: what to do tonight and what to tell members. */
    readonly trouble: string;
    /** COULD NOT CHECK. */
    readonly unchecked: string;
    /** NOT SET UP, on the three voice rows only (the other two never read it). */
    readonly notSetUp: string | null;
}

export const PART_REMEDIES: Readonly<Record<CapabilityKey, PartRemedy>> = Object.freeze({
    voice: {
        trouble: "Move tonight's talk to your org's own comms, such as a Discord voice channel, and tell members where to meet.",
        unchecked: "Check the voice server under Connections › Radio. Until it answers, move talk to your org's own comms.",
        notSetUp: 'To talk in MyRSI, set up a voice server under Connections › Radio.',
    },
    presence: {
        trouble: "Tell members the board's net lists may be wrong for now, and ask who is on a net over voice.",
        unchecked: "Treat the board's net lists as a guess until we can check again, and ask on voice.",
        notSetUp: 'The board shows who is on a net once voice is set up under Connections › Radio.',
    },
    moves: {
        trouble: 'Ask members to change net themselves, and say on voice where each one should be.',
        unchecked: 'Ask members to change net themselves until we can check again.',
        notSetUp: 'Moving people between nets needs voice, set up under Connections › Radio.',
    },
    eam: {
        trouble: 'Emergency messages still reach anyone with MyRSI open. Put urgent calls out on Discord or voice too, and ask members to keep MyRSI open.',
        unchecked: 'A send may fail right now. Put urgent calls out on Discord or voice, and try the message again in a few minutes.',
        notSetUp: null,
    },
    rest: {
        trouble: 'Ask members to hold off saving changes, and to note anything urgent outside MyRSI until saving is back.',
        unchecked: 'If pages stop loading, the trouble is on our side. Try again in a few minutes.',
        notSetUp: null,
    },
});

/** Voice on Star Comms alone: MyRSI doesn't check it. */
export const STAR_COMMS_REMEDY = "MyRSI doesn't check Star Comms. If it fails, tell members where to meet instead.";

/** Lines the org itself can put right, each with its fix. */
export const LINE_REMEDIES: Readonly<Partial<Record<CapabilityLineKind, string>>> = Object.freeze({
    eam_discord_gone: 'Choose a new emergency channel under Connections › Discord.',
    eam_discord_no_bot: 'To post emergency messages to Discord too, turn the bot on under Connections › Discord.',
});

const hasNotice = (row: CapabilityRow): boolean => row.lines.some((l) => l.kind === 'notice');

/** What to do about one row, or null when there is nothing to do (NORMAL, or a state its part has no words for). */
export function remedyFor(row: CapabilityRow): string | null {
    if (row.state === 'normal') return null;
    const part = PART_REMEDIES[row.key];
    if (row.lines.some((l) => l.kind === 'starcomms_only')) return STAR_COMMS_REMEDY;
    if (!hasNotice(row)) {
        for (const l of row.lines) {
            const fix = l.kind === 'notice' ? undefined : LINE_REMEDIES[l.kind];
            if (fix) return fix;
        }
    }
    if (row.state === 'not_set_up') return part.notSetUp;
    if (row.state === 'unchecked') return part.unchecked;
    return part.trouble;
}

/** The incident and degraded notices still open for this org, from the slot's own projection. */
export function openIncidents(notices: readonly unknown[] | null | undefined, nowMs: number): PlatformNotice[] {
    if (!Array.isArray(notices)) return [];
    return notices.filter((n): n is PlatformNotice => {
        if (n === null || typeof n !== 'object') return false;
        const x = n as Partial<PlatformNotice>;
        if (typeof x.id !== 'string' || (x.kind !== 'incident' && x.kind !== 'degraded')) return false;
        // A tab left open keeps its last projection: an expiry that has passed retires the line, as it retires the band.
        const expires = typeof x.expiresAt === 'string' ? Date.parse(x.expiresAt) : NaN;
        return !(Number.isFinite(expires) && expires <= nowMs);
    });
}

/**
 * The open notice a row's words came from: the server puts a notice's title on every row it takes, so the title names it. Null
 * when the row carries no notice, or its notice is no longer open here.
 */
export function incidentOfRow(row: CapabilityRow, open: readonly PlatformNotice[]): PlatformNotice | null {
    for (const l of row.lines) {
        if (l.kind !== 'notice') continue;
        const hit = open.find((n) => n.title.trim() === l.title.trim());
        if (hit) return hit;
    }
    return null;
}
