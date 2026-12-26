import React from 'react';
import { ServiceRequestStatus, UrgencyLevel, User } from '../../../../types';
import type { QueuedReason, RequestDoor } from '../../../../types';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { formatDateFull, timeAgo, urgencyTone, type ReadingTone } from './requestStyles';
import { requestWord } from '../../../../lib/requestStates';
import { resolveStatus, type StatusTone } from '../../../../lib/statusVocabulary';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import { cx } from '../../../shared/ui/surface/cx';
import { MemberAvatar, MemberPeek } from '../../../shared/ui/surface/MemberChip';
import { nameMark } from '../../../../lib/capture/marks';

export interface MissionLogEntry {
    status: ServiceRequestStatus;
    updatedAt: string;
    updatedBy?: User;
    note?: string | null;
    /** The client's thread carries this entry. Marked, never hidden here — the server already decided what this viewer receives. */
    clientVisible?: boolean;
    /** An entry the author just logged, shown at once while its write is out. */
    sending?: boolean;
}

interface Props {
    /** Newest first — the order the detail hands them over. */
    entries: MissionLogEntry[];
    emptyMessage?: string;
    /** The row's queued reason: the filing entry wears "Queued" beside its door, as the queue's chip does. */
    queuedReason?: QueuedReason | null;
    /** The door: the filing entry — the oldest one — says where the request came from. */
    door?: RequestDoor | null;
    /** The client's handle: the filing is theirs when no member is on the entry ("@Tala_R filed it from the PUBLIC PAGE"). */
    clientHandle?: string | null;
    /**
     * The row's urgency: the triage entry names it ("triaged it CRITICAL"). The urgency AT
     * that moment is not recorded; this is the row's — so it rides the NEWEST triage entry
     * only (the one it belongs to), and an earlier triage a re-triage superseded reads bare
     * "triaged it" rather than re-writing history with the newer word.
     */
    urgency?: UrgencyLevel | null;
    /** The surface's tick, so every "8m ago" here reads the same clock as the pickup chip beside it (one frame, one `now`). */
    now?: number;
}

const S = ServiceRequestStatus;

/** One entry's line: who · verb · a mono WORD in a tone. The word is optional (a crew count at acceptance is not known). */
interface Line {
    verb: string;
    word: string | null;
    tone: ReadingTone;
}

/**
 * The filing's door, split the way canvas 3b splits it: "filed it from the" + PUBLIC PAGE. A
 * member logging a walk-in is the fourth door; the member is already the name on the line, so
 * the word says who it was for.
 */
const DOOR_LINE: Record<RequestDoor, Pick<Line, 'verb' | 'word'>> = {
    public_page: { verb: 'filed it from the', word: 'public page' },
    directory: { verb: 'filed it from the', word: 'directory' },
    client_home: { verb: 'filed it from', word: 'client home' },
    logged_by_member: { verb: 'logged it', word: 'for the client' },
};

/** The registry's tone for a word, less the accent (owed work, never a movement). */
const registryTone = (word: string): ReadingTone => {
    const tone: StatusTone = resolveStatus(word).tone;
    return tone === 'accent' ? 'neutral' : tone;
};

/**
 * The canvas's verbs, derived from the stop the entry reached: "moved it to EN ROUTE",
 * "accepted it" (the crew of that moment is not recorded, so no "for a crew of two"), "triaged
 * it CRITICAL", "closed it COMPLETED" / STOOD DOWN — the two closes,. A row that did not move
 * (the same status as the one before it) is something said: "noted".
 */
function lineFor(entry: MissionLogEntry, opts: { isFiling: boolean; isMovement: boolean; door: RequestDoor | null; urgency: UrgencyLevel | null }): Line {
    if (opts.isFiling) {
        const d = opts.door ? DOOR_LINE[opts.door] : { verb: 'filed it', word: null };
        return { ...d, tone: 'neutral' };
    }
    if (!opts.isMovement && entry.note) return { verb: 'noted', word: null, tone: 'neutral' };
    switch (entry.status) {
        case S.Triaged:
            return opts.urgency
                ? { verb: 'triaged it', word: opts.urgency, tone: urgencyTone(opts.urgency) }
                : { verb: 'triaged it', word: null, tone: registryTone('Triaged') };
        case S.Accepted:
            return { verb: 'accepted it', word: null, tone: registryTone('Accepted') };
        case S.InProgress: {
            const word = requestWord({ status: entry.status });
            return { verb: 'moved it to', word, tone: registryTone(word) };
        }
        case S.Submitted: {
            // A movement back to FILED cannot happen on the ladder; a same-status row with no
            // note is a re-file the server let through — name the stop rather than invent a verb.
            const word = requestWord({ status: entry.status });
            return { verb: 'moved it to', word, tone: registryTone(word) };
        }
        default: {
            const word = requestWord({ status: entry.status });
            return { verb: 'closed it', word, tone: registryTone(word) };
        }
    }
}

const WORD_TEXT: Record<ReadingTone, string> = {
    ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', alert: 'text-alert', info: 'text-info', neutral: 'text-dim',
};
/** The avatar ring and the note's left edge wear the line's tone; a neutral line wears the hairline. */
const EDGE: Record<ReadingTone, string> = {
    ok: 'border-ok', warn: 'border-warn', risk: 'border-risk', alert: 'border-alert', info: 'border-info', neutral: 'border-line-strong',
};

