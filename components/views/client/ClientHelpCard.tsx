import React from 'react';
import { helpAnswerById } from '../../../lib/help/answers';
import { useReportSheet } from '../../help/report/reportSheetContext';
import { Panel } from '../../shared/ui';
import { CardHeading } from './ReputationCard';

/**
 * Help on the client's own pages (direction A): the answers a Client needs there, each opening in place (the same words as
 * Help's own page; Help has no way to open on one answer, so the answer comes to the card), then Report a problem, the
 * report sheet's door (Alt B everywhere). Without a sheet (a page outside the tenant tree) there is no door, not a grey one.
 */

const ROW = 'flex min-h-12 w-full cursor-pointer items-center gap-3 px-5 text-left text-body text-ink-2 transition-colors duration-(--dur-fast) ease-standard hover:bg-panel-2 hover:text-ink';

const ClientHelpCard: React.FC<{ answers: ReadonlyArray<string> }> = ({ answers }) => {
    const sheet = useReportSheet();
    const shown = answers.map((id) => helpAnswerById(id)).filter((a) => a !== null);
    if (shown.length === 0 && !sheet) return null;
    return (
        <Panel as="section" padding="none" aria-label="Help" data-testid="client-help">
            <div className="border-b border-line-2 px-5 py-[13px]">
                <CardHeading icon="fa-circle-question" tone="accent">Help</CardHeading>
            </div>
            <ul className="divide-y divide-line-2">
                {shown.map((a) => (
                    <li key={a.id}>
                        <details className="group" data-testid="client-help-answer">
                            <summary className={`${ROW} list-none [&::-webkit-details-marker]:hidden`}>
                                <span className="flex-1">{a.title}</span>
                                <i className="fa-solid fa-chevron-down text-[11px] text-dim transition-transform duration-(--dur-fast) ease-standard group-open:rotate-180" aria-hidden="true" />
                            </summary>
                            <div className="flex flex-col gap-2.5 px-5 pb-4 text-note text-mute">
                                <p className="text-pretty">{a.body}</p>
                                {a.steps.length > 0 && (
                                    <ol className="list-decimal space-y-1 pl-5">
                                        {a.steps.map((step) => <li key={step}>{step}</li>)}
                                    </ol>
                                )}
                            </div>
                        </details>
                    </li>
                ))}
                {sheet && (
                    <li>
                        <button type="button" className={ROW} onClick={() => sheet.openReport('bug')}>
                            <span className="flex-1">Report a problem</span>
                            <kbd className="rounded border border-line px-1.5 py-0.5 font-mono text-[11px] text-dim">Alt B</kbd>
                        </button>
                    </li>
                )}
            </ul>
        </Panel>
    );
};

export default ClientHelpCard;
