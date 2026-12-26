import React, { useEffect, useRef, useState } from 'react';
import { ActionButton, Field, Modal, TextArea } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { ACADEMY_WORDS } from '../../../../lib/academy';
import { useUnsavedWork } from './unsavedWork';
import { useWorkspaceAct } from './useWorkspaceAct';
import { REVIEW_NOTE_MAX, checksPassing, mayDecide, maySubmit, type CourseStaff, type WorkspaceRecord } from './workspaceModel';

/**
 * Where a course stands, over its phases (Academy 1h): a draft that passes its five checks offers Submit for review
 * (`academy:submit_course`), one that does not says it is not ready; a course in review says it waits on a Learning
 * Manager and that editing is frozen until one decides (COURSE_IN_REVIEW's words, the server's), and only a decider
 * (academy:manage) is drawn the decision bar: Publish (`academy:approve_course`, only while the checks pass: the same five
 * refuse both paths) and Return with a note. Nothing for a published, running or archived course. A control the viewer may
 * not use is not drawn.
 *
 * Each act spins until the read after it lands (the box then changes with the course), with no toast; a refusal is said in
 * the box, in the server's words. The note opens inside the decision bar, not in a dialog.
 */
export default function CourseStateBox({ record, staff, canManage, reload }: { record: WorkspaceRecord; staff: CourseStaff; canManage: boolean; reload: () => void }) {
    const acts = useWorkspaceAct(record, reload);
    const [returning, setReturning] = useState(false);
    const returnRef = useRef<HTMLButtonElement>(null);
    // Keep it in review gives the focus back to Return with a note.
    const refocusRef = useRef(false);
    useEffect(() => { if (!returning && refocusRef.current) { refocusRef.current = false; returnRef.current?.focus(); } }, [returning]);
    const checks = checksPassing(staff.build.checks);
    const ready = checks.pass === checks.of;
    const courseId = record.id;
    // Submit takes Build out of edit, so a lesson body written and not saved would go with it: the workspace asks first.
    const { leave } = useUnsavedWork();
    const go = (key: 'submit' | 'publish', action: string) => { leave('phase', () => { void acts.run(key, true, action, { courseId }); }); };
    const said = (key: string) => {
        const words = acts.refusals.get(key);
        return words ? <p role="alert" className="text-[12.5px] text-risk wrap-break-word" data-testid="state-refusal">{words}</p> : null;
    };

    if (maySubmit(record.status)) {
        return (
            <Box tone={ready ? 'ok' : 'quiet'} icon={ready ? 'fa-circle-check' : 'fa-list-check'} title={ready ? 'Ready to submit' : 'Not ready to submit'} testId="state-draft">
                {ready && (
                    <ActionButton variant="primary" size="sm" className="self-start max-md:min-h-11" loading={acts.busy('submit')} data-testid="submit-course"
                        onClick={() => go('submit', 'academy:submit_course')}>
                        Submit for review
                    </ActionButton>
                )}
                {ready && said('submit')}
            </Box>
        );
    }
    if (record.status !== 'pending_approval') return null;
    const decider = mayDecide(record.status, { canManage });
    // The note stays drawn, Return it spinning, until the read after the return lands.
    const noteOpen = returning || acts.busy('return');
    return (
        <Box tone="warn" icon="fa-hourglass-half" title="Waiting on a Learning Manager" testId="state-review">
            <p className="text-[12px] leading-relaxed text-mute" data-testid="frozen-line">{ACADEMY_WORDS.COURSE_IN_REVIEW.words}</p>
            {decider && (
                <div className="flex flex-col gap-2.5 border-t border-line-2 pt-2.5" role="group" aria-label="Decide on this course" data-testid="decision-bar">
                    <div className="flex flex-wrap items-center gap-2">
                        {ready && (
                            <ActionButton variant="affirm" size="sm" className="max-md:min-h-11" loading={acts.busy('publish')} data-testid="decide-publish"
                                onClick={() => go('publish', 'academy:approve_course')}>
                                Publish
                            </ActionButton>
                        )}
                        {!noteOpen && (
                            <ActionButton ref={returnRef} variant="ghost" size="sm" className="max-md:min-h-11" data-testid="decide-return" onClick={() => setReturning(true)}>
                                Return with a note
                            </ActionButton>
                        )}
                    </div>
                    {ready && said('publish')}
                    {noteOpen && (
                        <ReturnNote
                            busy={acts.busy('return')}
                            refusal={acts.refusals.get('return')}
                            onKeep={() => { refocusRef.current = true; setReturning(false); }}
                            onReturn={(note) => { void acts.run('return', true, 'academy:reject_course', { courseId, note }).then((r) => { if (r.ok) setReturning(false); }); }}
                        />
                    )}
                </div>
            )}
        </Box>
    );
}