/** The kit's initials where there is no picture ("KD" for Kael Drexler). */
const initials = (name: string): string => {
    const parts = name.replace(/^@/, '').split(/[\s_.-]+/).filter(Boolean);
    const two = parts.length >= 2 ? parts[0][0] + parts[1][0] : (parts[0] ?? '?').slice(0, 2);
    return two.toUpperCase();
};

/**
 * The mission log, canvas 3b: a column of entries, each an avatar on a spine, "Name · verb ·
 * WORD · when", and the note under it as a quote. The words are the registry's (`requestWord`)
 * and the hues the registry's tones, never a local table.
 */
export default function MissionLogTimeline({ entries, emptyMessage = 'No log entries found.', queuedReason = null, door = null, clientHandle = null, urgency = null, now }: Props) {
    const fmt = useFormatDate();
    if (!entries || entries.length === 0) {
        return <p className="py-6 text-center text-[12.5px] text-faint">{emptyMessage}</p>;
    }

    // Entries arrive newest first: the row before one in time is the NEXT index.
    const movementAt = (idx: number): boolean => {
        const before = entries[idx + 1];
        return !before || before.status !== entries[idx].status;
    };
    // The row's urgency belongs to the newest entry that reads "triaged it" — a movement to
    // TRIAGED or a re-triage — never a note filed at that status (those read "noted").
    const urgencyIdx = urgency
        ? entries.findIndex((e, i) => e.status === S.Triaged && (movementAt(i) || !e.note))
        : -1;

    return (
        <ol className="flex flex-col" aria-label="Entries">
            {entries.map((entry, idx) => {
                const last = idx === entries.length - 1;
                const isMovement = movementAt(idx);
                // The oldest is the filing, and it names the door.
                const isFiling = last && entry.status === S.Submitted;
                const line = lineFor(entry, { isFiling, isMovement, door, urgency: idx === urgencyIdx ? urgency : null });
                const queued = isFiling && !!queuedReason;
                const who = entry.updatedBy?.name
                    || (isFiling
                        ? (door === 'logged_by_member' ? 'A member' : clientHandle ? `@${clientHandle}` : 'The client')
                        : 'System');
                const timestamp = formatDateFull(entry.updatedAt, fmt.prefs);
                // A person's name carries the picture's name mark (lib/capture/marks.ts): the member who wrote the entry, or
                // the client's handle on the filing. "A member", "The client" and "System" are words, not names.
                const whoMark = entry.updatedBy
                    ? nameMark(entry.updatedBy.id)
                    : isFiling && door !== 'logged_by_member' && clientHandle ? nameMark() : {};

                return (
                    <li key={`${entry.updatedAt}-${entry.status}-${entry.updatedBy?.id ?? 'system'}`} className="flex gap-[15px]" data-testid="log-entry">
                        {/* node column: the avatar on the spine */}
                        <div className="flex w-[30px] shrink-0 flex-col items-center">
                            {entry.updatedBy ? (
                                // The face on the spine peeks as the roster's chip does (somebody the roster does not carry: the face alone).
                                <MemberPeek userId={entry.updatedBy.id} now={now}>
                                    <MemberAvatar person={entry.updatedBy} size={28} now={now} className={cx('border-2', EDGE[line.tone])} />
                                </MemberPeek>
                            ) : (
                                <span
                                    aria-hidden
                                    className={cx('flex size-7 shrink-0 items-center justify-center rounded-full border-2 bg-panel-2 text-[9.5px] font-bold text-ink-2', EDGE[line.tone])}
                                >
                                    {initials(who)}
                                </span>
                            )}
                            {!last && <span aria-hidden className="min-h-3 w-px flex-1 bg-line" />}
                        </div>

                        <div className={cx('min-w-0 flex-1', !last && 'pb-4')}>
                            <div className="flex flex-wrap items-baseline gap-x-[9px] gap-y-1">
                                <span className="text-[13px] font-semibold text-ink" {...whoMark}>{who}</span>
                                <span className="text-[12px] text-dim">{line.verb}</span>
                                {line.word && (
                                    <span
                                        className={cx('font-mono text-[9.5px] font-bold uppercase tracking-[0.1em]', WORD_TEXT[line.tone])}
                                        data-testid={isFiling ? 'filing-door' : 'log-word'}
                                    >
                                        {line.word}
                                    </span>
                                )}
                                {queued && <MonoLabel size="xs" tone="warn">{requestWord({ status: entry.status, queuedReason })}</MonoLabel>}
                                {entry.clientVisible && (
                                    // A small mark on what the client's thread also shows — so a member can see
                                    // at a glance which entries left the org.
                                    <MonoLabel size="xs" tone="accent" className="rounded-sm border border-accent-line bg-accent-soft px-1.5 py-0.5" data-testid="to-the-client">
                                        TO THE CLIENT
                                    </MonoLabel>
                                )}
                                {entry.sending
                                    ? <MonoLabel size="xs" tone="faint" className="ml-auto" role="status" data-testid="log-sending">Sending</MonoLabel>
                                    : <span className="ml-auto font-mono text-[10.5px] tabular-nums text-dim" title={timestamp}>{timeAgo(entry.updatedAt, now)}</span>}
                            </div>
                            {entry.note && (
                                <blockquote className={cx('mt-2.5 whitespace-pre-wrap rounded-r-lg border-l-2 bg-ground px-[13px] py-[11px] text-[12.5px] leading-[1.6] text-mute text-pretty', EDGE[line.tone])}>
                                    {entry.note}
                                </blockquote>
                            )}
                        </div>
                    </li>
                );
            })}
        </ol>
    );
}
