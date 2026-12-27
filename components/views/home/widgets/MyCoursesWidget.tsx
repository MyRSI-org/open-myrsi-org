import React from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { judgedTrackWords, readTrackWords } from '../../../shared/ui/surface/academyMeasure';
import { nextDateOf } from '../../academy/learning/learningModel';
import { useAcademyLearning } from '../../academy/learning/useAcademyLearning';
import type { AcademyResume } from '../../../../lib/academyReads';
import { SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { WidgetEmpty, WidgetRow } from '../widgetKit';
import type { HomeWidgetBodyProps } from '../widgetRegistry';

/**
 * MY COURSES (the registry gates it on `academy:view` and the Academy switch): the member's own `academy_learning`, the
 * read Learning draws: the resume line (the course, the lesson by name, the two tracks in words), opening the course
 * where you stopped, and the next date you are on with your answer, opening Learning. A band that could not be read says
 * so in its row, never a 0 or a missing line; a read that failed whole is one row with Try again. Nothing on: one line.
 * It reads again when the inbox brings an Academy row (the relay).
 */
const quiet = (status: string, answer: string | null) => status === 'scheduled' && answer === null;

const RSVP_WORDS = { yes: 'Going', no: 'Not going', none: 'RSVP pending' } as const;
/** "9 of 14 lessons ticked" as a meta line: the count is enough. */
const noVerb = (words: string): string => words.replace(/ (?:ticked|judged)$/, '');

function ResumeRow({ r, onOpen }: { r: AcademyResume; onOpen: () => void }) {
    return (
        <WidgetRow
            data-testid="widget-row"
            rail="info"
            icon="fa-graduation-cap"
            iconTone="accent"
            title={r.lesson ? `${r.courseTitle} · ${r.lesson.title}` : r.courseTitle}
            meta={[readTrackWords(r.lessonsDone, r.lessonsTotal), judgedTrackWords(r.judged.done, r.judged.total)].map(noVerb).join(' · ').toUpperCase()}
            cta={{ label: r.lesson ? 'Resume' : 'Open', hot: true }}
            wrapTitle
            onOpen={onOpen}
        />
    );
}

export default function MyCoursesWidget({ now }: HomeWidgetBodyProps) {
    const { openAcademy } = useNavActions();
    const fmt = useFormatDate();
    const { read, reload, againFailed } = useAcademyLearning();

    if (read.status === 'loading') return <SkeletonRows rows={3} bar="h-9" label="Loading your courses" delay={SKELETON_DELAY_MS} className="px-[17px] py-4" />;
    if (read.status === 'error') {
        return (
            <div className="flex flex-col">
                <WidgetRow data-testid="widget-row" rail="mute" icon="fa-circle-exclamation" iconTone="warn" title="Couldn't load your courses. Try again." onOpen={reload} />
            </div>
        );
    }
    const { resume, dates } = read.learning;
    const next = dates.state === 'ok' ? nextDateOf(dates.data) : null;
    const stopped = resume.state === 'ok' ? resume.data : null;
    if (resume.state === 'ok' && stopped === null && dates.state === 'ok' && next === null) {
        return <WidgetEmpty>{"No courses in progress"}</WidgetEmpty>;
    }
    const today = fmt.date(new Date(now).toISOString());
    const tomorrow = fmt.date(new Date(now + 86_400_000).toISOString());
    const dayOf = (iso: string) => { const d = fmt.date(iso); return d === today ? 'Today' : d === tomorrow ? 'Tomorrow' : d; };

    return (
        <div className="flex flex-col">
            {againFailed && (
                <WidgetRow data-testid="widget-row" rail="mute" icon="fa-circle-exclamation" iconTone="warn" title="Couldn't refresh. Try again." onOpen={reload} />
            )}
            {resume.state === 'unavailable' && (
                <WidgetRow data-testid="widget-row" rail="mute" icon="fa-circle-exclamation" iconTone="warn" title="Couldn't load your progress. Try again." onOpen={reload} />
            )}
            {stopped !== null && <ResumeRow r={stopped} onOpen={() => openAcademy(null, { record: { kind: 'enrolment', id: stopped.enrollmentId } })} />}
            {dates.state === 'unavailable' && (
                <WidgetRow data-testid="widget-row" rail="mute" icon="fa-circle-exclamation" iconTone="warn" title="Couldn't load your dates. Try again." onOpen={reload} />
            )}
            {next !== null && next.startsAt !== null && (
                <WidgetRow
                    data-testid="widget-row"
                    rail={quiet(next.status, next.answer) ? 'warn' : 'info'}
                    icon="fa-calendar-day"
                    iconTone={quiet(next.status, next.answer) ? 'warn' : 'accent'}
                    title={`${next.courseTitle} · ${next.runTitle}`}
                    meta={[dayOf(next.startsAt), fmt.time(next.startsAt), next.status === 'scheduled' ? RSVP_WORDS[next.answer ?? 'none'] : 'Live'].join(' · ').toUpperCase()}
                    onOpen={() => openAcademy('learning')}
                />
            )}
        </div>
    );
}
