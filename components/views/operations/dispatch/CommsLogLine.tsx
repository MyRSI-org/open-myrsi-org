import React from 'react';
import { MemberChip, MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { useFormatDate } from '../../../../contexts/AuthContext';
import { KIND_TONE, KIND_WORD, isMarkedKind, keyedSegs, type DrawnLine } from './commsLogModel';

/*
 * One comms log line as drawn, shared by the log page and the debrief's "On the net". When, the kind's mono word in its
 * colour, then the sentence with every person a MemberChip (never a name in the text). At 390 px the time and the word share
 * the first line and the sentence takes the whole second one; from sm, 1k's three columns.
 */

type Fmt = ReturnType<typeof useFormatDate>;
type Line = DrawnLine & { at: string; id?: string };

/** The lines, a day's heading where the day changes. */
export function LogLines({ lines, fmt }: { lines: readonly Line[]; fmt: Fmt }) {
    let day: string | null = null;
    const out: React.ReactNode[] = [];
    lines.forEach((line, i) => {
        const key = line.id ?? String(i);
        const d = fmt.date(line.at);
        if (d !== day) {
            day = d;
            out.push(
                <li key={`day-${key}`} className="border-b border-line-2 bg-chrome/60 px-4 py-2 md:px-5" data-testid="comms-log-day">
                    <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.14em]">{d}</MonoLabel>
                </li>,
            );
        }
        out.push(<LogLine key={key} line={line} time={fmt.time(line.at)} />);
    });
    return <ul className="divide-y divide-line-2">{out}</ul>;
}

export function LogLine({ line, time }: { line: Line; time: string }) {
    return (
        <li
            data-testid="comms-log-line"
            data-kind={line.kind}
            className={cx(
                'grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 px-4 py-2.5 md:px-5 sm:grid-cols-[4.75rem_7.5rem_minmax(0,1fr)]',
                isMarkedKind(line.kind) && 'bg-accent-soft/40',
            )}
        >
            <time dateTime={line.at} className="font-mono text-[10.5px] tabular-nums text-faint">{time}</time>
            <MonoLabel size="xs" weight="semibold" tone={KIND_TONE[line.kind]} className="tracking-[0.08em]">{KIND_WORD[line.kind]}</MonoLabel>
            <LineSentence line={line} className="col-span-2 sm:col-span-1" />
        </li>
    );
}

export function LineSentence({ line, className }: { line: DrawnLine; className?: string }) {
    return (
        <p className={cx('min-w-0 break-words text-[12.5px] leading-[1.6] text-ink-2', className)} data-testid="comms-log-sentence">
            {keyedSegs(line).map((s) => {
                if (s.t === 'text') return <React.Fragment key={s.k}>{s.v}</React.Fragment>;
                if (s.t === 'net') return <b key={s.k} className="font-semibold text-ink">{s.v}</b>;
                if (s.t === 'said') return <q key={s.k} className="text-ink">{s.v}</q>;
                return s.id === null
                    ? <span key={s.k} className="text-mute">Someone</span>
                    : <MemberChip key={s.k} userId={s.id} density="inline" className="mx-0.5 inline-flex max-w-full align-middle" />;
            })}
        </p>
    );
}
