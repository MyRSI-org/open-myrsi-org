import React from 'react';
import { MemberChip } from '../../../shared/ui';
import { landTreasurers } from '../shell/land';
import { useFinanceRead } from '../useFinanceRead';

/**
 * Who keeps the treasury, on a member's first money screen. Read from `finance_treasurers` (the holders of
 * finance:manage, capped, refused to a Client by role id), each through MemberChip, "and others" when there may be more.
 * "Could not tell" (still reading, a failed read, an empty answer that may be missing someone) is never drawn as nobody:
 * the first run keeps its plain sentence, My money says nothing. Only a read that vouches for an empty list says nobody.
 */
const WORDS = {
    setsUp: { unknown: 'A treasurer sets it up.', nobody: 'Nobody here holds the treasury yet.', one: 'sets it up.', many: 'set it up.' },
    keeps: { unknown: null, nobody: null, one: 'keeps the treasury.', many: 'keep the treasury.' },
} as const;

export default function TreasurersLine({ say, className }: { say: keyof typeof WORDS; className?: string }) {
    const { read } = useFinanceRead('finance_treasurers', landTreasurers);
    const words = WORDS[say];
    const data = read.status === 'ok' && read.data.treasurers.state === 'ok' ? read.data.treasurers.data : null;
    const line = (text: string | null) => (text === null ? null : <p className={className} data-testid="treasurers-line">{text}</p>);
    if (data === null || (data.people.length === 0 && data.more)) return line(words.unknown);
    if (data.people.length === 0) return line(words.nobody);
    return (
        <p className={className} data-testid="treasurers-line">
            {data.people.map((p, i) => (
                <React.Fragment key={p.id}>
                    {i > 0 && (i === data.people.length - 1 && !data.more ? ' and ' : ', ')}
                    <MemberChip userId={p.id} person={{ id: p.id, name: p.name, avatarUrl: p.avatarUrl ?? '' }} density="inline" />
                </React.Fragment>
            ))}
            {data.more && ' and others'}
            {' '}{data.people.length === 1 && !data.more ? words.one : words.many}
        </p>
    );
}
