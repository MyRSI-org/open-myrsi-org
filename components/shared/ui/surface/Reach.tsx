import React, { ReactNode, useId } from 'react';
import { cx } from './cx';
import Panel from './Panel';
import MonoLabel from './MonoLabel';
import ActionButton from './ActionButton';
import Popover from './Popover';

/** One delivery path and the HUMANS it reaches — "In the app 23". A person on three paths counts once in `total`. */
export interface ReachChannel {
    key: string;
    /** "In the app", "Discord only", "Push device". */
    label: string;
    /** A non-finite or negative value is not a count: the figure prints "—", never the raw value. */
    count: number;
}

/** The people the send will NOT reach on any path. Part of the reach, never a footnote. */
export interface ReachUnreachable {
    /**
     * How many humans no path reaches. A non-finite or negative value is not a count and
     * renders nothing either.
     */
    count: number;
    /** The mechanism: "no push device, not in the guild, not signed in". */
    why?: string;
    /**
     * The whole sentence, in the caller's words, in place of "{n} cannot be reached at all —
     * {why}". For a send whose people are not provably unreachable: an emergency message's
     * people with no push device still see it when they open the app, so "cannot be reached at
     * all" would claim more than the app knows. The count still decides whether the line
     * renders: a zero, or anything that is not a count, is silence whatever the line says.
     */
    line?: string;
    /**
     * Present ONLY when the caller is permitted to name them. Absent → the line carries the
     * count and the reason and offers no "Named on tap" (a control the viewer may never use
     * is not rendered, not disabled).
     */
    names?: string[];
}

export interface ReachSend {
    /** Defaults to `Send to ${total}`. */
    label?: string;
    /** Fires on the button, once, with no confirm step — the count is the confirmation. */
    onSend: () => void;
    /** A state the sender can fix (the message is still empty). NOT a permission gate. */
    disabled?: boolean;
}

export interface ReachNarrow {
    /** Carries the narrowed count itself: "Narrow to my wing (9)". */
    label: string;
    onNarrow: () => void;
}

/**
 * `role`, `aria-label` and `aria-labelledby` are fixed: the root is a `group` named by its own
 * figure ("This will reach 41 people"). They are Omitted here AND set after the spread inside,
 * so a loosely typed spread cannot re-role the block or point its name somewhere else.
 */
export interface ReachProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children' | 'role' | 'aria-label' | 'aria-labelledby'> {
    /** A count of HUMANS, not of channels — the figure, and the number in the send label. */
    total: number;
    /**
     * Who the figure counts, beside it: "41 people · Every member who gets emergency messages".
     * Inside the figure's live region, so a narrowing that changes the audience is read out with
     * the new count, and part of the group's name.
     */
    audience?: ReactNode;
    channels: ReachChannel[];
    unreachable: ReachUnreachable;
    /** "An EAM ignores quiet hours and cannot be muted. That is why it says so here." */
    note?: ReactNode;
    send: ReachSend;
    narrow?: ReachNarrow;
    /** The send is in flight: the primary reads "Sending…" and is disabled. */
    busy?: boolean;
    className?: string;
}

const grouped = (n: number): string => n.toLocaleString('en-GB');

/** A channel figure: grouped digits for a real count; "—" for anything that is not one (NaN, ±Infinity, a negative). */
const digits = (n: number): string => (Number.isFinite(n) && n >= 0 ? grouped(n) : '·');

/** A count of humans reads as humans: "1 person", "41 people" — never "1 people". */
const people = (n: number): string => `${grouped(n)} ${n === 1 ? 'person' : 'people'}`;

/**
 * Stable keys for a name list that may repeat (two members can share a display name): the
 * name plus how many times it has already appeared, never the array index.
 */
function keyedNames(names: readonly string[]): Array<{ key: string; name: string }> {
    const seen = new Map<string, number>();
    return names.map((name) => {
        const n = seen.get(name) ?? 0;
        seen.set(name, n + 1);
        return { key: `${name}#${n}`, name };
    });
}

