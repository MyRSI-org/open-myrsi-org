import React, { useCallback, useEffect, useState } from 'react';
import { ActionButton, Banner, Chip, PageBar, type ChipTone, type PageCrumb } from '../../../shared/ui';
import type { GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import type { GovJudgmentRecord, JudgmentListFinding } from '../../../../lib/justiceReads';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { useGovRecord, type GovRecordRead } from '../shell/useGovRecord';
import { FINDING_WORDS, judgmentTitle, landJudgmentRecord } from './justiceModel';
import JudgmentBody from './JudgmentBody';

/**
 * The frame of Justice's two record pages, each reading its own strict record (`gov_case?id=`, `gov_judgment?id=`; the
 * reader decides who may: anyone in the case, or gov:view on a hearing that is not closed): the crumbs-only PageBar, the
 * skeleton, a failure said in place, a re-read that fails keeping the record (`stale`), and the ONE 404: with `onGone`
 * the shell leaves for the list with its notice; without it (the case-only frame, a viewer with no list to go to) the 404
 * is said here, in words. The relay: the record re-reads on a change naming its own id, and on one of its kind naming
 * none (a closed hearing's write carries no id), never on `structure`.
 */

export interface JusticeRecordPageProps {
    id: string;
    icon: string;
    crumbs: readonly PageCrumb[];
    bodyClassName: string;
    /** The ONE 404 with a list to go to; absent: the page says it in place. */
    onGone?: () => void;
}

const FINDING_TONE: Readonly<Record<JudgmentListFinding, ChipTone>> = Object.freeze({ not_proven: 'neutral', proven: 'warn', proven_no_sanction: 'accent', lapsed: 'neutral' });
const GONE_WORDS = 'It may no longer exist, or it is outside what you can see.';

export function Frame<T>({ read, kind, title, chip, icon, crumbs, bodyClassName, onGone, children }: {
    read: GovRecordRead<T>; kind: 'case' | 'judgment'; title: string | null; chip: React.ReactNode; icon: string;
    crumbs: readonly PageCrumb[]; bodyClassName: string; onGone?: () => void; children: React.ReactNode;
}) {
    const { state, stale, reloading, reload } = read;
    // The ONE 404 is judged once, by the first read of this id (the caller keys the page on it): a record found once is
    // never sent away by a later read; that read's 404 is said here.
    const [found, setFound] = useState(false);
    if (state.status === 'ok' && !found) setFound(true);
    const leave = state.status === 'gone' && !found && !!onGone;
    useEffect(() => { if (leave && onGone) onGone(); }, [leave, onGone]);
    const gone = state.status === 'gone' && !leave;
    const noun = kind === 'case' ? 'case' : 'judgment';
    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-page={kind === 'case' ? 'cases' : 'judgments'} data-gov-record={kind}>
            <PageBar
                icon={icon}
                crumbs={[...crumbs, { label: title ?? (kind === 'case' ? 'Case' : 'Judgment') }]}
                meta={chip ?? undefined}
            />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={`${bodyClassName} px-4 py-4 md:px-8 md:py-5`} data-gov-body="">
                    {state.status === 'loading' && <BlockSkeleton rows={6} label={`Loading the ${noun}`} className="py-2" />}
                    {gone && (
                        <div className="sf-enter mx-auto max-w-[460px] py-14 text-center" data-testid={`${kind}-gone`}>
                            <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl border border-line bg-panel-2 text-faint" aria-hidden="true">
                                <i className="fa-solid fa-link-slash text-[18px]" />
                            </span>
                            <p className="text-[16px] font-semibold text-ink">{`That ${noun} could not be opened.`}</p>
                            <p className="mt-1.5 text-[13.5px] leading-[1.55] text-mute">{GONE_WORDS}</p>
                        </div>
                    )}
                    {state.status === 'error' && (
                        <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid={`${kind}-unavailable`}>
                            <Unavailable words={`This ${noun} couldn't be read.`} onRetry={() => { void reload(); }} />
                        </div>
                    )}
                    {state.status === 'ok' && stale && !reloading && (
                        <Banner tone="warn" variant="boxed" className="mb-4" data-testid={`${kind}-stale`} icon={<i className="fa-solid fa-circle-exclamation" />}
                            title={`Couldn't refresh this ${noun}. What you see may be out of date.`}
                            action={<ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void reload(); }}>Try again</ActionButton>} />
                    )}
                    {state.status === 'ok' && children}
                </div>
            </div>
        </div>
    );
}

export interface JudgmentRecordPageProps extends JusticeRecordPageProps {
    /** Opens another judgment (the one that replaced this, or the one this appeal was about). */
    onOpenJudgment?: (id: string) => void;
    /** Opens a case (this judgment's, or the appeal lodged against it). */
    onOpenCase?: (id: string) => void;
}

export function JudgmentRecordPage({ id, icon, crumbs, bodyClassName, onGone, onOpenJudgment, onOpenCase }: JudgmentRecordPageProps) {
    // A closed hearing's judgment relays with no id (an answer, an appeal), so the record re-reads on that too (one read
    // per open record; a reader the hearing is closed to reads the ONE 404, said in place).
    const relayed = useCallback((d: GovernmentUpdateDetail) => d.kind === 'judgment' && (!d.id || d.id === id), [id]);
    const read = useGovRecord<GovJudgmentRecord>('gov_judgment', id, landJudgmentRecord, relayed, { onStructure: false });
    const record = read.state.status === 'ok' ? read.state.record : null;
    const j = record?.judgment;
    const replaced = record?.appeal.replaced === true;
    return (
        <Frame
            read={read}
            kind="judgment"
            title={j ? judgmentTitle(j.ref) : null}
            chip={j ? <Chip tone={replaced ? 'neutral' : FINDING_TONE[j.finding]} size="sm" data-testid="government-record-status">{replaced ? 'Replaced on appeal' : FINDING_WORDS[j.finding]}</Chip> : null}
            icon={icon}
            crumbs={crumbs}
            bodyClassName={bodyClassName}
            onGone={onGone}
        >
            {record && <JudgmentBody record={record} onOpenJudgment={onOpenJudgment} onOpenCase={onOpenCase} />}
        </Frame>
    );
}
