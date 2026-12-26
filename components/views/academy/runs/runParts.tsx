import React from 'react';
import { Pager, Switch } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { ACADEMY_ROSTER_PAGE, type AcademyRunRecord } from '../../../../lib/academyReads';
import { AcademyUnavailable } from '../learning/learningParts';
import { useRecordAct } from '../record/useRecordAct';
import type { RosterPages } from './useRosterPages';

/**
 * The run's and people in flight's shared parts: the "Accepting new people" Switch (`academy:update_session {
 * enrollmentOpen }`) and the roster's pages on the reader's cursor (200 a page, the whole run's count the total). The
 * caller draws the Switch only for whoever passes the run's gate (runModel `mayRunSession`); hidden, never greyed.
 */
export function EnrolmentSwitch({ run, reload, className }: { run: Pick<AcademyRunRecord, 'id' | 'enrolmentOpen'>; reload: () => void; className?: string }) {
    const { busy, run: act } = useRecordAct(reload);
    return (
        <div className={cx('px-4 py-3', className)} data-testid="enrolment-switch">
            <Switch
                label="Accepting new people"
                checked={run.enrolmentOpen}
                disabled={busy !== null}
                onChange={(next) => void act('switch', 'academy:update_session', { sessionId: run.id, enrollmentOpen: next }, next ? 'Taking new people' : 'Not taking new people')}
            />
        </div>
    );
}

/**
 * The kit Pager under a roster that runs past one page; nothing while it fits on one. The page moves when its read lands
 * (Loading meanwhile); a page that could not be read is said in words with Try again, the page on screen kept.
 */
export function RosterPager({ run, pages, label }: { run: AcademyRunRecord; pages: RosterPages; label: string }) {
    if (pages.page === 1 && run.roster.next === null) return null;
    const total = run.counts.taken;
    return (
        <>
            {pages.missed && <AcademyUnavailable what="that page" onRetry={pages.retry} className="border-t border-line-2" data-testid="roster-page-unavailable" />}
            <Pager docked
                page={pages.page}
                pages={Math.max(1, Math.ceil(total / ACADEMY_ROSTER_PAGE))}
                total={total}
                hasNext={run.roster.next !== null}
                busy={pages.moving}
                noun="people"
                nounOne="person"
                words="pages"
                onPage={(p) => { if (p > pages.page && run.roster.next) pages.older(run.roster.next); else if (p < pages.page) pages.newer(); }}
                label={label}
                className="border-t border-line-2"
            />
        </>
    );
}