/**
 * Return with a note, inside the decision bar: the note, Return it, and Keep it in review, which asks the discard question
 * first when a note was written (Esc too). The note takes the cursor.
 */
function ReturnNote({ busy, refusal, onKeep, onReturn }: { busy: boolean; refusal: string | undefined; onKeep: () => void; onReturn: (note: string) => void }) {
    const discardQuestion = useDiscardQuestion();
    const [note, setNote] = useState('');
    const [tried, setTried] = useState(false);
    const noteRef = useRef<HTMLTextAreaElement>(null);
    useEffect(() => { noteRef.current?.focus(); }, []);
    // A written note goes with the page only: the crumb asks before it is lost (the workspace's `unsavedWork`).
    const { mark } = useUnsavedWork();
    useEffect(() => { mark('return-note', note !== '', 'page'); }, [mark, note]);
    useEffect(() => () => { mark('return-note', false, 'page'); }, [mark]);
    const blank = note.trim() === '';
    const keep = () => {
        if (busy) return;
        if (note === '') { onKeep(); return; }
        void discardQuestion().then((drop) => { if (drop) onKeep(); });
    };
    return (
        <form className="flex flex-col gap-2" data-testid="return-form" noValidate
            onSubmit={(e) => { e.preventDefault(); setTried(true); if (!blank && !busy) onReturn(note.trim()); }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); keep(); } }}>
            <Field label="What to change" required error={tried && blank ? 'Tell the authors what to change.' : null} aside={`${note.length.toLocaleString('en-GB')} / ${REVIEW_NOTE_MAX.toLocaleString('en-GB')}`}>
                <TextArea ref={noteRef} value={note} rows={3} maxLength={REVIEW_NOTE_MAX} data-capture="classified" data-testid="return-note"
                    onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setNote(ev.target.value)} />
            </Field>
            {refusal && <p role="alert" className="text-[12.5px] text-risk wrap-break-word" data-testid="return-refusal">{refusal}</p>}
            <span className="flex flex-wrap gap-2">
                <ActionButton variant="primary" size="sm" type="submit" className="max-md:min-h-11" loading={busy} data-testid="return-confirm">Return it</ActionButton>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={busy} data-testid="return-keep" onClick={keep}>Keep it in review</ActionButton>
            </span>
        </form>
    );
}

function Box({ tone, icon, title, testId, children }: { tone: 'ok' | 'warn' | 'quiet'; icon: string; title: string; testId: string; children: React.ReactNode }) {
    const frame = tone === 'warn' ? 'border-warn/30 bg-warn/[0.06]' : tone === 'ok' ? 'border-ok/30 bg-ok/[0.05]' : 'border-line bg-panel';
    const ink = tone === 'warn' ? 'text-warn' : tone === 'ok' ? 'text-ok' : 'text-mute';
    return (
        <section aria-label={title} className={`flex w-full flex-col gap-2 rounded-[10px] border px-3.5 py-3 lg:w-[340px] lg:flex-none ${frame}`} data-testid={testId}>
            {/* 1h: the title in the box's own hue (warn while it waits, ok when ready), the accent when quiet. */}
            <p className={`flex items-center gap-2 text-[13px] font-semibold ${tone === 'quiet' ? 'text-accent' : ink}`} data-testid="state-title">
                <i className={`fa-solid ${icon} text-[12px] ${ink}`} aria-hidden="true" />
                {title}
            </p>
            {children}
        </section>
    );
}

/** Return with a note as a dialog: the sign-off page's (SignOffPage), where no decision bar is drawn. */
export function ReturnDialog({ open, title, busy, onCancel, onReturn }: { open: boolean; title: string; busy: boolean; onCancel: () => void; onReturn: (note: string) => Promise<boolean> }) {
    const discardQuestion = useDiscardQuestion();
    const [note, setNote] = useState('');
    const [tried, setTried] = useState(false);
    const blank = note.trim() === '';
    const close = () => { setNote(''); setTried(false); onCancel(); };
    return (
        <Modal
            open={open}
            onClose={close}
            size="standard"
            title={`Return ${title}`}
            dirty={note !== ''}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => {
                e.preventDefault();
                setTried(true);
                if (!blank) void onReturn(note.trim()).then((done) => { if (done) { setNote(''); setTried(false); } });
            }}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={close}>Keep it in review</ActionButton>
                    <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy} data-testid="return-confirm">Return it</ActionButton>
                </>
            )}
        >
            <Field label="What to change" required error={tried && blank ? 'Tell the authors what to change.' : null} aside={`${note.length.toLocaleString('en-GB')} / ${REVIEW_NOTE_MAX.toLocaleString('en-GB')}`}>
                <TextArea value={note} rows={4} maxLength={REVIEW_NOTE_MAX} data-capture="classified" data-testid="return-note"
                    onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setNote(ev.target.value)} />
            </Field>
        </Modal>
    );
}