/**
 * Reach — state the reach before sending.
 *
 * "41 people, 18 of them only in Discord." The block every broadcast renders above its send
 * button: the EAM and net-wide calls, publishing or alerting an operation, a Government event,
 * a wiki page going live, an alliance request, a marketplace listing going platform-visible.
 *
 * The rule: a count of HUMANS, not of channels. `total` is the figure; the channels are how
 * those humans are reached, and a person on three paths is still one person. `audience` says
 * who the figure counts. Unreachable is part of the reach — every one of these surfaces can
 * name who will not get it, so the line "N people cannot be reached at all" is always rendered
 * when N > 0, with the mechanism (or the caller's own `line` where "at all" would overclaim),
 * and with the names behind "Named on tap" only when the caller says it may name them.
 *
 * There is NO `onConfirm` and no second step. The count IS the confirmation. A caller must not
 * wrap this in a confirm dialog: `onSend` fires from the button, once, and nothing else — a
 * confirm on top of it is the pattern this replaces. (The block used to say so in a mono
 * footer)
 *
 * `total === 0` is not a send: the figure reads "Nobody" and the send button is rendered OUT,
 * not disabled. Narrow, when given, stays, because narrowing is how the sender changes who
 * this reaches.
 *
 * `unreachable.count === 0` renders NO unreachable line. It never makes the positive claim
 * "everyone can be reached", which the app cannot vouch for. Silence is the fourth state. A
 * non-finite or negative count is not a count and renders nothing either — never "NaN people".
 *
 * The root's `role="group"`, its `aria-labelledby` (the figure) and the absence of an
 * `aria-label` are fixed after the `rest` spread: the block is named by its own reach, and
 * nothing a caller passes can re-role or rename it.
 */
export default function Reach({
    total,
    audience,
    channels,
    unreachable,
    note,
    send,
    narrow,
    busy = false,
    className = '',
    ...rest
}: ReachProps) {
    const figureId = useId();
    const nobody = !(total > 0);
    const names = unreachable.names ?? [];
    // Only a real, positive count renders the line: 0 is silence, and NaN / ±Infinity / a
    // negative is not a count at all.
    const hasUnreachable = Number.isFinite(unreachable.count) && unreachable.count > 0;
    const canName = hasUnreachable && names.length > 0;
    const unreachableLine = unreachable.line
        ?? `${people(unreachable.count)} cannot be reached at all${unreachable.why ? ` · ${unreachable.why}` : ''}`;

    const sendLabel = busy ? 'Sending…' : (send.label ?? `Send to ${grouped(total)}`);
    const footer = nobody && !narrow ? undefined : (
        <>
            {!nobody && (
                <ActionButton variant="primary" size="md" onClick={send.onSend} disabled={send.disabled} loading={busy}>
                    {sendLabel}
                </ActionButton>
            )}
            {narrow && (
                <ActionButton variant="ghost" size="md" onClick={narrow.onNarrow} disabled={busy}>
                    {narrow.label}
                </ActionButton>
            )}
        </>
    );

    return (
        <Panel
            padding="md"
            footer={footer}
            className={className}
            {...rest}
            /* Fixed AFTER the spread: the block is a group named by its own figure, and a loosely
               typed spread must not re-role it or point its name elsewhere. `aria-label` is pinned
               to nothing so a stray one cannot ride in through `rest` either (React drops an
               undefined attribute). */
            role="group"
            aria-labelledby={figureId}
            aria-label={undefined}
        >
            <div className="flex flex-col gap-3">
                {/* role="status" (polite): the count is the confirmation, so when Narrow changes it
                    the new reach is read out without moving focus. Not an alert — nothing is wrong. */}
                <div role="status" id={figureId} className="flex flex-col gap-0.5">
                    <MonoLabel as="div" size="xs" tone="faint">This will reach</MonoLabel>
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className={cx('text-[22px] font-bold tracking-tight leading-tight tabular-nums', nobody ? 'text-risk-soft' : 'text-ink')}>
                            {nobody ? 'Nobody' : people(total)}
                        </span>
                        {audience != null && (
                            <span className="text-[12.5px] text-mute" data-slot="audience">
                                <span aria-hidden="true">· </span>{audience}
                            </span>
                        )}
                    </div>
                </div>

                {channels.length > 0 && (
                    <dl className="flex flex-wrap gap-x-5 gap-y-1.5">
                        {channels.map((c) => (
                            <div key={c.key} className="flex items-baseline gap-1.5">
                                <MonoLabel as="dt" size="xs" tone="faint">{c.label}</MonoLabel>
                                <dd className="text-[13px] font-semibold text-ink tabular-nums">{digits(c.count)}</dd>
                            </div>
                        ))}
                    </dl>
                )}

                {hasUnreachable && (
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[12.5px] text-warn-soft">
                        <i className="fa-solid fa-triangle-exclamation text-[11px]" aria-hidden="true" />
                        <span>{unreachableLine}</span>
                        {canName && (
                            <Popover
                                role="dialog"
                                label="Cannot be reached"
                                className="max-h-64 overflow-y-auto"
                                trigger={(p) => <ActionButton variant="link" size="sm" {...p}>Named on tap</ActionButton>}
                            >
                                <ul className="flex flex-col gap-1 px-1 text-[12.5px] text-ink">
                                    {keyedNames(names).map((n) => <li key={n.key}>{n.name}</li>)}
                                </ul>
                            </Popover>
                        )}
                    </div>
                )}

                {note != null && <div className="text-[12px] text-mute">{note}</div>}
            </div>
        </Panel>
    );
}
