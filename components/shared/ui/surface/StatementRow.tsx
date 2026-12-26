import React from 'react';
import type { MemberChipData } from '../../../../types';
import { cx } from './cx';
import MemberChip from './MemberChip';

/**
 * One statement of a hearing; its role chip (who spoke, in the hearing's words; "Putting the case", "The member"), the
 * speaker (the kit MemberChip, inline), the date, and the statement in the serif (what a hearing heard is the
 * institution's text, as a bill's is). The member's own statements wear the accent rule and chip (`side="member"`):
 * the one mark on the page that says whose side a line is from.
 *
 * `awaiting` draws the dashed row instead: the hourglass and what the hearing waits on next, in words ("the member's
 * answer"), never a name the reader may not see. Statements are taken in turn, so this row is always last.
 *
 * Nothing here is interactive but the speaker's chip (a link to their record when the viewer may open it) and `action`, the
 * caller's own control at the end of the line.
 */
interface StatementProps {
    /** The role chip's words ("Putting the case", "The member", "Called to speak"). */
    role: string;
    /** The speaker, as the read carried them; null: a former member with no row ("A former member"). */
    person: MemberChipData | null;
    /** When it was said, already in the reader's own format ("12 Sep"). */
    when: string;
    /** The statement, drawn as written (the serif, wrapped, never cut). */
    body: string;
    /** Edited within its window: said once after the date. */
    edited?: boolean;
    /** The member's own side (the accused, or the party who brought it): the accent rule and chip. */
    side?: 'member' | 'other';
    /** The caller's own control at the end of the line (the author's Edit while it may be changed). */
    action?: React.ReactNode;
    awaiting?: never;
}
interface AwaitingProps {
    /** What the hearing waits on next, in words ("the member's answer"). */
    awaiting: string;
}
export type StatementRowProps = (StatementProps | AwaitingProps) & {
    /** `li` inside the caller's list of statements (the default), `div` standing alone. */
    as?: 'li' | 'div';
    className?: string;
};

/** 24s sets each statement in quotes, drawn by the page so the words stay exactly as taken (a copy carries none). */
const QUOTED = "whitespace-pre-wrap break-words font-serif text-[15px] leading-[1.55] text-ink-2 before:content-['“'] after:content-['”']";

const isAwaiting = (p: StatementProps | AwaitingProps): p is AwaitingProps => typeof (p as AwaitingProps).awaiting === 'string';

export default function StatementRow(props: StatementRowProps) {
    const { as: Tag = 'li', className = '' } = props;
    if (isAwaiting(props)) {
        return (
            <Tag
                data-statement-awaiting=""
                className={cx('flex items-center gap-2.5 rounded-[9px] border border-dashed border-line-strong px-[13px] py-[11px]', className)}
            >
                <i className="fa-solid fa-hourglass-half text-[10px] text-faint" aria-hidden="true" />
                <span className="min-w-0 flex-1 text-note leading-[1.45] text-mute">{`Awaiting: ${props.awaiting}`}</span>
            </Tag>
        );
    }
    const member = props.side === 'member';
    return (
        <Tag
            data-statement=""
            data-side={member ? 'member' : 'other'}
            className={cx('border-l-2 py-0.5 pl-[13px]', member ? 'border-accent-line' : 'border-line-strong', className)}
        >
            <div className="mb-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span
                    data-statement-role=""
                    className={cx(
                        'rounded-[4px] border px-1.5 py-1 font-mono text-[8.5px] font-bold uppercase leading-none tracking-[0.06em]',
                        member ? 'border-accent-line text-accent' : 'border-line-strong text-faint',
                    )}
                >
                    {props.role}
                </span>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                    {props.person
                        ? <MemberChip person={props.person} density="inline" className="min-w-0" />
                        : <span className="text-[12.5px] text-mute">A former member</span>}
                    <span className="font-mono text-[10.5px] text-faint">{`· ${props.when}${props.edited ? ' · edited' : ''}`}</span>
                </span>
                {props.action && <span className="ml-auto">{props.action}</span>}
            </div>
            <p data-statement-body="" className={QUOTED}>{props.body}</p>
        </Tag>
    );
}
