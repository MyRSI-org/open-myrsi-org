import React, { useCallback, useEffect, useRef } from 'react';
import apiService from '../../../../services/apiService';
import { ActionButton, Chip, Pager, useCursorPages } from '../../../shared/ui';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import { caseLink } from '../../../../lib/governmentLinks';
import type { GovMyCaseRow } from '../../../../lib/justiceReads';
import { CASE_PART_WORDS, KIND_WORDS, STAGE_TONE, STAGE_WORDS, caseTitle, justiceListRelayed, landMyCasesPage, myCasesQuery, subjectWords } from '../../government/justice/justiceModel';
import RecordSection, { TRY_AGAIN } from './RecordSection';
import { dayMonthYear } from './recordFormat';

/**
 * Your cases: on the member's OWN record, the cases they are in, gov:view or not, so a case stays reachable once its bell row
 * has resolved. Mounted only on the Overview of your own record, by a viewer who may open a case's address (Government on,
 * never a Client), and the read fires only then. Nothing is drawn until the answer says there is a case: no empty card, no
 * count. A read that failed says so with Try again, never an empty. A row opens the case at its own address; the row names the
 * viewer's own part and no other person.
 */
const SECTION_ID = 'record-your-cases';

export default function YourCasesSection({ openCase, timeZone, enterIndex }: {
    openCase: (id: string) => void;
    timeZone?: string | null;
    enterIndex?: number;
}) {
    const headRef = useRef<HTMLUListElement>(null);
    const load = useCallback(async (cursor: string | null) => {
        const page = landMyCasesPage(await apiService.getStateSubset(myCasesQuery(cursor)));
        if (!page) throw new Error('bad page');
        return { rows: page.rows, next: page.next };
    }, []);
    const pages = useCursorPages<GovMyCaseRow, string>(load);
    const { refresh } = pages;
    useEffect(() => {
        const onUpdate = (ev: Event) => {
            if (justiceListRelayed((ev as CustomEvent<GovernmentUpdateDetail>).detail ?? {})) refresh();
        };
        window.addEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
        return () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
    }, [refresh]);

    const { rows, status, page } = pages;
    if (status === 'error' && rows.length === 0) {
        return <RecordSection id={SECTION_ID} title="Your cases" owner="government" icon="fa-solid fa-scale-balanced" tone="accent" state="unavailable" onRetry={pages.retry} enterIndex={enterIndex} />;
    }
    if (rows.length === 0 && page === 1) return null;

    return (
        <RecordSection id={SECTION_ID} title="Your cases" owner="government" icon="fa-solid fa-scale-balanced" tone="accent" enterIndex={enterIndex}>
            <ul ref={headRef} className="-my-1.5 flex flex-col divide-y divide-line-2" data-testid="your-cases">
                {rows.map((c) => (
                    <li key={c.id} className="min-w-0">
                        <a
                            href={caseLink(c.id)}
                            onClick={(e) => { e.preventDefault(); openCase(c.id); }}
                            className="group flex flex-wrap items-center gap-x-2.5 gap-y-1 py-2 max-md:min-h-11 min-w-0"
                            data-testid="your-case"
                        >
                            <span className="min-w-[180px] flex-1">
                                <span className="block text-[13px] font-semibold text-ink group-hover:text-accent">{caseTitle(c.ref)}</span>
                                <span className="mt-0.5 block break-words text-[12px] leading-[1.45] text-mute">
                                    {c.subject ? `${KIND_WORDS[c.kind]} · ${subjectWords(c.subject)}` : KIND_WORDS[c.kind]}
                                </span>
                            </span>
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <Chip tone="neutral" size="sm" data-testid="your-case-part">{CASE_PART_WORDS[c.part]}</Chip>
                                {c.yourTurn && <Chip tone="warn" size="sm" dot data-testid="your-case-turn">Your turn</Chip>}
                                <Chip tone={STAGE_TONE[c.stage]} size="sm">{STAGE_WORDS[c.stage]}</Chip>
                                <span className="font-mono text-[10.5px] text-mute">{`Opened ${dayMonthYear(c.openedAt, timeZone)}`}</span>
                            </span>
                        </a>
                    </li>
                ))}
            </ul>
            {status === 'error' && (
                <p className="mt-2.5 flex flex-wrap items-center gap-x-3 text-[12.5px] text-mute" role="status" data-testid="your-cases-older-failed">
                    <span>{"Couldn't read the next page."}</span>
                    <ActionButton variant="link" size="sm" onClick={pages.retry}>{TRY_AGAIN}</ActionButton>
                </p>
            )}
            {(pages.hasOlder || pages.hasNewer) && (
                <Pager
                    page={page}
                    pages={null}
                    hasNext={pages.hasOlder}
                    busy={status === 'loading'}
                    noun="cases"
                    nounOne="case"
                    words="time"
                    onPage={(p) => (p > page ? pages.older() : pages.newer())}
                    focusRef={headRef}
                    label="Your cases pages"
                    className="mt-3"
                />
            )}
        </RecordSection>
    );
}
