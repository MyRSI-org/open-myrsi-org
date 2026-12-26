import React from 'react';
import { SUPPORT_ENVELOPE_LINES, type SupportEnvelopeLine } from '../../../lib/support/envelope';
import type { EnvelopeDraft } from '../../../lib/capture/envelope';
import { ENVELOPE_LINE_LABEL, envelopeLineWords } from './envelopeParts';

/**
 * What rides along with a report, shown in full, every line a button that strikes it out. Collected quietly is not the
 * same as collected secretly: a struck line is drawn crossed out and is sent empty, named in `struck`. The words are the
 * sheet's view of each line; the server writes the instant and the role line from its own record, and only where the line
 * was left in.
 */
export interface EnvelopeLinesProps {
    draft: EnvelopeDraft;
    struck: ReadonlySet<SupportEnvelopeLine>;
    onToggle: (line: SupportEnvelopeLine) => void;
    screenLabel: (view: string) => string;
    /** The lines to draw, in the sheet's order. Defaults to all nine. */
    lines?: readonly SupportEnvelopeLine[];
    /** The block's mono heading. */
    heading?: string;
}

const ROW = 'group flex w-full items-baseline gap-2.5 rounded-md px-2 py-1 text-left transition-colors duration-150 hover:bg-well outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-line';

export default function EnvelopeLines({ draft, struck, onToggle, screenLabel, lines = SUPPORT_ENVELOPE_LINES, heading = 'Attached automatically' }: EnvelopeLinesProps) {
    const count = lines.length;
    return (
        <section aria-label={heading} data-envelope-lines="" className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2.5">
                <span className="font-mono text-[9.5px] font-bold uppercase tracking-[0.16em] text-accent">{heading}</span>
                <span aria-hidden="true" className="h-px flex-1 bg-line-2" />
                <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint">{count === 1 ? 'Tap to strike out' : `${count} lines · tap to strike out`}</span>
            </div>
            <ul className="m-0 flex list-none flex-col p-0">
                {lines.map((line) => {
                    const off = struck.has(line);
                    const label = ENVELOPE_LINE_LABEL[line];
                    const list = line === 'clicks' ? draft.clicks : line === 'console' ? draft.console : null;
                    const words = line === 'clicks'
                        ? (draft.clicks && draft.clicks.length > 0 ? draft.clicks.join(' › ') : 'No clicks yet')
                        : line === 'console'
                            ? (draft.console && draft.console.length > 0 ? null : 'No errors')
                            : envelopeLineWords(line, draft, screenLabel) ?? 'Not known';
                    return (
                        <li key={line}>
                            <button type="button" className={ROW} aria-pressed={off} onClick={() => onToggle(line)} data-envelope-line={line}>
                                <span className={`w-[64px] flex-none font-mono text-[9px] font-medium uppercase leading-[1.4] tracking-[0.06em] ${line === 'console' && list && list.length > 0 ? 'text-risk' : 'text-faint'}`}>
                                    {line === 'console' ? 'Console' : label}
                                </span>
                                <span className={`min-w-0 flex-1 ${off ? 'text-faint line-through decoration-faint' : 'text-ink-2'}`}>
                                    {words !== null && <span className="block text-[11.5px] leading-[1.4] break-words">{words}</span>}
                                    {line === 'console' && list && list.length > 0 && (
                                        <code className="block whitespace-pre-wrap break-words rounded-md bg-well px-2 py-1.5 font-mono text-[10px] leading-[1.5]">
                                            {list.join('\n')}
                                        </code>
                                    )}
                                    {off && <span className="sr-only">. Struck out, not sent</span>}
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
