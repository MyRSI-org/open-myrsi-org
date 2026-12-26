import React from 'react';
import type { OperationLogEntry } from '../../../../types';
import { nameMark } from '../../../../lib/capture/marks';
import { MemberPeek } from '../../../shared/ui/surface/MemberChip';
import { lineText } from './runModel';

/**
 * Who a log line names, for the report's picture. A line the server wrote under a guest (lib/operations/ guestProjection.ts
 * guestSafeLogText) starts with the guest's label, the same words as the line's author: no roster of ours holds them, so the
 * label is drawn as a name of its own and the picture leaves it out. A guest's id is their guest key, a negative number; one
 * of our own members is a positive id, drawn as their name the reporter may reveal for themselves.
 */
const isGuestAuthor = (line: OperationLogEntry): boolean => typeof line.author?.id === 'number' && line.author.id < 0;

/** The line's words, a guest's label at their head drawn as a name. */
export function LineWords({ line }: { line: OperationLogEntry }) {
    const text = lineText(line);
    const name = line.author?.name ?? '';
    if (isGuestAuthor(line) && name !== '' && text.startsWith(`${name} `)) {
        return <><span {...nameMark()}>{name}</span>{text.slice(name.length)}</>;
    }
    return <>{text}</>;
}

/**
 * The line's author as a name (a guest's label, or one of our members by id). One of our members carries the chip's peek on
 * the words (MemberPeek: the line stays mono words, never a chip); a guest, or anybody the roster does not carry, is the name alone.
 */
export function LineAuthor({ author }: { author: NonNullable<OperationLogEntry['author']> }) {
    const name = <span {...nameMark(author.id > 0 ? author.id : null)}>{author.name}</span>;
    return author.id > 0 ? <MemberPeek userId={author.id}>{name}</MemberPeek> : name;
}
