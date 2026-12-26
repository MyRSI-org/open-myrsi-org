import React, { useCallback, useEffect, useState } from 'react';
import type { IntelEyesRow, IntelTaskRow } from '../../../../lib/intelReads';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import { eyesLine, levelName, questionsLine, type LevelDef } from '../flowsModel';
import { readIntel, useIntelRefresh } from '../intelClient';
import { FilerQuestions } from '../RecordQuestions';

interface Desk {
    questions: { shown: number; cut: boolean } | null;
    /** The task's own level rides with its question (a classified question is never quoted without its marking). */
    task: { question: string; level: number } | null;
    eyes: { shown: number; more: boolean } | null;
}
const NOTHING: Desk = { questions: null, task: null, eyes: null };

/**
 * The verifier's desk (Intelligence directions, 1 Dec: the hub's "desk" items belong on the review queue), quiet above the
 * workbench: questions waiting on the reader's own reports (`intel_my_questions`, answered here through the filer's own
 * list), the task they are on and the asks for eyes waiting (Collection's own reads, linking there). Each line only for who
 * may act on it (answer and file: intel:create; asks for eyes: intel:verify) and only when its read answered; a read that
 * failed draws no line, never a confident none. New reads: none; every one here is a read another page makes. The reads turn
 * on whether Collection opens, never on the opener itself: the shell hands a new one on every render, and each would read all
 * three again.
 */
export default function QueueDesk({ can, ladder, onCollection }: { can: (p: string) => boolean; ladder: readonly LevelDef[]; onCollection: (() => void) | null }) {
    const files = can('intel:create');
    const officer = can('intel:verify');
    const opens = onCollection !== null;
    const [desk, setDesk] = useState<Desk>(NOTHING);
    const [answering, setAnswering] = useState(false);
    const [nonce, setNonce] = useState(0);
    const reload = useCallback(() => setNonce((n) => n + 1), []);
    useIntelRefresh(reload, 'intel');

    useEffect(() => {
        let live = true;
        const land = (patch: Partial<Desk>) => { if (live) setDesk((d) => ({ ...d, ...patch })); };
        if (files) {
            readIntel<{ intelMyQuestions?: unknown[]; intelMyQuestionsCut?: boolean }>('intel_my_questions').then(
                (d) => land({ questions: Array.isArray(d.intelMyQuestions) ? { shown: d.intelMyQuestions.length, cut: d.intelMyQuestionsCut === true } : null }),
                () => land({ questions: null }),
            );
        }
        if (opens && files) {
            readIntel<{ intelTasks?: IntelTaskRow[] }>('intel_tasks&state=open&limit=25').then(
                (d) => {
                    const mine = Array.isArray(d.intelTasks) ? d.intelTasks.find((t) => t.takenByMe && t.closedAt === null) : undefined;
                    land({ task: mine ? { question: mine.question, level: mine.level } : null });
                },
                () => land({ task: null }),
            );
        }
        if (opens && officer) {
            readIntel<{ intelEyes?: IntelEyesRow[]; intelEyesNext?: string | null }>('intel_eyes').then(
                (d) => land({ eyes: Array.isArray(d.intelEyes) ? { shown: d.intelEyes.length, more: typeof d.intelEyesNext === 'string' } : null }),
                () => land({ eyes: null }),
            );
        }
        return () => { live = false; };
    }, [files, officer, opens, nonce]);

    const asked = files && desk.questions ? questionsLine(desk.questions.shown, desk.questions.cut) : null;
    const eyes = officer && opens && desk.eyes ? eyesLine(desk.eyes.shown, desk.eyes.more) : null;
    const task = files && opens ? desk.task : null;
    if (!asked && !eyes && !task) return null;

    return (
        <div className="border-b border-line-2 px-4 py-2.5 md:px-5" data-testid="intel-queue-desk">
            <ul className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[12.5px] text-mute">
                {asked && (
                    <li className="flex items-center gap-2" data-testid="intel-desk-questions">
                        <i className="fa-solid fa-reply text-[11px] text-faint" aria-hidden="true" />
                        <span>{asked}</span>
                        <ActionButton variant="link" size="sm" aria-expanded={answering} onClick={() => { if (answering) reload(); setAnswering(!answering); }}>
                            {answering ? 'Done' : 'Answer'}
                        </ActionButton>
                    </li>
                )}
                {task && (
                    <li className="flex min-w-0 items-center gap-2" data-testid="intel-desk-task">
                        <i className="fa-solid fa-binoculars text-[11px] text-faint" aria-hidden="true" />
                        <span className="min-w-0 truncate">{`You're on: ${task.question}`}</span>
                        {task.level > 0 && <MonoLabel size="xs" tone="mute" className="shrink-0 rounded border border-line px-1.5 py-0.5" data-testid="intel-desk-task-level">{levelName(task.level, ladder)}</MonoLabel>}
                    </li>
                )}
                {eyes && (
                    <li className="flex items-center gap-2" data-testid="intel-desk-eyes">
                        <i className="fa-solid fa-eye text-[11px] text-faint" aria-hidden="true" />
                        <span>{eyes}</span>
                    </li>
                )}
                {(task || eyes) && onCollection && (
                    <li><ActionButton variant="link" size="sm" onClick={onCollection} data-testid="intel-desk-collection">Open Collection</ActionButton></li>
                )}
            </ul>
            {answering && asked && <FilerQuestions />}
        </div>
    );
}
