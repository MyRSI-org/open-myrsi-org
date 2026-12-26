import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { cx } from '../../../shared/ui/surface/cx';
import { NOT_NEEDED_WORDS, PUBLISH_CHECK_LABELS, publishCheckFailWords, type PublishCheck } from '../../../../lib/academy';
import { AcademyCard } from '../learning/learningParts';
import { deliveryLock, firstEmptyModule, firstUnlinkedLesson, linksByLesson, setupOpenable, type SetupKey } from './buildModel';
import { ClosingLine, SetupCard } from './BuildSettings';
import CourseOutline from './CourseOutline';
import { LatestReview } from './ReviewHistory';
import { checksPassing, latestReviewShown, type CourseStaff, type WorkspaceRecord } from './workspaceModel';

/**
 * Build, under the header that reads the course (CourseWorkspace); the outline beside what it proves (CourseOutline), the
 * five publish checks in the rail above What it proves (the same five refuse Submit and Publish), each with what it counted,
 * a failing one in the refusal's words and a link to the place it is fixed; then the setup, one card of five lines
 * (SetupCard), and the closing line (Archive or Restore, Delete). The latest decision shows first while it matters (a course
 * returned, or back in review); the full history is Record's. `editable` is the phase gate: false while the course is in
 * review (frozen for authors and managers alike) or archived, and every edit control on Build is drawn only while it holds.
 */
export default function BuildPhase({ record, staff, editable, canManage, reload }: {
    record: WorkspaceRecord; staff: CourseStaff; editable: boolean; canManage: boolean; reload: () => void;
}) {
    const { hasPermission } = useAuth();
    const canSetAward = canManage && hasPermission('admin:award:certification');
    const lock = deliveryLock(staff);
    const [line, setLine] = useState<SetupKey | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const byLesson = useMemo(() => linksByLesson(staff.build.links, record.competencies.map((c) => c.id)), [staff.build.links, record.competencies]);
    // A failing check's link: the place is found after the render that opened it (a setup line, a folded module).
    // Only a press moves the focus: a new read of the record never does.
    const [fixing, setFixing] = useState<{ key: PublishCheck['key']; n: number } | null>(null);
    const placesRef = useRef({ record, byLesson });
    useLayoutEffect(() => { placesRef.current = { record, byLesson }; });
    useEffect(() => {
        if (!fixing || !rootRef.current) return;
        focusPlace(fixPlace(rootRef.current, fixing.key, placesRef.current.record, placesRef.current.byLesson));
    }, [fixing]);
    const fix = (key: PublishCheck['key']) => {
        const root = rootRef.current;
        if (key === 'instructor' && setupOpenable('teachers', { editable, canManage, canSetAward, lock })) setLine('teachers');
        if (key === 'certificate' && setupOpenable('award', { editable, canManage, canSetAward, lock })) setLine('award');
        if (key === 'linked' && root) {
            // A lesson in a folded module is not drawn: unfold it first.
            const at = firstUnlinkedLesson(record.outline, byLesson);
            const fold = at ? root.querySelector<HTMLButtonElement>(`[data-module="${at.moduleId}"] [data-testid="module-fold"]`) : null;
            if (fold && fold.getAttribute('aria-expanded') === 'false') fold.click();
        }
        setFixing((f) => ({ key, n: (f?.n ?? 0) + 1 }));
    };
    const latest = latestReviewShown(record.status, staff.build.reviews.rows);
    return (
        <div ref={rootRef} className="flex flex-col gap-4" data-testid="build-phase" data-editable={editable ? 'true' : 'false'}>
            {latest && <LatestReview row={latest} />}
            <CourseOutline record={record} staff={staff} editable={editable} reload={reload} rail={<ChecksCard record={record} staff={staff} onFix={fix} />} />
            <SetupCard record={record} staff={staff} editable={editable} canManage={canManage} canSetAward={canSetAward} lock={lock} open={line} onOpen={setLine} reload={reload} />
            <ClosingLine record={record} staff={staff} canManage={canManage} reload={reload} />
        </div>
    );
}

/** Where a failing check is fixed on Build, the closest drawn place first; null when none is drawn. */
function fixPlace(root: HTMLElement, key: PublishCheck['key'], record: WorkspaceRecord, byLesson: ReadonlyMap<number, readonly number[]>): HTMLElement | null {
    const q = (sel: string) => root.querySelector<HTMLElement>(sel);
    switch (key) {
        case 'lessons': {
            const id = firstEmptyModule(record.outline);
            if (id !== null) return q(`[data-module="${id}"] [aria-label^="Add a lesson"]`) ?? q(`[data-module="${id}"] [data-testid="module-fold"]`);
            return q('[data-testid="add-module"]') ?? q('[data-testid="outline-card"]');
        }
        case 'competency': return q('[data-testid="add-competency"]') ?? q('[data-testid="proves-card"]');
        case 'linked': {
            const at = firstUnlinkedLesson(record.outline, byLesson);
            if (!at) return q('[data-testid="outline-card"]');
            return q(`[data-lesson="${at.lessonId}"] [data-testid="link-add"]`) ?? q(`[data-lesson="${at.lessonId}"]`) ?? q(`[data-module="${at.moduleId}"] [data-testid="module-fold"]`);
        }
        case 'instructor': return q('[data-testid="teacher-search"]') ?? q('[data-line="teachers"]');
        case 'certificate': return q('[data-testid="award-select"]') ?? q('[data-line="award"]');
    }
}

/** Scroll the place into view and give it the focus (a place that takes none is made to, for the once). */
function focusPlace(el: HTMLElement | null) {
    if (!el) return;
    if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView?.({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
}

/** What each check counted, beside its line (1h: "4 modules · 11 lessons", "3 · 2 required", "2 assigned", the certificate). */
function checkFacts(k: PublishCheck, record: WorkspaceRecord, staff: CourseStaff): string | null {
    const n = (v: number) => v.toLocaleString('en-GB');
    switch (k.key) {
        case 'lessons': {
            const lessons = record.outline.reduce((t, m) => t + m.lessons.length, 0);
            return `${n(record.outline.length)} ${record.outline.length === 1 ? 'module' : 'modules'} · ${n(lessons)} ${lessons === 1 ? 'lesson' : 'lessons'}`;
        }
        case 'competency': {
            const required = record.competencies.filter((c) => c.required).length;
            return `${n(record.competencies.length)} · ${n(required)} required`;
        }
        case 'instructor': return `${n(staff.build.settings.instructors.length)} assigned`;
        case 'linked': return null;
        case 'certificate': return record.award.state === 'ok' ? record.award.data?.certificate.name ?? 'None awarded' : null;
    }
}

/** A refusal's clause (lower case, made to sit in a sentence) as a line of its own: its first letter a capital. */
const lineOf = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/** The five checks, said once on the screen ("x of 5 checks pass"); a failing one links to where it is fixed. */
function ChecksCard({ record, staff, onFix }: { record: WorkspaceRecord; staff: CourseStaff; onFix: (key: PublishCheck['key']) => void }) {
    const { pass, of } = checksPassing(staff.build.checks);
    return (
        <AcademyCard title={pass === of ? 'Ready to publish' : 'Before it can be published'} icon="fa-list-check" aside={`${pass} of ${of} checks pass`} data-testid="checks-card">
            <ul className="divide-y divide-line-2">
                {staff.build.checks.map((k) => {
                    const facts = checkFacts(k, record, staff);
                    return (
                        <li key={k.key} className="flex items-start gap-3 px-4 py-2.5" data-testid="publish-check" data-check={k.key} data-state={k.state}>
                            <i aria-hidden="true" className={cx('fa-solid mt-0.5 w-3.5 text-[12px]',
                                k.state === 'pass' ? 'fa-circle-check text-ok' : k.state === 'fail' ? 'fa-circle-xmark text-risk' : 'fa-circle-minus text-faint')} />
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                {k.state === 'fail'
                                    ? (
                                        <button type="button" data-testid="check-fix" onClick={() => onFix(k.key)}
                                            className="group self-start text-left text-[13px] text-ink hover:text-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line max-md:min-h-11">
                                            <span className="underline decoration-line underline-offset-2 group-hover:decoration-accent">{PUBLISH_CHECK_LABELS[k.key]}</span>
                                            <i aria-hidden="true" className="fa-solid fa-arrow-right ml-1.5 text-[10px] text-faint group-hover:text-accent" />
                                        </button>
                                    )
                                    : <span className="text-[13px] text-ink">{PUBLISH_CHECK_LABELS[k.key]}</span>}
                                {k.state === 'fail' && <span className="text-[12px] text-risk" data-testid="publish-check-fails">{lineOf(publishCheckFailWords(k))}</span>}
                                {k.state === 'not_needed' && <span className="text-[12px] text-mute">{NOT_NEEDED_WORDS}</span>}
                            </span>
                            <span className="sr-only">{k.state === 'pass' ? 'Passes' : k.state === 'fail' ? 'Fails' : 'Not needed'}</span>
                            {facts && k.state !== 'not_needed' && <span className="shrink-0 font-mono text-[11px] tabular-nums text-faint">{facts}</span>}
                        </li>
                    );
                })}
            </ul>
        </AcademyCard>
    );
}
